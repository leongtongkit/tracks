#!/usr/bin/env python3
"""Fail closed on isolation, privilege or synthetic-connectivity failures."""
import errno
import json
import os
import pathlib
import socket
import subprocess
import sys

CAPS = ('CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb')


def loopback_topology(links, routes):
    names = [line.split(':', 2)[1].strip().split('@')[0] for line in links.splitlines()]
    return names == ['lo'] and all(' dev lo' in line for table in routes for line in table.splitlines())


def acceptable(state):
    return (state['uid'] > 0 and state['gid'] > 0 and state['uid'] == state['pid1_uid']
            and state['gid'] == state['pid1_gid'] and state['groups'] == []
            and state['ppid'] == 1 and state['nonewprivs'] == 1 and state['child_nonewprivs'] == 1
            and all(state['caps'][name] == 0 and state['child_caps'][name] == 0 for name in CAPS)
            and state['net_ns'] != state['host_net_ns']
            and state['pid_ns'] != state['host_pid_ns'])


def positive_and_negative_checks():
    good = {'uid': 1001, 'gid': 1001, 'pid1_uid': 1001, 'pid1_gid': 1001, 'groups': [], 'ppid': 1,
            'nonewprivs': 1, 'child_nonewprivs': 1, 'caps': {name: 0 for name in CAPS}, 'child_caps': {name: 0 for name in CAPS},
            'net_ns': 'net:[2]', 'host_net_ns': 'net:[1]', 'pid_ns': 'pid:[2]', 'host_pid_ns': 'pid:[1]'}
    if not acceptable(good):
        raise ValueError('positive synthetic isolation check failed')
    for field, value in [('uid', 0), ('gid', 0), ('pid1_uid', 0), ('pid1_gid', 0), ('groups', [1]),
                         ('ppid', 2), ('nonewprivs', 0), ('child_nonewprivs', 0), ('net_ns', 'net:[1]'), ('pid_ns', 'pid:[1]')]:
        bad = dict(good, **{field: value})
        if acceptable(bad):
            raise ValueError('negative synthetic isolation check failed')
    for cap in CAPS:
        bad = dict(good, caps=dict(good['caps'], **{cap: 1}))
        if acceptable(bad):
            raise ValueError('negative synthetic capability check failed')
        bad = dict(good, child_caps=dict(good['child_caps'], **{cap: 1}))
        if acceptable(bad):
            raise ValueError('negative child capability check failed')
    if not loopback_topology('1: lo: <LOOPBACK>', ['', '::1 dev lo']):
        raise ValueError('positive synthetic network check failed')
    for links, routes in [('', ['', '']), ('1: lo: <LOOPBACK>\n2: eth0: <UP>', ['', '']),
                          ('1: lo: <LOOPBACK>', ['default via 192.0.2.1 dev eth0', ''])]:
        if loopback_topology(links, routes):
            raise ValueError('negative synthetic network check failed')


def actual_state():
    status = dict(line.split(':', 1) for line in pathlib.Path('/proc/1/status').read_text().splitlines() if ':' in line)
    child = dict(line.split(':', 1) for line in pathlib.Path('/proc/self/status').read_text().splitlines() if ':' in line)
    return {'uid': os.geteuid(), 'gid': os.getegid(), 'pid1_uid': int(status['Uid'].split()[1]),
            'pid1_gid': int(status['Gid'].split()[1]), 'groups': os.getgroups(), 'ppid': os.getppid(),
            'nonewprivs': int(status['NoNewPrivs'].strip()), 'child_nonewprivs': int(child['NoNewPrivs'].strip()),
            'caps': {name: int(status[name].strip(), 16) for name in CAPS},
            'child_caps': {name: int(child[name].strip(), 16) for name in CAPS},
            'net_ns': os.readlink('/proc/self/ns/net'), 'host_net_ns': os.environ['HOST_NET_NS'],
            'pid_ns': os.readlink('/proc/self/ns/pid'), 'host_pid_ns': os.environ['HOST_PID_NS']}


def connectivity():
    links = subprocess.check_output(['ip', '-o', 'link', 'show'], text=True)
    routes = [subprocess.check_output(['ip', family, 'route', 'show'], text=True) for family in ('-4', '-6')]
    if not loopback_topology(links, routes):
        raise ValueError('network namespace has non-loopback interface or route')
    with socket.socket() as server:
        server.bind(('127.0.0.1', 0)); server.listen(1)
        with socket.create_connection(server.getsockname(), timeout=1) as client:
            with server.accept()[0] as peer:
                client.sendall(b'x')
                if peer.recv(1) != b'x':
                    raise ValueError('loopback roundtrip failed')
    with socket.socket() as client:
        client.settimeout(1)
        if client.connect_ex(('192.0.2.1', 9)) != errno.ENETUNREACH:
            raise ValueError('non-loopback negative check failed')


def main():
    positive_and_negative_checks()
    if not acceptable(actual_state()):
        raise ValueError('runtime isolation check failed')
    connectivity()
    print('PREFLIGHT ' + json.dumps({'syntheticPositive': True, 'syntheticNegative': True,
                                   'unprivileged': True, 'capabilitiesDropped': True, 'noNewPrivileges': True,
                                   'pidAndNetworkNamespacesDistinct': True, 'loopbackOnly': True,
                                   'loopbackRoundtrip': True, 'nonLoopbackNoRoute': True}, separators=(',', ':')))
    print('ENVIRONMENT ' + json.dumps({'audioDeviceDirPresent': os.path.isdir('/dev/snd'),
                                      'pulseEnvPresent': 'PULSE_SERVER' in os.environ,
                                      'xdgRuntimeEnvPresent': 'XDG_RUNTIME_DIR' in os.environ,
                                      'audioServerProbe': 'not-performed', 'cpuCount': os.cpu_count(),
                                      'loadAverage': list(os.getloadavg())}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
        print('PREFLIGHT failure; details withheld', file=sys.stderr)
        sys.exit(125)
