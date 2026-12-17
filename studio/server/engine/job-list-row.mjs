/**
 * A job as the job list shows it, made from the job's page: the store keeps this row beside the page
 * (`jobs.list_raw`), so the list never reads a page. Kept apart so the store and its migrations both
 * read it.
 */

// What a job's own page adds to its row in the list. The jobs a job waits on (`blockedBy`) stay in its row: the
// crew's scripts read them from the list to tell a job that waits from one that stands still, and without them
// every one of those scripts read "waits on nothing" (17 Dec 2026, NGE-9981: the idle alarm called nineteen waiting
// jobs stuck and woke their bots for nothing; close-stale.py and waiting-scan.py had each read every page instead).
export const JOB_PAGE_ONLY = ['ancestors', 'executionBlocker', 'scheduledRetry', 'blocks', 'relatedWork', 'referencedIssueIdentifiers', 'planDocument', 'documentSummaries', 'legacyPlanDocument', 'project', 'goal', 'mentionedProjects', 'currentExecutionWorkspace', 'workProducts', 'linkedCases', 'externalChannelBinding', 'createdFrom']
const JOB_LIST_DESCRIPTION = 1200

/** Where the first `n` letters of a text end (a pair of UTF-16 halves is one letter), without splitting the whole text. */
function letterEnd(text, n) {
  let i = 0
  for (let k = 0; k < n && i < text.length; k += 1) {
    i += (text.charCodeAt(i) & 0xfc00) === 0xd800 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00 ? 2 : 1
  }
  return i
}

/** A job as the list shows it, made from its page when it is written: the page-only parts left out, the description cut. */
export function listRowOf(page, lastActivityAt) {
  const out = {}
  for (const [k, v] of Object.entries(page)) if (!JOB_PAGE_ONLY.includes(k)) out[k] = v
  const text = page.description
  const end = typeof text === 'string' ? letterEnd(text, JOB_LIST_DESCRIPTION) : 0
  return {
    ...out,
    description: typeof text === 'string' ? text.slice(0, end) : text ?? null,
    descriptionTruncated: typeof text === 'string' && end < text.length,
    activeRun: null,
    lastActivityAt,
  }
}
