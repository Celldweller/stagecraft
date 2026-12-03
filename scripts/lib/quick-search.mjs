/**
 * What the quick search finds: stages, cards, saved dialogs and handouts for a query, which variant a found stage or card shows,
 * and in which order. The search itself is the browsers' (lib/filter.mjs, lib/dialogs.mjs): every word must occur in
 * the name, the variants or the tags of a location, as the search scopes allow; in a dialog's name, tags or the names
 * of its cards. A stage name counts as part of the name.
 *
 * No Foundry globals in here, so everything is testable with `node --test`.
 */
import { compareNatural } from "./filenames.mjs";
import { matchesFilter } from "./filter.mjs";
import { dialogMatchesFilter } from "./dialogs.mjs";
import { mergeTagLists } from "./tags.mjs";
import { matchesTerms, normalizeSearchText, queryTerms } from "./search.mjs";

/** Most results of each kind. */
export const QUICK_SEARCH_LIMIT = 5;

/** The kinds of results, in the order of their groups. */
export const QUICK_SEARCH_KINDS = Object.freeze(["stages", "cards", "dialogs", "handouts"]);

/**
 * @typedef {object} QuickEntry  A found stage or card, in the variant it shows.
 * @property {string} key            Location key (stage) or card key.
 * @property {string|null} variant   Variant label; null for the base variant.
 * @property {string} path           The variant's preferred file.
 * @property {string} label          What the result says.
 */

/**
 * How well a label answers a query: 0 it starts with the query, 1 every word of the query occurs in it, 2 the query
 * found it only through other text (tags, other variants, a dialog's cards). For the start, punctuation does not
 * count: "harbor ni" starts "Harbor (Night)".
 * @param {string} label
 * @param {string[]} terms  Result of `queryTerms`.
 * @returns {0|1|2}
 */
export function labelRank(label, terms) {
  const text = normalizeSearchText(label);
  const words = value => value.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const start = words(terms.join(" "));
  if ( start && words(text).startsWith(start) ) return 0;
  return matchesTerms(text, terms) ? 1 : 2;
}

/**
 * The variant a found location shows: the one whose own text (its label, the tags of its files) holds the most words
 * of the query that the name does not already hold; on a tie the earlier one, so the base variant when no word points
 * elsewhere. "harbor night" finds Harbor and shows "Night"; "nightlund" shows the base variant of Nightlund.
 * @param {{label: string, tags: string[]}[]} variants  In the index's order, the base variant first.
 * @param {string} name                                  The location's name text (with a stage name, if set).
 * @param {string[]} terms
 * @param {{name: boolean, variants: boolean, tags: boolean}} scopes
 * @returns {number}  Index into `variants`.
 */
