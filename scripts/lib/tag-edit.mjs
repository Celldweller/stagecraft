/**
 * Pure helpers for the tag editor: what a selection carries, and which files a change touches.
 *
 * A target is one selected location with the files in scope (the chosen variants, all formats each).
 * Edits are differences (add / remove / rename), never a replacement, so tags the GM did not touch stay as they are.
 * A rename applies to the files in scope, or with `everywhere` to every file (and, outside this module, to the
 * saved dialogs and pinned filters).
 * No Foundry globals, testable with `node --test`.
 */
import { normalizeTag, normalizeTagList, tagDisplayRank } from "./tags.mjs";
import { compareBase } from "./filenames.mjs";

/**
 * @typedef {object} EditTarget
 * @property {string} key      Location key.
 * @property {string[]} files  Paths in scope.
 */

/**
 * @typedef {object} TagSummary
 * @property {string} tag
 * @property {number} count    Targets carrying the tag on at least one file in scope.
 * @property {number} total    Targets with at least one file in scope.
 * @property {boolean} partial Whether only some targets carry it.
 */

/**
 * @typedef {object} TagRename
 * @property {string} from
 * @property {string} to
 * @property {boolean} [everywhere]  All files, not only those in scope.
 */

const keyOf = tag => tag.toLocaleLowerCase("en");

/**
 * Tags of a selection with counts, in display order (then alphabetically).
 * @param {EditTarget[]} targets
 * @param {Record<string, string[]>} tagMap
 * @param {string[]} [order]  Display order of the prefixes, from `parseTagOrder`.
 * @returns {TagSummary[]}
 */
export function summarizeTags(targets, tagMap, order) {
  const active = targets.filter(t => t.files.length);
  /** @type {Map<string, {tag: string, count: number}>} */
  const byKey = new Map();
  for ( const target of active ) {
    const seen = new Set();
    for ( const file of target.files ) {
      for ( const tag of tagMap[file] ?? [] ) {
        const key = keyOf(tag);
        if ( seen.has(key) ) continue;
        seen.add(key);
        const entry = byKey.get(key) ?? {tag, count: 0};
        entry.count++;
        byKey.set(key, entry);
      }
    }
  }
  return [...byKey.values()]
    .map(({tag, count}) => ({tag, count, total: active.length, partial: count < active.length}))
    .sort((a, b) => (tagDisplayRank(a.tag, order) - tagDisplayRank(b.tag, order)) || compareBase(a.tag, b.tag));
}

/**
 * A tag list with one tag renamed (case-insensitive). The new name takes the old one's place; if the list already
 * carries the new name as another tag, the two are merged and the existing spelling stays.
 * @param {string[]} tags
 * @param {string} from
 * @param {string} to
 * @returns {string[]|null}  The new list, or null if the list does not carry `from`.
 */
export function renameInList(tags, from, to) {
  const fromKey = keyOf(from);
  const toKey = keyOf(to);
  const index = tags.findIndex(tag => keyOf(tag) === fromKey);
  if ( index === -1 ) return null;
  const next = [...tags];
  if ( (toKey !== fromKey) && tags.some(tag => keyOf(tag) === toKey) ) next.splice(index, 1);
  else next[index] = to;
  return normalizeTagList(next);
}

/**
 * Where a tag is used outside the scope: files not in scope (unchecked variants included) and dialogs.
 * @param {Record<string, string[]>} tagMap
 * @param {EditTarget[]} targets
 * @param {string} tag
 * @param {{tags: string[]}[]} [dialogs]
 * @returns {{files: number, dialogs: number}}
 */
export function tagUsesOutside(tagMap, targets, tag, dialogs=[]) {
  const key = keyOf(tag);
  const inScope = new Set(targets.flatMap(t => t.files));
  const carries = tags => tags.some(t => keyOf(t) === key);
  let files = 0;
  for ( const [path, tags] of Object.entries(tagMap) ) {
    if ( !inScope.has(path) && carries(tags) ) files++;
  }
  return {files, dialogs: dialogs.filter(d => carries(d.tags)).length};
}

/**
 * Rename tags in a list of filter chips; chips of other types stay.
 * @param {{type: string, value: string}[]} chips
 * @param {TagRename[]} renames
 * @returns {{type: string, value: string}[]|null}  The new list, or null if nothing changed.
 */
export function renameChips(chips, renames) {
  let changed = false;
  const next = chips.map(chip => {
    if ( chip.type !== "tag" ) return chip;
    let value = chip.value;
    for ( const {from, to} of renames ) if ( keyOf(value) === keyOf(from) ) value = to;
    if ( value === chip.value ) return chip;
    changed = true;
    return {...chip, value};
  });
  return changed ? next : null;
}

/**
 * New tag lists for the files whose tags change. Renames run first, then removal, then additions, so a tag in both
 * "remove" and "add" ends up added. Matching is case-insensitive; an existing spelling is kept.
 * @param {Record<string, string[]>} tagMap
 * @param {EditTarget[]} targets
 * @param {{add?: string[], remove?: string[], rename?: TagRename[]}} edit
 * @returns {Record<string, string[]>}  Path → new tags (empty list = remove all), only for changed files.
 */
export function applyTagEdit(tagMap, targets, {add=[], remove=[], rename=[]}) {
  const adding = normalizeTagList(add);
  const removing = new Set(normalizeTagList(remove).map(keyOf));
  const renames = rename
    .map(r => ({from: normalizeTag(r.from), to: normalizeTag(r.to), everywhere: r.everywhere === true}))
    .filter(r => r.from && r.to);
  const changes = Object.create(null);
  const files = new Set(targets.flatMap(t => t.files));
  const paths = renames.some(r => r.everywhere) ? new Set([...files, ...Object.keys(tagMap)]) : files;
  for ( const file of paths ) {
    const current = tagMap[file] ?? [];
    let next = current;
    const inScope = files.has(file);
    for ( const r of renames ) {
      if ( r.everywhere || inScope ) next = renameInList(next, r.from, r.to) ?? next;
    }
    if ( inScope ) {
      next = next.filter(tag => !removing.has(keyOf(tag)));
      const present = new Set(next.map(keyOf));
      for ( const tag of adding ) {
        if ( present.has(keyOf(tag)) ) continue;
        present.add(keyOf(tag));
        next.push(tag);
      }
    }
    const changed = (next.length !== current.length) || next.some((tag, i) => tag !== current[i]);
    if ( changed ) changes[file] = normalizeTagList(next);
  }
  return changes;
}
