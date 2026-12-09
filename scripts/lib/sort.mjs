/**
 * Sort orders of the browsers (stage and card browser): by name, recently shown first, by session (newest first),
 * grouped by the values of a tag prefix, or in the own order of a session (the session strip's, see
 * session-order.mjs). Also the list "recently shown" (keys with the time they were last shown).
 *
 * No Foundry globals in here, so everything is testable with `node --test`.
 */
import { compareNatural } from "./filenames.mjs";
import { splitTag } from "./tags.mjs";

/** Sort modes, in the order the browser offers them. */
export const SORT_MODES = Object.freeze(["name", "recent", "session", "group", "manual"]);

/** The tag prefix of the session sort. */
export const SESSION_PREFIX = "Session";

/** Default: by name; the prefix is kept for "grouped" (Location until another one was chosen). */
export const DEFAULT_SORT = Object.freeze({mode: "name", prefix: "Location"});

/**
 * What "by name" means (setting "Sort by Name"): the file name, or the custom name where one is set, then the file
 * name (`compareNames`).
 */
export const NAME_SORTS = Object.freeze(["file", "custom"]);

/** Entries kept in a list "recently shown"; older ones drop out. */
export const MAX_RECENT = 100;

/** Longest accepted key or prefix; keys are location keys (file names), far shorter in practice. */
const MAX_KEY_LENGTH = 512;
const MAX_PREFIX_LENGTH = 64;

/**
 * @typedef {object} SortChoice
 * @property {"name"|"recent"|"session"|"group"|"manual"} mode
 * @property {string} prefix  Tag prefix of "group".
 */

/**
 * @typedef {object} RecentEntry
 * @property {string} key  Location key (stage) or card key.
 * @property {number} at   When it was last shown (ms since the epoch).
 */

/**
 * @typedef {object} SortSection
 * @property {string|null} value  The group's tag value; null for the records without one (grouped) or for the
 *                                single section of the other modes.
 * @property {object[]} records
 */

/**
 * Read a stored sort choice. Never throws; anything unknown becomes the default.
 * @param {unknown} value
 * @returns {SortChoice}
 */
export function normalizeSort(value) {
  const source = (value && (typeof value === "object")) ? value : {};
  const mode = SORT_MODES.includes(source.mode) ? source.mode : DEFAULT_SORT.mode;
  const prefix = (typeof source.prefix === "string") ? source.prefix.trim() : "";
  const valid = prefix && !prefix.includes(":") && (prefix.length <= MAX_PREFIX_LENGTH);
  return {mode, prefix: valid ? prefix : DEFAULT_SORT.prefix};
}

/**
 * Whether a sort choice is the default order (the prefix only matters while grouped).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDefaultSort(value) {
  return normalizeSort(value).mode === DEFAULT_SORT.mode;
}

/**
 * Read a stored list "recently shown": newest first, each key once, at most MAX_RECENT entries. Never throws.
 * @param {unknown} value
 * @returns {RecentEntry[]}
 */
export function normalizeRecent(value) {
  if ( !Array.isArray(value) ) return [];
  const seen = new Set();
  const result = [];
  for ( const entry of value ) {
    const key = entry?.key;
    const at = entry?.at;
    if ( (typeof key !== "string") || !key || (key.length > MAX_KEY_LENGTH) || seen.has(key) ) continue;
    if ( !Number.isFinite(at) || (at < 0) ) continue;
    seen.add(key);
    result.push({key, at});
    if ( result.length >= MAX_RECENT ) break;
  }
  return result;
}

/**
 * Put keys at the front of a list "recently shown" (the first key first), dropping their older entries.
 * @param {unknown} list
 * @param {string[]} keys
 * @param {number} at
 * @returns {RecentEntry[]}
 */
export function pushRecent(list, keys, at) {
  const fresh = normalizeRecent(keys.map(key => ({key, at})));
  const keep = new Set(fresh.map(e => e.key));
  return normalizeRecent([...fresh, ...normalizeRecent(list).filter(e => !keep.has(e.key))]);
}

/**
 * Values of the tags with a prefix (case-insensitive), each once.
 * @param {string[]} tags
 * @param {string} prefix
 * @returns {string[]}
 */
export function prefixValues(tags, prefix) {
  const wanted = prefix.toLowerCase();
  const seen = new Set();
  const values = [];
  for ( const tag of tags ?? [] ) {
    const split = splitTag(String(tag));
    if ( (split.prefix === null) || (split.prefix.toLowerCase() !== wanted) || !split.value ) continue;
    const key = split.value.toLowerCase();
    if ( seen.has(key) ) continue;
    seen.add(key);
    values.push(split.value);
  }
  return values;
}

/**
 * Prefixes offered for grouping: those of the tag order first (in that order), then any other prefix the tags use,
 * A–Z. Case-insensitive; the first spelling wins.
 * @param {string[]} order       Parsed tag order (lib/tags.mjs parseTagOrder).
 * @param {Iterable<string>} tags
 * @returns {string[]}
 */
