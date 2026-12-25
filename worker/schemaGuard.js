/**
 * Lazy schema initialization helper for Cloudflare D1 repositories.
 * Runs queries directly with zero DDL overhead on migrated databases and only
 * invokes the repository's ensure function when SQLite reports a missing table or column.
 */

const ensuredByFn = new WeakMap();

const MISSING_SCHEMA_RE = /\b(no such (table|column)|has no column named)\b/i;

function getEnsuredSet(ensureFn) {
  let set = ensuredByFn.get(ensureFn);
  if (!set) {
    set = new WeakSet();
    ensuredByFn.set(ensureFn, set);
  }
  return set;
}

/**
 * Returns true when an error indicates a missing SQLite/D1 table or column.
 */
export function isMissingSchemaError(err) {
  if (!err) return false;
  const messages = [];
  if (typeof err === 'string') {
    messages.push(err);
  } else {
    if (typeof err.message === 'string') messages.push(err.message);
    if (err.cause && typeof err.cause.message === 'string') messages.push(err.cause.message);
    if (messages.length === 0) messages.push(String(err));
  }
  return messages.some((msg) => MISSING_SCHEMA_RE.test(msg));
}

/**
 * Executes `operation` without running DDL upfront. If it fails with a missing
 * table/column error and `ensureFn` has not already run for `db`, runs `ensureFn(db)`
 * once and retries `operation` a single time.
 */
export async function withEnsuredSchema(db, ensureFn, operation) {
  try {
    return await operation();
  } catch (err) {
    if (!db || typeof ensureFn !== 'function' || !isMissingSchemaError(err)) {
      throw err;
    }
    const ensuredSet = getEnsuredSet(ensureFn);
    if (ensuredSet.has(db)) {
      throw err;
    }
    await ensureFn(db);
    ensuredSet.add(db);
    return await operation();
  }
}
