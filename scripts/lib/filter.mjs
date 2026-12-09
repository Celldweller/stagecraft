/**
 * Pure logic of the browser's filter bar: free text with search scopes, tag and variant chips, suggestions.
 * No Foundry globals, testable with `node --test`.
 *
 * - Free text searches the enabled scopes (name, variants, tags, folders); every word must occur. The scope "name"
 *   covers the name from the file and the custom name (a stage name, a handout's name for the players).
 * - A tag chip matches exactly that tag (case-insensitive): `Night` never matches `Nightlund`.
 * - A variant chip keeps locations that have that variant; the tile then shows it.
 * - A chip can exclude instead (`exclude: true`): a tag chip then drops the locations with that tag, a variant chip
 *   those with that variant. A leading "-" in the input makes the suggestions exclude (`-Location:Ivory`, `-#…`,
 *   `-/…`). In the free text a word with "-" excludes (`harbor -night`).
 * - Chips and free text all apply together.
 */
import { normalizeSearchText, queryTerms, matchesQuery } from "./search.mjs";
import { normalizeTag, splitTag } from "./tags.mjs";
import { compareBase } from "./filenames.mjs";

/** Search scopes of the free text, with their default. */
export const DEFAULT_SCOPES = Object.freeze({name: true, variants: true, tags: true, folders: false});

/** Chip types. */
export const CHIP_TYPES = Object.freeze(["tag", "variant"]);

/** Most suggestions shown at once. */
export const MAX_SUGGESTIONS = 8;

/**
 * @typedef {object} FilterRecord  What the filter knows about one location.
 * @property {string} key
 * @property {string} name        From the file name.
 * @property {string} [customName]  The GM's own name for it (stage name, handout name for the players), if set.
 * @property {{key: string, label: string, path: string}[]} variants  `key` is "" for the base variant.
 * @property {string[]} tags
 * @property {string[]} folders
 */

/**
 * @typedef {object} Chip
 * @property {"tag"|"variant"} type
 * @property {string} value  Tag as stored, or the variant label.
 * @property {true} [exclude]  The chip drops what it names instead of keeping only that.
 */

const keyOf = text => String(text).toLocaleLowerCase("en");

/**
 * Normalise the stored scopes (client setting); unknown keys dropped, missing ones defaulted.
 * @param {unknown} value
 * @returns {{name: boolean, variants: boolean, tags: boolean, folders: boolean}}
 */
export function normalizeScopes(value) {
  const source = (value && (typeof value === "object")) ? value : {};
  return Object.fromEntries(Object.entries(DEFAULT_SCOPES).map(([scope, fallback]) => {
    const v = source[scope];
    return [scope, typeof v === "boolean" ? v : fallback];
  }));
}

/**
 * Normalise a list of chips (e.g. the pinned ones from a world setting). Invalid ones dropped, duplicates removed.
 * @param {unknown} value
 * @returns {Chip[]}
 */
export function normalizeChips(value) {
  if ( !Array.isArray(value) ) return [];
  const seen = new Set();
  const chips = [];
  for ( const raw of value ) {
    if ( !raw || (typeof raw !== "object") || !CHIP_TYPES.includes(raw.type) ) continue;
    const text = (raw.type === "tag") ? normalizeTag(raw.value) : normalizeVariantLabel(raw.value);
    if ( !text ) continue;
    const id = chipId({type: raw.type, value: text});
    if ( seen.has(id) ) continue;
    seen.add(id);
    chips.push(raw.exclude === true ? {type: raw.type, value: text, exclude: true} : {type: raw.type, value: text});
    if ( chips.length >= 50 ) break;
  }
  return chips;
}

/** @param {unknown} value */
function normalizeVariantLabel(value) {
  if ( typeof value !== "string" ) return null;
  const text = value.replace(/\s+/g, " ").trim();
  return (text && (text.length <= 64)) ? text : null;
}

/**
 * Identity of a chip, case-insensitive. A chip and its opposite (excluding) have the same identity.
 * @param {Chip} chip
 * @returns {string}
 */
export function chipId(chip) {
  return `${chip.type}:${keyOf(chip.value)}`;
}

/**
 * What the input currently means for the suggestions: `#…` asks for a tag, `/…` for a variant, anything else is
 * free text. A leading "-" (before `#`, `/` or text) asks to exclude; `query` is then the text after it.
 * @param {string} text
 * @returns {{kind: "tag"|"variant"|"text", query: string, exclude: boolean}}
 */
export function parseFilterInput(text) {
  const value = String(text ?? "");
  let rest = value.trimStart();
  const exclude = /^-[^\s-]/.test(rest);
  if ( exclude ) rest = rest.slice(1);
  if ( rest.startsWith("#") ) return {kind: "tag", query: rest.slice(1).trim(), exclude};
  if ( rest.startsWith("/") ) return {kind: "variant", query: rest.slice(1).trim(), exclude};
  return {kind: "text", query: rest.trim(), exclude};
}

/**
 * The words of the free text, or none while the input asks for a tag or variant (`#…`, `/…`, also after "-"): those
 * only suggest. A word with "-" excludes (see `matchesQuery`).
 * @param {string} text
 * @returns {string[]}
 */
export function filterTerms(text) {
  return (parseFilterInput(text).kind === "text") ? queryTerms(text) : [];
}

/**
 * Normalised search text of a record for the enabled scopes.
 * @param {FilterRecord} record
 * @param {ReturnType<typeof normalizeScopes>} scopes
 * @returns {string}
 */
export function searchTextOf(record, scopes) {
  const parts = [];
  if ( scopes.name ) parts.push(record.name, record.customName ?? "");
  if ( scopes.variants ) parts.push(...record.variants.map(v => v.label));
  if ( scopes.tags ) parts.push(...record.tags);
  if ( scopes.folders ) parts.push(...record.folders);
  return normalizeSearchText(parts.join(" "));
}

