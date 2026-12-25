/**
 * THE "Needs you" number on the page: cards that wait for the owner's answer (an approval or a question),
 * not archived. The server's rule is the same (server/lib/cards.mjs `waitingCount`), and a test holds the
 * two together, so the badge, the crew map's owner plate, the bay tags, the sheet and the phone agree.
 */
export const isDecision = (item = {}) => item.kind === 'approval' || item.kind === 'question'
export const waitingCount = (items = []) => items.filter((item) => isDecision(item) && !item.archived).length

/** What "Needs you" says when no card waits for an answer: one about a repository is not to be passed over for that. */
export const nothingWaits = (cards = []) => (cards.some((c) => c.left && !c.archived) ? 'A run left something in a repository. Look at it under Also going on before you run git there.'
  : cards.some((c) => c.repository && !c.archived) ? 'A repository needs you to look at it, under Also going on.' : 'Nothing waits for your answer. The crew is getting on with it.')
