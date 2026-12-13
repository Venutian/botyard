/**
 * No test file runs for ever.
 *
 * `node --test` waits for each test file's process to end, with no limit. A file that never ends (a call that does
 * not return, a timer left running) holds the whole run until whatever runs it gives up: on GitHub that was the job's
 * 40-minute limit, with no word on which file it was. (One file did that on every push for a day and a half.)
 *
 * This is loaded into every test process (`node --import ./tools/test-watchdog.mjs --test ...`, as `npm test` and
 * tools/other-os-tests.mjs do). In a test file's own process it starts a thread that waits beside the tests: a thread,
 * because a call that never returns blocks every timer of the file's own. When the file has run for the limit, the
 * thread says which file it was and ends the process. The runner then reports that file as failed and goes on.
 *
 * The limit is 8 minutes, or BOTYARD_TEST_FILE_MINUTES. The runner's own process is left alone.
 */
import { Worker } from 'node:worker_threads'

export const DEFAULT_MINUTES = 8

// The runner marks the processes it starts for test files; only those are watched.
if (process.env.NODE_TEST_CONTEXT) {
  const minutes = Number(process.env.BOTYARD_TEST_FILE_MINUTES) > 0 ? Number(process.env.BOTYARD_TEST_FILE_MINUTES) : DEFAULT_MINUTES
  const worker = new Worker(`
    const { workerData } = require('node:worker_threads')
    setTimeout(() => {
      // Written straight to the process's error stream: the main thread may be the one that is stuck.
      try { require('node:fs').writeSync(2, '\\n' + workerData.file + ' did not end within ' + workerData.minutes + ' minutes and was stopped.\\n') } catch { /* the stream is gone */ }
      process.kill(process.pid, 'SIGKILL')
    }, workerData.minutes * 60000)
  `, { eval: true, workerData: { file: process.argv[1] || 'A test file', minutes } })
  // The thread never keeps a finished file alive.
  worker.unref()
}
