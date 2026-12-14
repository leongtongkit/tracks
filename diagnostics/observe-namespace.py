#!/usr/bin/env python3
"""Observe a bounded namespace run and verify its synthetic child is gone afterward."""
import json
import math
import os
import pathlib
import select
import signal
import subprocess
import sys
import time
def marker_processes(marker, proc_root=pathlib.Path('/proc')):
    matches = []
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            args = (entry / 'cmdline').read_bytes().split(b'\0')
            if len(args) > 1 and args[0].decode() == marker and args[1] == b'180':
                matches.append(int(entry.name))
        except (OSError, UnicodeError):
            pass
    return matches
def stop_namespace_init(marker, proc_root=pathlib.Path('/proc')):
    # Bind the process before checking its identity. Never fall back to signalling a numeric PID.
    for entry in proc_root.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            if marker.encode() not in (entry / 'cmdline').read_bytes().split(b'\0'):
                continue
            fd = os.pidfd_open(int(entry.name))
            try:
                args = (entry / 'cmdline').read_bytes().split(b'\0')
                status = dict(line.split(':', 1) for line in (entry / 'status').read_text().splitlines() if ':' in line)
                if (int(status['Uid'].split()[1]) == os.getuid() and status['NSpid'].split()[-1] == '1'
                        and marker.encode() in args and any(x.endswith(b'/run-isolated.sh') for x in args)):
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
            finally:
                os.close(fd)
        except (OSError, KeyError, IndexError, ValueError):
            continue
def observe_child(marker, deadline):
    # A ready file may be visible just before sleep finishes exec.
    while time.monotonic() < deadline:
        matches = marker_processes(marker)
        if len(matches) > 1:
            return None
        if matches:
            fd = os.pidfd_open(matches[0])
            try:
                if marker_processes(marker) == matches:
                    return fd
            except BaseException:
                os.close(fd)
                raise
            os.close(fd)
            return None
        time.sleep(0.05)
    return None
def main(mode):
    if mode != 'proof' or os.geteuid() == 0:
        return 125
    if not hasattr(os, 'pidfd_open') or not hasattr(signal, 'pidfd_send_signal'):
        return 125
    result = pathlib.Path(os.environ['RESULT_DIR'])
    bundle = pathlib.Path(os.environ['BUNDLE_DIR'])
    marker = f'anchor_cleanup_{os.getpid()}{time.monotonic_ns()}'
    cap = 45
    entries = {
        'PATH': os.environ['DIAG_PATH'], 'HOME': os.environ['TEST_HOME'],
        'RESULT_DIR': str(result), 'BUNDLE_DIR': str(bundle),
        'RUN_UID': str(os.getuid()), 'RUN_GID': str(os.getgid()), 'RUN_MODE': mode, 'PROBE_MARKER': marker,
        'HOST_NET_NS': os.readlink('/proc/self/ns/net'), 'HOST_PID_NS': os.readlink('/proc/self/ns/pid'),
    }
    command = ['sudo', 'env', '-i']
    command += [f'{key}={value}' for key, value in entries.items()]
    command += ['unshare', '--net', '--pid', '--fork', '--mount-proc', 'bash', str(bundle / 'namespace-init.sh')]
    ready = result / (mode + '.ready'); ack = result / (mode + '.ack')
    log = result / (mode + '-private.log')
    with log.open('w') as private:
        proc = subprocess.Popen(command, stdout=private, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + cap
        while time.monotonic() < deadline and not ready.exists() and proc.poll() is None:
            time.sleep(0.2)
        try:
            child_fd = observe_child(marker, min(deadline, time.monotonic() + 3)) if ready.exists() else None
        except OSError:
            child_fd = None
        if child_fd is None:
            # Release a waiting PID 1; on timeout signal only our uniquely marked unprivileged init.
            ack.touch()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                stop_namespace_init(marker)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass  # The job cap still destroys the disposable runner if bootstrap itself wedged.
            print('NAMESPACE-PROOF ' + json.dumps({'mode': mode, 'status': 'incomplete; private log withheld'}))
            return 1
        try:
            poller = select.poll()
            poller.register(child_fd, select.POLLIN)
            alive = not poller.poll(0)
            ack.touch()
            try:
                code = proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                stop_namespace_init(marker)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
                code = 125
            if not alive or not any(events & select.POLLIN for _, events in poller.poll(5000)):
                # The synthetic child has its own fixed lifetime. Fail without targeting a reused PID.
                code = 125
        finally:
            os.close(child_fd)
    try:
        lines = log.read_text(errors='replace').splitlines()
        records = [json.loads(line.split('PREFLIGHT ', 1)[1]) for line in lines if line.startswith('PREFLIGHT {')]
        environment = [json.loads(line.split('ENVIRONMENT ', 1)[1]) for line in lines if line.startswith('ENVIRONMENT {')]
        expected = {'syntheticPositive', 'syntheticNegative', 'unprivileged', 'capabilitiesDropped',
                    'noNewPrivileges', 'pidAndNetworkNamespacesDistinct', 'loopbackOnly',
                    'loopbackRoundtrip', 'nonLoopbackNoRoute'}
        if code != 0 or len(records) != 1 or set(records[0]) != expected or not all(value is True for value in records[0].values()):
            raise ValueError('preflight failed')
        env_keys = {'audioDeviceDirPresent', 'pulseEnvPresent', 'xdgRuntimeEnvPresent', 'audioServerProbe', 'cpuCount', 'loadAverage'}
        if len(environment) != 1 or set(environment[0]) != env_keys:
            raise ValueError('environment evidence missing')
        env = environment[0]
        if any(type(env[key]) is not bool for key in ('audioDeviceDirPresent', 'pulseEnvPresent', 'xdgRuntimeEnvPresent')):
            raise ValueError('invalid audio evidence')
        if env['pulseEnvPresent'] or env['xdgRuntimeEnvPresent']:
            raise ValueError('unexpected inherited audio configuration')
        if env['audioServerProbe'] != 'not-performed' or type(env['cpuCount']) is not int or env['cpuCount'] <= 0:
            raise ValueError('invalid host evidence')
        if not isinstance(env['loadAverage'], list) or len(env['loadAverage']) != 3 or any(type(x) not in (int, float) or not math.isfinite(x) or x < 0 for x in env['loadAverage']):
            raise ValueError('invalid load evidence')
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        print('NAMESPACE-PROOF ' + json.dumps({'mode': mode, 'status': 'incomplete; private log withheld'}))
        return 1
    print('NAMESPACE-PROOF ' + json.dumps({'mode': mode, **records[0], 'syntheticChildAliveBeforeExit': True,
                                           'syntheticChildGoneAfterExit': True}, separators=(',', ':')))
    print('SANDBOX-ENVIRONMENT ' + json.dumps({'mode': mode, **env}, separators=(',', ':')))
    return 0
if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1]))
    except (OSError, KeyError, IndexError, ValueError):
        print('NAMESPACE-PROOF ' + json.dumps({'status': 'incomplete; private log withheld'}))
        sys.exit(1)
