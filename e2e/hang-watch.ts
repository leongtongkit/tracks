import { execFile } from 'node:child_process'
import type { TestInfo } from '@playwright/test'

// Now and then on the CI runner a WebKit page stops answering a moment into the studio's boot and
// never recovers, while every other test passes. A trace only shows that the page went quiet. So
// when a WebKit test on CI is still running near its time limit, this records what each WebKit
// process is doing: its CPU use, its threads, and each thread's native stack. A page spinning in
// the app's own code and a page stuck inside the browser read differently there. It never fails a
// test, and it does nothing until a test is about to run out of time.

const DUMP = String.raw`
echo "== processes"
ps -eo pid,ppid,pcpu,pmem,stat,etime,wchan:32,args --sort=-pcpu | grep -iE 'webkit|wpe|minibrowser|pw_run|pulse|pipewire' | grep -v grep | cut -c1-240
echo "== audio server"
pactl info 2>&1 | head -6
for p in $(pgrep -f '(WebKit|WPE)(Web|GPU)Process'); do
  echo "== $(tr '\0' ' ' < /proc/$p/cmdline | cut -c1-120) (pid $p)"
  grep -E '^(State|Threads)' /proc/$p/status
  top -b -n1 -H -p $p | sed -n '7,30p'
  if command -v gdb >/dev/null; then
    sudo -n gdb -p $p -batch -ex 'set pagination off' -ex 'thread apply all bt 30' 2>&1 | grep -vE '^\[(New LWP|Thread debugging)|^warning:' | head -600
  else
    echo "(no gdb on this machine)"
  fi
done
`

function dump(testInfo: TestInfo): Promise<void> {
  return new Promise(resolve => {
    execFile('bash', ['-c', DUMP], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      const text = `${stdout}${stderr}${err ? `\n(dump ended: ${err.message})` : ''}`
      // the processes and every thread's top frames go to the log; the whole dump rides with the test's results
      console.log(`HANG-WATCH ${testInfo.titlePath.join(' > ')}: still running ${Math.round(testInfo.timeout / 1000) - 25} s in\n` +
        text.split('\n').filter(line => !/^#([3-9]|\d\d) /.test(line)).slice(0, 400).join('\n'))
      testInfo.attach('hang-watch.txt', { body: text, contentType: 'text/plain' }).then(() => resolve(), () => resolve())
    })
  })
}

/** An auto fixture: `hangWatch: [watchHangs, { auto: true }]` in a test.extend call. */
export async function watchHangs({ browserName }: { browserName: string }, use: (r: void) => Promise<void>, testInfo: TestInfo): Promise<void> {
  if (!process.env.CI || browserName !== 'webkit') return use()
  const start = Date.now()
  let dumping: Promise<void> | null = null
  const timer = setInterval(() => {
    // the limit is read each time: a test sets its own after this starts
    if (!dumping && testInfo.timeout > 0 && Date.now() - start > testInfo.timeout - 25_000) dumping = dump(testInfo)
  }, 2_000)
  try {
    await use()
  } finally {
    clearInterval(timer)
    await dumping
  }
}
