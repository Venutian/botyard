/**
 * Is this computer on the internet?
 *
 * A run that needs an AI service fails within a minute when the computer is off the network, and a retry fails the
 * same way: one night without Wi-Fi ended 236 runs that way, and each job then stood with a failed run and nobody to
 * start it again (11 Dec 2026). The runner uses this to tell such a failure from a real one, to keep the next run of
 * that kind waiting instead of starting it, and to start the failed one again when the network is back.
 *
 * Nothing is asked of the network until a run has failed with a sign of it, so a yard whose bots run on this
 * computer alone is never held. The question itself is a name lookup, no request is sent anywhere.
 */
import dns from 'node:dns'

/** What a tool says when it could not reach its service at all (not: was refused, or ran out of allowance). */
const NO_NETWORK = /\b(EAI_AGAIN|ENOTFOUND|ENETUNREACH|ENETDOWN|EHOSTUNREACH)\b|Can't reach the API server|Could not resolve host|Network is unreachable|Temporary failure in name resolution|workspace routing discovery failed/i

export const noNetworkSign = (text) => NO_NETWORK.test(String(text || ''))

/** Names looked up to answer the question: any one answering means the network is there. */
export const NAMES = ['example.com', 'github.com', 'cloudflare.com']

/** A failed run of this kind is started again by itself at most this many times in a row on one job. */
export const MOST_OFFLINE_RETRIES = 3

/**
 * `online()` answers true or false, asked of the resolver at most once per `keepMs`.
 * `lookup(name)` resolves or rejects; each gets `ms` to answer.
 */
export function createReach({ lookup = (name) => dns.promises.lookup(name), names = NAMES, keepMs = 20_000, ms = 4000, now = Date.now } = {}) {
  let kept = null
  const one = (name) => new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    timer.unref?.()
    Promise.resolve().then(() => lookup(name)).then(() => resolve(true), () => resolve(false)).finally(() => clearTimeout(timer))
  })
  return async function online() {
    if (kept && now() - kept.at < keepMs) return kept.online
    const answers = await Promise.all(names.map(one))
    kept = { at: now(), online: answers.some(Boolean) }
    return kept.online
  }
}
