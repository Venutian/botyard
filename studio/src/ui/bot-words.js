/**
 * What a bot is on, in words, for every place the page says it: the crew bar, the name over the bot in the yard,
 * the manager's home on a narrow window, a project's "Here now", the chat's head and the bot's own page.
 *
 * Each place has its own room, so there are four lengths, but they are worked out here, once, from the same
 * facts: a bot that holds a job with no run going reads "Holds" everywhere, never "Building" in one place and
 * "Waiting" in another. `bot` is a row of the manager's view (server/lib/manager.mjs `botRows`).
 *
 * Plain words out, no HTML: the caller escapes them.
 */
import { busyWords } from './copies-view.js'

/** "Building BLT-12"; a stage that already names its job ("Checking BLT-12") stands as it is. */
export const stageRef = (job) => (/[A-Z]+-\d+/.test(String(job?.stage || '')) ? job.stage : `${job?.stage || ''} ${job?.ref || ''}`.trim())

/** Does the bot hold this job with no run going on it? The manager says so; a bot not running that has a job does too. */
const holds = (bot) => Boolean(bot?.job) && (Boolean(bot.job.held) || bot.status !== 'running')

/** After a job's stage: ", no run going" for a job that is held, else how long the run has been going. */
export const jobTail = (job, held = Boolean(job?.held)) => (held ? ', no run going' : job?.minutes ? `, ${job.minutes} min in` : '')

/**
 * @param {object} bot a manager's bot row
 * @param {{ ago?: (at: number) => string }} [how] `ago` words a time ("3 h"), for the full line's "last on"
 * @returns {{ state: 'error'|'paused'|'working'|'holds'|'free', short: string, tag: string, line: string, full: string }}
 *   state  what the light shows: working (a run going), holds (a job, no run going), free, paused, error
 *   short  the crew bar: a few words
 *   tag    the name over the bot in the yard
 *   line   a row of a list (the manager's home, a project's Here now)
 *   full   the chat's head: the whole of it
 */
export function botDoing(bot, { ago = null } = {}) {
  const same = (state, words) => ({ state, short: words, tag: words, line: words, full: words })
  if (!bot) return same('free', 'Free')
  if (bot.status === 'error') return same('error', 'Stopped on an error')
  if (bot.status === 'paused') {
    // A bot resting until its limit resets says so where there is room; the crew bar keeps to one word.
    const why = bot.resting && bot.why ? bot.why : 'Paused'
    return { state: 'paused', short: 'Paused', tag: why, line: why, full: bot.why || 'Paused' }
  }
  const job = bot.job
  if (job) {
    const held = holds(bot)
    const many = busyWords(bot.jobs)
    const short = many || stageRef(job)
    return {
      state: held ? 'holds' : 'working',
      short,
      tag: short,
      line: many || (held ? `${stageRef(job)}, no run going` : `${job.stage}: ${job.title}`),
      full: `${job.stage} ${job.ref} ${job.title}${jobTail(job, held)}`,
    }
  }
  // The job before this one, said where there is room: "Free, last on BLT-12".
  const when = bot.last && ago && bot.last.at ? `, ${ago(bot.last.at)} ago` : ''
  const before = bot.last ? `Last on ${bot.last.ref} ${bot.last.title}${when}` : ''
  // A run with no job of its own (a chat reply, a routine).
  if (bot.status === 'running') return { ...same('working', 'Working'), full: before ? `Working. ${before}` : 'Working' }
  const free = bot.last ? `Free, last on ${bot.last.ref}` : 'Free'
  return { state: 'free', short: 'Free', tag: free, line: free, full: before ? `Free. ${before}` : 'Free' }
}
