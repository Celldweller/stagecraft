/**
 * Own order of the session strip's rows (GM only), shared by the strip and the browsers' sort "Manual". Stored as GM
 * data "session-order" per session and row (lib/session-order.mjs); the browsers use the rows of their kind
 * ("stages", "cards", "handouts").
 */
import { MODULE_ID } from "./constants.mjs";
import { changeGMData, getGMData } from "./gm-data.mjs";
import { getTags } from "./tag-store.mjs";
import { sessionEntries } from "./lib/session.mjs";
import { customNameSorter } from "./name-sort.mjs";
import { variantKey } from "./lib/stage.mjs";
import { locationRanks, moveKeys, orderByKeys, sessionOrderKey, stepKey } from "./lib/session-order.mjs";

/** Hook fired after the order changed (this GM or another). */
export const SESSION_ORDER_HOOK = `${MODULE_ID}.sessionOrderUpdated`;

/**
 * Key of a stage, card or handout entry of the strip: location and variant.
 * @param {{key: string, variant: string|null}} entry
 * @returns {string}
 */
export function entryKey(entry) {
  return variantKey(entry.key, entry.variant);
}

/**
 * The stored order of a row, or none.
 * @param {string|null} session
 * @param {string} row  "stages", "dialogs", "cards" or "handouts".
 * @returns {string[]}
 */
export function getSessionOrder(session, row) {
  const key = sessionOrderKey(session);
  return (key && getGMData("session-order").orders[key]?.[row]) || [];
}

/**
 * Store the order of a row; null takes it back to the order by name.
 * @param {string} session
 * @param {string} row
 * @param {string[]|null} keys
 * @returns {Promise<void>}
 */
export function setSessionOrder(session, row, keys) {
  return changeGMData("session-order", [{op: "order", session, row, keys}]);
}

/**
 * Entries of a row in the session's order.
 * @template T
 * @param {T[]} entries  In their usual order (by name).
 * @param {string|null} session
 * @param {string} row
 * @param {(entry: T) => string} [keyOf]
 * @returns {T[]}
 */
export function orderEntries(entries, session, row, keyOf=entryKey) {
  return orderByKeys(entries, getSessionOrder(session, row), keyOf);
}

/**
 * The entries of a session in an index (one per variant carrying the tag), in the session's order; the others follow
 * by name as the setting "Sort by Name" says (name-sort.mjs).
 * @param {import("./media-index.mjs").MediaIndexData|null} index
 * @param {string|null} session
 * @param {string} row  "stages", "cards" or "handouts".
 * @returns {{key: string, name: string, variant: string|null, path: string}[]}
 */
export function orderedSessionEntries(index, session, row) {
  const entries = sessionEntries(index?.locations, getTags, session, {customNameOf: customNameSorter(row)});
  return orderEntries(entries, session, row);
}

/**
 * Where each location of an index stands in a session's row (the place of its first variant there).
 * @param {import("./media-index.mjs").MediaIndexData|null} index
 * @param {string} session
 * @param {string} row
 * @returns {Map<string, number>}  Location key → rank.
 */
export function sessionLocationRanks(index, session, row) {
  const entries = orderedSessionEntries(index, session, row);
  return locationRanks(entries.map(entryKey), new Map(entries.map(e => [entryKey(e), e.key])));
}

/**
 * Move all entries of a location in a session's row as a block next to another location (the browsers' "Manual").
 * @param {import("./media-index.mjs").MediaIndexData|null} index
 * @param {string} session
 * @param {string} row
 * @param {string} location  Location key to move.
 * @param {string} target    Location key to put it next to.
 * @param {{after?: boolean}} [options]  After the target's entries instead of before them.
 * @returns {Promise<void>}
 */
export async function moveSessionLocation(index, session, row, location, target, {after=false} = {}) {
  const entries = orderedSessionEntries(index, session, row);
  const keys = entries.map(entryKey);
  const of = key => entries.filter(e => e.key === key).map(entryKey);
  const targets = of(target);
  if ( !targets.length || (location === target) ) return;
  const next = moveKeys(keys, of(location), after ? targets.at(-1) : targets[0], {after});
  if ( next.join("\n") !== keys.join("\n") ) await setSessionOrder(session, row, next);
}

/**
 * Move one key of a row (in the order shown) a place forward or back and store the row.
 * @param {string} session
 * @param {string} row
 * @param {string[]} keys  The row as shown.
 * @param {string} key
 * @param {number} step  -1 or 1.
 * @returns {Promise<boolean>}  Whether anything moved.
 */
export async function stepSessionKey(session, row, keys, key, step) {
  const next = stepKey(keys, key, step);
  if ( next.join("\n") === keys.join("\n") ) return false;
  await setSessionOrder(session, row, next);
  return true;
}