export function pickVariant(variants, name, terms, scopes) {
  const named = scopes.name ? normalizeSearchText(name) : "";
  const pointing = terms.filter(term => !named.includes(term));
  let best = 0;
  let bestScore = 0;
  variants.forEach((variant, i) => {
    const parts = [];
    if ( scopes.variants ) parts.push(variant.label);
    if ( scopes.tags ) parts.push(...variant.tags);
    const text = normalizeSearchText(parts.join(" "));
    const score = pointing.filter(term => text.includes(term)).length;
    if ( score > bestScore ) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

/**
 * Sort found results by rank, then by label (natural order), and keep the first ones.
 * @template {{label: string, rank: number, key: string}} R
 * @param {R[]} found
 * @param {number} limit
 * @returns {{entries: R[], total: number}}
 */
function bestOf(found, limit) {
  found.sort((a, b) => (a.rank - b.rank) || compareNatural(a.label, b.label) || compareNatural(a.key, b.key));
  return {entries: found.slice(0, limit), total: found.length};
}

/**
 * @typedef {object} PreparedLocation  A location with the text the search looks at, built once per index and tags.
 * @property {import("./filenames.mjs").StageLocation} location
 * @property {string} name                                         The name text searched (with a stage name, if set).
 * @property {{key: string, label: string, path: string, tags: string[]}[]} variants
 * @property {object} record                                       What `matchesFilter` checks.
 */

/**
 * Build the search text of every location: its name, its variants and the tags of their files. This is most of the
 * work of a search, so the quick search keeps the result while index, tags and names stay the same.
 * @param {import("./filenames.mjs").StageLocation[]|null|undefined} locations
 * @param {object} options
 * @param {(path: string) => string[]} options.tagsOf    Tags of a file.
 * @param {string} options.baseLabel                     Label of the base variant (it is searched, as in the browser).
 * @param {(location: import("./filenames.mjs").StageLocation) => string} [options.nameOf]  Name text to search; a
 *   stage name goes in here.
 * @returns {PreparedLocation[]}
 */
export function prepareLocations(locations, {tagsOf, baseLabel, nameOf = location => location.name}) {
  return (locations ?? []).map(location => {
    const variants = location.variants.map(v => ({
      key: (v.variant === null) ? "" : v.variant.toLocaleLowerCase("en"),
      label: v.variant ?? baseLabel,
      path: v.preferred.path,
      tags: mergeTagLists(v.files.map(f => tagsOf(f.path)))
    }));
    const name = nameOf(location);
    const record = {key: location.key, name, variants, tags: mergeTagLists(variants.map(v => v.tags)), folders: []};
    return {location, name, variants, record};
  });
}

/**
 * The prepared locations a query finds, each once in the variant it shows, best first.
 * @param {PreparedLocation[]} prepared  Result of `prepareLocations`.
 * @param {string} query
 * @param {object} options
 * @param {{name: boolean, variants: boolean, tags: boolean}} options.scopes  The browsers' search scopes.
 * @param {(location: import("./filenames.mjs").StageLocation, variant: import("./filenames.mjs").StageVariant)
 *   => string} [options.labelOf]  What a result says.
 * @param {number} [options.limit]
 * @returns {{entries: (QuickEntry & {rank: number})[], total: number}}  `total`: all found, before the limit.
 */
export function searchLocations(prepared, query, {scopes,
  labelOf = (location, variant) => (variant.variant ? `${location.name} (${variant.variant})` : location.name),
  limit = QUICK_SEARCH_LIMIT}) {
  const terms = queryTerms(query);
  if ( !terms.length ) return {entries: [], total: 0};
  const filter = {terms, scopes: {...scopes, folders: false}};
  const found = [];
  for ( const {location, name, variants, record} of prepared ) {
    if ( !matchesFilter(record, filter) ) continue;
    const variant = location.variants[pickVariant(variants, name, terms, scopes)];
    const label = labelOf(location, variant);
    found.push({key: location.key, variant: variant.variant, path: variant.preferred.path, label,
      rank: labelRank(label, terms)});
  }
  return bestOf(found, limit);
}

/**
 * The stages or cards a query finds, each once in the variant it shows, best first: `prepareLocations` and
 * `searchLocations` in one.
 * @param {import("./filenames.mjs").StageLocation[]|null|undefined} locations
 * @param {string} query
 * @param {object} options  The options of both.
 * @returns {{entries: (QuickEntry & {rank: number})[], total: number}}  `total`: all found, before the limit.
 */
export function findLocations(locations, query, options) {
  if ( !queryTerms(query).length ) return {entries: [], total: 0};
  return searchLocations(prepareLocations(locations, options), query, options);
}

/**
 * The saved dialogs a query finds, best first.
 * @template {{id: string, name: string, tags: string[], cards: {location: string}[]}} D
 * @param {D[]} dialogs
 * @param {string} query
 * @param {{cardName?: (key: string) => string, limit?: number}} [options]  `cardName`: a card's name by its key.
 * @returns {{entries: {dialog: D, label: string, key: string, rank: number}[], total: number}}
 */
export function findDialogs(dialogs, query, {cardName = key => key, limit = QUICK_SEARCH_LIMIT} = {}) {
  const terms = queryTerms(query);
  if ( !terms.length ) return {entries: [], total: 0};
  const found = (dialogs ?? [])
    .filter(dialog => dialogMatchesFilter(dialog, {terms}, cardName))
    .map(dialog => ({dialog, label: dialog.name, key: dialog.id, rank: labelRank(dialog.name, terms)}));
  return bestOf(found, limit);
}

/**
 * The next result for an arrow key, round the list.
 * @param {number} active  The chosen result, -1 for none.
 * @param {number} count   Number of results.
 * @param {1|-1} step
 * @returns {number}  -1 if there are no results.
 */
export function stepActive(active, count, step) {
  if ( !count ) return -1;
  if ( active < 0 ) return (step > 0) ? 0 : count - 1;
  return (active + step + count) % count;
}
