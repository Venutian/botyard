/**
 * The store's table for what a webhook keeps to itself: the hash of its token and the secret its
 * signatures are checked with (hooks.mjs). Kept apart from `routine_triggers`, whose rows every read of
 * a routine answers with, so nothing that reads a routine can hand these out: no read path names this table.
 */
const text = (value) => (value === null || value === undefined ? null : String(value))
const col = (name) => (raw) => text(raw[name])

export const HOOK_TABLES = {
  // One row per webhook, under its trigger's id: `{ id, routineId, tokenHash, secret }`.
  routine_hooks: {
    key: ['id'],
    cols: { id: col('id'), routine_id: col('routineId'), token_hash: col('tokenHash') },
    indexes: [['token_hash']],
  },
}