/**
 * Whether a record passes all chips and the free text.
 * @param {FilterRecord} record
 * @param {{terms?: string[], scopes?: ReturnType<typeof normalizeScopes>, chips?: Chip[]}} filter
 * @returns {boolean}
 */
export function matchesFilter(record, {terms=[], scopes=DEFAULT_SCOPES, chips=[]} = {}) {
  for ( const chip of chips ) {
    let has;
    if ( chip.type === "tag" ) {
      const wanted = keyOf(chip.value);
      has = record.tags.some(tag => keyOf(tag) === wanted);
    }
    else has = Boolean(findVariant(record, chip.value));
    if ( has === Boolean(chip.exclude) ) return false;
  }
  return !terms.length || matchesQuery(searchTextOf(record, scopes), terms);
}

/**
 * The variant a tile should show under the chips: the first including variant chip's, otherwise null (= base).
 * @param {FilterRecord} record
 * @param {Chip[]} chips
 * @returns {{key: string, label: string, path: string}|null}
 */
export function shownVariant(record, chips) {
  const chip = chips.find(c => (c.type === "variant") && !c.exclude);
  return chip ? findVariant(record, chip.value) : null;
}

/** @param {FilterRecord} record @param {string} label */
function findVariant(record, label) {
  const wanted = keyOf(label);
  return record.variants.find(v => v.key && (keyOf(v.label) === wanted)) ?? null;
}

/**
 * Tags and variants across all records, with the number of locations having each.
 * @param {FilterRecord[]} records
 * @returns {{type: "tag"|"variant", value: string, count: number}[]}
 */
export function collectFilterValues(records) {
  /** @type {Map<string, {type: "tag"|"variant", value: string, count: number}>} */
  const values = new Map();
  const add = (type, value) => {
    const id = `${type}:${keyOf(value)}`;
    const entry = values.get(id) ?? {type, value, count: 0};
    entry.count++;
    values.set(id, entry);
  };
  for ( const record of records ) {
    for ( const tag of new Set(record.tags.map(keyOf)) ) add("tag", record.tags.find(t => keyOf(t) === tag));
    for ( const variant of record.variants ) if ( variant.key ) add("variant", variant.label);
  }
  return [...values.values()];
}

/**
 * Suggestions for the input: tags and variants whose text contains the query.
 * Starts-with matches first (on the whole tag or its value), then by count, then alphabetically.
 * @param {ReturnType<typeof collectFilterValues>} values
 * @param {{kind: "tag"|"variant"|"text", query: string, exclude?: boolean}} input
 * @param {{chips?: Chip[], limit?: number}} [options]  Values already chosen as chips the same way (including or
 *   excluding) are left out; a chip of the opposite way is offered, to turn it round.
 * @returns {ReturnType<typeof collectFilterValues>}
 */
export function suggestFilters(values, {kind, query, exclude=false}, {chips=[], limit=MAX_SUGGESTIONS} = {}) {
  const q = normalizeSearchText(query);
  if ( !q && (kind === "text") ) return [];
  const taken = new Set(chips.filter(c => Boolean(c.exclude) === exclude).map(chipId));
  const scored = [];
  for ( const value of values ) {
    if ( (kind !== "text") && (value.type !== kind) ) continue;
    if ( taken.has(chipId(value)) ) continue;
    const whole = normalizeSearchText(value.value);
    const part = (value.type === "tag") ? normalizeSearchText(splitTag(value.value).value) : whole;
    if ( q && !whole.includes(q) ) continue;
    const starts = !q || whole.startsWith(q) || part.startsWith(q);
    scored.push({value, starts});
  }
  return scored
    .sort((a, b) => (Number(b.starts) - Number(a.starts)) || (b.value.count - a.value.count)
      || compareBase(a.value.value, b.value.value))
    .slice(0, limit)
    .map(s => s.value);
}

/**
 * The chip a `#…` or `/…` input stands for when confirmed with Enter: an exact match of the whole tag,
 * or of a tag's value if only one tag has that value. Null if nothing matches exactly.
 * @param {ReturnType<typeof collectFilterValues>} values
 * @param {{kind: "tag"|"variant"|"text", query: string, exclude?: boolean}} input
 * @returns {Chip|null}  Excluding if the input starts with "-".
 */
export function exactFilter(values, {kind, query, exclude=false}) {
  if ( (kind === "text") || !query ) return null;
  const q = keyOf(query.replace(/\s+/g, " ").trim());
  const ofKind = values.filter(v => v.type === kind);
  const chip = value => (exclude ? {type: kind, value, exclude: true} : {type: kind, value});
  const whole = ofKind.find(v => keyOf(v.value) === q);
  if ( whole ) return chip(whole.value);
  if ( kind !== "tag" ) return null;
  const byValue = ofKind.filter(v => keyOf(splitTag(v.value).value) === q);
  return (byValue.length === 1) ? chip(byValue[0].value) : null;
}

/**
 * The chips after adding one: new at the end, or a chip of the same identity turned to the new one's way (including
 * or excluding) in its place. The list passed in is not changed.
 * @param {Chip[]} chips
 * @param {Chip} chip
 * @returns {Chip[]}
 */
export function withChip(chips, chip) {
  const next = {type: chip.type, value: chip.value};
  if ( chip.exclude ) next.exclude = true;
  const index = chips.findIndex(c => chipId(c) === chipId(next));
  if ( index === -1 ) return [...chips, next];
  return chips.map((c, i) => ((i === index) ? {...next, value: c.value} : c));
}

/** Re-exported for the browser, so it needs only this module for filtering. */
export { queryTerms };
