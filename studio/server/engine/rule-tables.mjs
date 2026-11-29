/**
 * The store's table for standing rules: an answer the owner gave once for every later card of one kind
 * (card-rules.mjs). Kept apart, like the track and review tables, so the store and the rules code both read it
 * without one importing the other. The whole rule is in `raw`; the columns only find and sort rows.
 */
const stamp = (value) => {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}
const text = (value) => (value === null || value === undefined ? null : String(value))
const col = (name, as = text) => (raw) => as(raw[name])

export const RULE_TABLES = {
  card_rules: {
    key: ['id'],
    cols: { id: col('id'), company_id: col('companyId'), kind: col('kind'), removed_at: col('removedAt', stamp), created_at: col('createdAt', stamp) },
    indexes: [['company_id', 'created_at'], ['kind']],
  },
}
