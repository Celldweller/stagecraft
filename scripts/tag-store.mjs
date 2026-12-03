/**
 * Stored tags: path → tags, for stages and cards, in the GM data file "tags" (gm-data.mjs), so players never load
 * them.
 *
 * - The file is cleaned on read (lib/gm-data.mjs), so a hand-edited or damaged file never reaches the UI unchecked.
 * - Writes go through `updateTags`, which queues a batch of changes as one operation.
 * - Every change (also from another GM) fires TAGS_HOOK on the GMs' clients.
 */
import { MODULE_ID } from "./constants.mjs";
import { getSetting } from "./settings.mjs";
import { changeGMData, getGMData } from "./gm-data.mjs";
import { parseTagOrder } from "./lib/tags.mjs";
import { compareBase } from "./lib/filenames.mjs";

/** Hook fired after the stored tags changed: `(tagMap)`. */
export const TAGS_HOOK = `${MODULE_ID}.tagsUpdated`;

/** @returns {Record<string, string[]>}  All tags by path. Do not modify; use `updateTags`. */
export function getTagMap() {
  return getGMData("tags").tags;
}

/**
 * Display order of the tag prefixes (world setting "tagOrder").
 * @returns {string[]}
 */
export function getTagOrder() {
  return parseTagOrder(getSetting("tagOrder"));
}

/**
 * Tags of one file.
 * @param {string} path
 * @returns {string[]}
 */
export function getTags(path) {
  return getTagMap()[path] ?? [];
}

/**
 * All tags in use with the number of files carrying them, most frequent first.
 * @returns {{tag: string, count: number}[]}
 */
export function getKnownTags() {
  const counts = new Map();
  for ( const tags of Object.values(getTagMap()) ) {
    for ( const tag of tags ) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({tag, count}))
    .sort((a, b) => (b.count - a.count) || compareBase(a.tag, b.tag));
}

/**
 * Replace the tags of several files in one change. An empty list removes the file's entry. Applies at once; the
 * file is saved in the background. GM only.
 * @param {Record<string, string[]>} changes  Path → new tags.
 * @returns {Promise<void>}
 */
export async function updateTags(changes) {
  if ( !game.user.isGM ) throw new Error(game.i18n.localize("STAGECRAFT.Errors.GMOnly"));
  // Null prototype, so a path named "__proto__" stays an ordinary key.
  await changeGMData("tags", [{op: "tags", changes: Object.assign(Object.create(null), changes)}]);
}

/** The tags or their display order changed: tell the UI. */
export function onTagsChanged() {
  Hooks.callAll(TAGS_HOOK, getTagMap());
}