export function groupPrefixes(order, tags) {
  const seen = new Set(order.map(p => p.toLowerCase()));
  const others = [];
  for ( const tag of tags ) {
    const {prefix} = splitTag(String(tag));
    if ( (prefix === null) || seen.has(prefix.toLowerCase()) ) continue;
    seen.add(prefix.toLowerCase());
    others.push(prefix);
  }
  return [...order, ...others.sort(compareNatural)];
}

/**
 * Compare two entries by name: by the name from the file, or with `customNames` by the custom name where one is set
 * (else the file name), then by the file name. The key decides between equal names.
 * @param {{key: string, name: string, customName?: string}} a
 * @param {{key: string, name: string, customName?: string}} b
 * @param {boolean} [customNames]
 * @returns {number}
 */
export function compareNames(a, b, customNames=false) {
  const first = customNames
    ? compareNatural(a.customName || a.name, b.customName || b.name) : 0;
  return first || compareNatural(a.name, b.name) || compareNatural(a.key, b.key);
}

/**
 * Sort records into sections.
 * - "name": one section, A–Z with numbers in natural order.
 * - "recent": one section; recently shown first (newest first), the others by name.
 * - "session": one section; by the newest session tag (natural order, descending), the others by name at the end.
 * - "manual": one section; the records with a rank first (lowest first), the others by name. Without ranks by name.
 * - "group": a section per value of the prefix (A–Z; for Session newest first), then the records without one
 *   (value null). A record with several values is in the group that comes first. Within a section by name.
 * "By name" means the name from the file, or with `customNames` the custom name where one is set (see `compareNames`).
 * @template {{key: string, name: string, customName?: string, tags: string[]}} R
 * @param {R[]} records
 * @param {unknown} sort
 * @param {{recent?: unknown, manual?: Map<string, number>|null, customNames?: boolean}} [options]
 *   manual: rank of each key ("manual"); customNames: sort by the custom name, then the file name.
 * @returns {{grouped: boolean, sections: {value: string|null, records: R[]}[]}}
 */
export function sortRecords(records, sort, {recent=[], manual=null, customNames=false} = {}) {
  const {mode, prefix} = normalizeSort(sort);
  const byName = (a, b) => compareNames(a, b, customNames);
  const list = [...records];

  if ( mode === "recent" ) {
    const rank = new Map(normalizeRecent(recent).map((e, i) => [e.key, i]));
    list.sort((a, b) => compareRanks(rank.get(a.key), rank.get(b.key)) || byName(a, b));
    return {grouped: false, sections: [{value: null, records: list}]};
  }

  if ( mode === "manual" ) {
    list.sort((a, b) => compareRanks(manual?.get(a.key), manual?.get(b.key)) || byName(a, b));
    return {grouped: false, sections: [{value: null, records: list}]};
  }

  if ( mode === "session" ) {
    const newest = new Map(list.map(r => [r, firstValue(prefixValues(r.tags, SESSION_PREFIX), true)]));
    list.sort((a, b) => compareValues(newest.get(a), newest.get(b), true) || byName(a, b));
    return {grouped: false, sections: [{value: null, records: list}]};
  }

  if ( mode === "group" ) {
    const descending = prefix.toLowerCase() === SESSION_PREFIX.toLowerCase();
    const groups = new Map();
    const without = [];
    for ( const record of list ) {
      const value = firstValue(prefixValues(record.tags, prefix), descending);
      if ( value === null ) {
        without.push(record);
        continue;
      }
      const key = value.toLowerCase();
      if ( !groups.has(key) ) groups.set(key, {value, records: []});
      groups.get(key).records.push(record);
    }
    const sections = [...groups.values()].sort((a, b) => compareValues(a.value, b.value, descending));
    for ( const section of sections ) section.records.sort(byName);
    if ( without.length ) sections.push({value: null, records: without.sort(byName)});
    return {grouped: true, sections};
  }

  return {grouped: false, sections: [{value: null, records: list.sort(byName)}]};
}

/**
 * The value that sorts first, or null.
 * @param {string[]} values
 * @param {boolean} descending
 * @returns {string|null}
 */
function firstValue(values, descending) {
  let best = null;
  for ( const value of values ) {
    if ( (best === null) || (compareValues(value, best, descending) < 0) ) best = value;
  }
  return best;
}

/**
 * Compare two tag values in natural order; null (no value) always last.
 * @param {string|null} a
 * @param {string|null} b
 * @param {boolean} descending
 * @returns {number}
 */
function compareValues(a, b, descending) {
  if ( a === b ) return 0;
  if ( a === null ) return 1;
  if ( b === null ) return -1;
  return descending ? compareNatural(b, a) : compareNatural(a, b);
}

/**
 * Compare two ranks of the list "recently shown"; no rank (never shown) last.
 * @param {number|undefined} a
 * @param {number|undefined} b
 * @returns {number}
 */
function compareRanks(a, b) {
  if ( a === b ) return 0;
  if ( a === undefined ) return 1;
  if ( b === undefined ) return -1;
  return a - b;
}
