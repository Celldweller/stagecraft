/**
 * Own order of the session strip's rows, per session (GM data "session-order"). Pure logic, no Foundry globals.
 *
 * - Stored per session (its value in lower case, e.g. "e137") and row: the keys in their order. Stage, card and
 *   handout entries are keyed by location and variant (lib/stage.mjs `variantKey`), dialogs by their id.
 * - Shown: the entries with a stored key in that order, then the others in their usual order (by name). Keys of
 *   entries that are gone are ignored; the next move stores the row without them.
 * - The browsers' sort "Manual" puts a location where its first variant stands in the row.
 */

/** The rows of the strip that keep an order. */
export const ORDER_ROWS = Object.freeze(["stages", "dialogs", "cards", "handouts"]);

/** Most keys kept per row (far above a real session). */
export const MAX_ORDER_KEYS = 1000;

const MAX_KEY_LENGTH = 1024;
const MAX_SESSION_LENGTH = 64;

const isPlainObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);

/**
 * The key a session's order is stored under: its value in lower case, or null if it is no usable session value.
 * @param {unknown} session  e.g. "E137".
 * @returns {string|null}
 */
export function sessionOrderKey(session) {
  if ( typeof session !== "string" ) return null;
  const key = session.trim().toLocaleLowerCase("en");
  return (key && (key.length <= MAX_SESSION_LENGTH)) ? key : null;
}

/**
 * Clean a stored list of keys: strings only, each once, at most MAX_ORDER_KEYS.
 * @param {unknown} keys
 * @returns {string[]|null}  Null if nothing usable is left.
 */
export function sanitizeOrderKeys(keys) {
  if ( !Array.isArray(keys) ) return null;
  const seen = new Set();
  for ( const key of keys ) {
    if ( (typeof key !== "string") || !key || (key.length > MAX_KEY_LENGTH) || seen.has(key) ) continue;
    seen.add(key);
    if ( seen.size >= MAX_ORDER_KEYS ) break;
  }
  return seen.size ? [...seen] : null;
}

/**
 * Clean the stored orders: session key → row → keys. Never throws; anything unusable is dropped.
 * @param {unknown} data
 * @returns {Record<string, Record<string, string[]>>}  With null prototypes.
 */
export function sanitizeSessionOrders(data) {
  const result = Object.create(null);
  if ( !isPlainObject(data) ) return result;
  for ( const [session, rows] of Object.entries(data) ) {
    const key = sessionOrderKey(session);
    if ( !key || (key !== session) || !isPlainObject(rows) ) continue;
    const clean = Object.create(null);
    for ( const row of ORDER_ROWS ) {
      const keys = sanitizeOrderKeys(rows[row]);
      if ( keys ) clean[row] = keys;
    }
    if ( Object.keys(clean).length ) result[key] = clean;
  }
  return result;
}

/**
 * Apply one change to cleaned orders, returning new orders (the ones passed in stay as they are).
 * @param {Record<string, Record<string, string[]>>} orders
 * @param {{session: string, row: string, keys: string[]|null}} change  keys null: back to the order by name.
 * @returns {Record<string, Record<string, string[]>>}
 */
export function setOrder(orders, {session, row, keys}) {
  const key = sessionOrderKey(session);
  const next = Object.assign(Object.create(null), orders);
  if ( !key || !ORDER_ROWS.includes(row) ) return next;
  const rows = Object.assign(Object.create(null), next[key]);
  const clean = sanitizeOrderKeys(keys);
  if ( clean ) rows[row] = clean;
  else delete rows[row];
  if ( Object.keys(rows).length ) next[key] = rows;
  else delete next[key];
  return next;
}

/**
 * Items in the stored order: those with a stored key first, in that order, then the rest in the order given.
 * @template T
 * @param {T[]} items
 * @param {string[]} keys  Stored order (may name items that are gone).
 * @param {(item: T) => string} keyOf
 * @returns {T[]}  A new list.
 */
export function orderByKeys(items, keys, keyOf) {
  if ( !keys?.length ) return [...items];
  const rank = new Map(keys.map((key, i) => [key, i]));
  const ranked = [];
  const rest = [];
  for ( const item of items ) {
    if ( rank.has(keyOf(item)) ) ranked.push(item);
    else rest.push(item);
  }
  ranked.sort((a, b) => rank.get(keyOf(a)) - rank.get(keyOf(b)));
  return [...ranked, ...rest];
}

/**
 * Move some keys as a block before or after a target key. Keys not in the list are ignored.
 * @param {string[]} keys      The row in its current order.
 * @param {string[]} moving    Keys to move, kept in their order in the row.
 * @param {string|null} target Key to put them next to; null: to the end.
 * @param {{after?: boolean}} [options]  After the target's block instead of before it.
 * @returns {string[]}  A new list; the same order if the target is one of the moving keys.
 */
export function moveKeys(keys, moving, target, {after=false} = {}) {
  const set = new Set(moving);
  if ( (target !== null) && set.has(target) ) return [...keys];
  const block = keys.filter(key => set.has(key));
  const rest = keys.filter(key => !set.has(key));
  if ( !block.length ) return [...keys];
  let at = (target === null) ? rest.length : rest.indexOf(target);
  if ( at === -1 ) return [...keys];
  if ( after ) at++;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/**
 * Move one key a place forward or back.
 * @param {string[]} keys
 * @param {string} key
 * @param {number} step  -1 or 1.
 * @returns {string[]}  A new list; the same order at the row's start or end.
 */
export function stepKey(keys, key, step) {
  const from = keys.indexOf(key);
  const to = from + Math.sign(step);
  if ( (from === -1) || (to < 0) || (to >= keys.length) ) return [...keys];
  const next = [...keys];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/**
 * The place of each location in an ordered row: where its first variant stands.
 * @param {string[]} keys  Entry keys in order.
 * @param {Map<string, string>} locationOf  Entry key → location key.
 * @returns {Map<string, number>}  Location key → rank.
 */
export function locationRanks(keys, locationOf) {
  const ranks = new Map();
  keys.forEach((key, i) => {
    const location = locationOf.get(key);
    if ( (location !== undefined) && !ranks.has(location) ) ranks.set(location, i);
  });
  return ranks;
}
