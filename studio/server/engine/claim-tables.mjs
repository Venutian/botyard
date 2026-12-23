/** The store's table for claims (claims.mjs): who holds which piece of a project. Kept apart, like the track tables. */
const stamp = (value) => {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null
}
const text = (value) => (value === null || value === undefined ? null : String(value))
const col = (name, as = text) => (raw) => as(raw[name])

export const CLAIM_TABLES = {
  claims: {
    key: ['id'],
    cols: { id: col('id'), company_id: col('companyId'), project_id: col('projectId'), status: col('status'), kind: col('kind'), holder: col('holderId'), created_at: col('createdAt', stamp), updated_at: col('updatedAt', stamp) },
    indexes: [['project_id', 'status'], ['holder']],
  },
}
