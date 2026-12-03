/**
 * Pure helpers for the tag file per tile (format `stagecraft-tags`, version 2): one entry per stage, card or handout
 * tile,
 * keyed by its name, so tags can be filled in outside Foundry. Version 1 (path → tags, lib/tags.mjs) stays
 * importable, e.g. for the Eagle import.
 *
 * ```json
 * {"format": "stagecraft-tags", "version": 2,
 *  "stages": {"Harbor": ["Location:Kalaman"], "Swamp 4": [],
 *             "Cavern": {"tags": ["Location:Castle"], "variants": {"Night": ["Plot:Heist"]}}},
 *  "cards": {"Aelin": ["NPC:Aelin"]},
 *  "handouts": {"Letter to the Watch": ["Session:E140"]}}
 * ```
 *
 * - Export: a list holds the tags every file of the tile carries. Only when some files carry more, the long form
 *   lists those per variant (the base variant under ""); different tags on two formats of one variant are combined.
 * - Import: matched by name (case-insensitive) within stages, cards or handouts. Tile tags go to every file of the tile,
 *   variant tags to every file of that variant. A file whose imported list is empty is left alone in every mode, so
 *   an empty entry never removes tags set in the meantime.
 * No Foundry globals, testable with `node --test`.
 */
import { EXPORT_FORMAT, TAG_LIMITS, normalizeTagList } from "./tags.mjs";
import { compareNatural, toKey } from "./filenames.mjs";

export const TILE_EXPORT_VERSION = 2;

/** Sections of the file, in this order. */
export const TILE_KINDS = Object.freeze(["stages", "cards", "handouts"]);

/** Variants listed for one tile at most. */
const MAX_VARIANTS = 100;

const keyOf = tag => tag.toLocaleLowerCase("en");

/**
 * @typedef {object} Tile  A location of a media index, reduced to what the transfer needs.
 * @property {string} key
 * @property {string} name
 * @property {{variant: string|null, files: {path: string}[]}[]} variants
 */

/** @param {Tile} tile */
function filesOf(tile) {
  return tile.variants.flatMap(v => v.files.map(f => f.path));
}

/**
 * Whether any file of a tile carries a tag.
 * @param {Tile} tile
 * @param {Record<string, string[]>} tagMap
 */
export function tileHasTags(tile, tagMap) {
  return filesOf(tile).some(path => (tagMap[path] ?? []).length > 0);
}

/**
 * Tags of one tile for the export: a list, or `{tags, variants}` when some variants carry more.
 * @param {Tile} tile
 * @param {Record<string, string[]>} tagMap
 * @returns {string[]|{tags: string[], variants: Record<string, string[]>}}
 */
export function tileEntry(tile, tagMap) {
  const lists = filesOf(tile).map(path => normalizeTagList(tagMap[path] ?? []));
  const common = (lists[0] ?? []).filter(tag => lists.every(list => list.some(t => keyOf(t) === keyOf(tag))));
  const commonKeys = new Set(common.map(keyOf));
  const variants = Object.create(null);
  for ( const variant of tile.variants ) {
    const extra = normalizeTagList(variant.files.flatMap(f => tagMap[f.path] ?? []))
      .filter(tag => !commonKeys.has(keyOf(tag)));
    if ( extra.length ) variants[variant.variant ?? ""] = extra;
  }
  return Object.keys(variants).length ? {tags: common, variants} : common;
}

/**
 * Build the export: every tile of stages, cards and handouts, or only those without tags.
 * @param {{stages?: Tile[], cards?: Tile[], handouts?: Tile[]}} tiles
 * @param {Record<string, string[]>} tagMap
 * @param {{onlyUntagged?: boolean}} [options]
 * @returns {{format: string, version: number, stages: object, cards: object, handouts: object}}
 */
export function buildTileExport(tiles, tagMap, {onlyUntagged=false} = {}) {
  const data = {format: EXPORT_FORMAT, version: TILE_EXPORT_VERSION};
  for ( const kind of TILE_KINDS ) {
    // Null prototype, so a tile named "__proto__" stays an ordinary key.
    const section = Object.create(null);
    const sorted = [...(tiles[kind] ?? [])].sort((a, b) => compareNatural(a.name, b.name));
    for ( const tile of sorted ) {
      if ( onlyUntagged && tileHasTags(tile, tagMap) ) continue;
      section[tile.name] = tileEntry(tile, tagMap);
    }
    data[kind] = section;
  }
  return data;
}

/**
 * @typedef {object} TileImportEntry
 * @property {"stages"|"cards"|"handouts"} kind
 * @property {string} name
 * @property {string[]} tags                            For every file of the tile.
 * @property {{label: string, tags: string[]}[]} variants  Per variant ("" = base), in addition.
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  if ( value === null || typeof value !== "object" || Array.isArray(value) ) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Check one tag list of an entry: an array of at most `maxTagsPerFile` tags.
 * @returns {{tags: string[], dropped: boolean}|null}  Null if unusable.
 */
function readList(value) {
  if ( !Array.isArray(value) || (value.length > TAG_LIMITS.maxTagsPerFile) ) return null;
  const tags = normalizeTagList(value);
  return {tags, dropped: tags.length < value.length};
}

/**
 * Validate a parsed version-2 file against the fixed schema. Never throws.
 * @param {unknown} data  Result of `JSON.parse`.
 * @returns {{ok: boolean, entries: TileImportEntry[], errors: {key: string|null, error: string}[]}}
 */
export function validateTileImport(data) {
  const fail = error => ({ok: false, entries: [], errors: [{key: null, error}]});
  if ( !isPlainObject(data) ) return fail("NotAnObject");
  if ( data.format !== EXPORT_FORMAT ) return fail("WrongFormat");
  if ( data.version !== TILE_EXPORT_VERSION ) return fail("UnsupportedVersion");
  const present = TILE_KINDS.filter(kind => data[kind] !== undefined);
  if ( !present.length ) return fail("NoSections");
  if ( present.some(kind => !isPlainObject(data[kind])) ) return fail("SectionNotAnObject");
  const total = present.reduce((sum, kind) => sum + Object.keys(data[kind]).length, 0);
  if ( total > TAG_LIMITS.maxImportEntries ) return fail("TooManyEntries");

  const entries = [];
  const errors = [];
  for ( const kind of present ) {
    for ( const [name, value] of Object.entries(data[kind]) ) {
      if ( !name.trim() || (name.length > TAG_LIMITS.maxKeyLength) ) {
        errors.push({key: name.slice(0, 80), error: "InvalidName"});
        continue;
      }
      const long = isPlainObject(value);
      if ( !long && !Array.isArray(value) ) {
        errors.push({key: name, error: "InvalidEntry"});
        continue;
      }
      const base = readList(long ? (value.tags ?? []) : value);
      if ( !base ) {
        errors.push({key: name, error: "TooManyTags"});
        continue;
      }
      let dropped = base.dropped;
      const variants = [];
      if ( long && (value.variants !== undefined) ) {
        const pairs = isPlainObject(value.variants) ? Object.entries(value.variants) : null;
        if ( !pairs || (pairs.length > MAX_VARIANTS) ) {
          errors.push({key: name, error: "InvalidVariants"});
          continue;
        }
        for ( const [label, list] of pairs ) {
          const read = readList(list);
          if ( !read || (label.length > TAG_LIMITS.maxKeyLength) ) {
            errors.push({key: `${name} (${label.slice(0, 80)})`, error: "InvalidVariants"});
            continue;
          }
          dropped ||= read.dropped;
          variants.push({label, tags: read.tags});
        }
      }
      if ( dropped ) errors.push({key: name, error: "InvalidTagsDropped"});
      entries.push({kind, name, tags: base.tags, variants});
    }
  }
  return {ok: true, entries, errors};
}

/**
 * @typedef {object} TileMatch
 * @property {{path: string, tags: string[]}[]} matched  Per file, only non-empty lists (input for planTagImport).
 * @property {Map<string, {kind: string, name: string}>} tileOf  Path → the tile it belongs to.
 * @property {string[]} tiles  Keys `kind:tileKey` of the matched tiles.
 * @property {{key: string, reason: "NotFound"}[]} unmatched
 * @property {{key: string, error: "UnknownVariant"}[]} hints
 */

/**
 * Assign the entries to the tiles of the index by name, and spread their tags to the files.
 * @param {TileImportEntry[]} entries
 * @param {{stages?: Tile[], cards?: Tile[], handouts?: Tile[]}} tiles
 * @returns {TileMatch}
 */
export function matchTileImport(entries, tiles) {
  const byName = Object.fromEntries(TILE_KINDS.map(kind => [kind, new Map((tiles[kind] ?? []).map(t => [t.key, t]))]));
  const matched = [];
  const tileOf = new Map();
  const matchedTiles = new Set();
  const unmatched = [];
  const hints = [];
  for ( const entry of entries ) {
    const tile = byName[entry.kind].get(toKey(entry.name));
    if ( !tile ) {
      unmatched.push({key: entry.name, reason: "NotFound"});
      continue;
    }
    matchedTiles.add(`${entry.kind}:${tile.key}`);
    const extra = new Map();
    for ( const {label, tags} of entry.variants ) {
      const key = toKey(label);
      const variant = tile.variants.find(v => (v.variant === null ? "" : toKey(v.variant)) === key);
      if ( !variant ) {
        hints.push({key: `${entry.name} (${label})`, error: "UnknownVariant"});
        continue;
      }
      extra.set(variant, [...(extra.get(variant) ?? []), ...tags]);
    }
    for ( const variant of tile.variants ) {
      const tags = normalizeTagList([...entry.tags, ...(extra.get(variant) ?? [])]);
      for ( const {path} of variant.files ) {
        tileOf.set(path, {kind: entry.kind, name: tile.name});
        // An empty list changes nothing, in any mode.
        if ( tags.length ) matched.push({path, tags});
      }
    }
  }
  return {matched, tileOf, tiles: [...matchedTiles], unmatched, hints};
}

/**
 * @typedef {object} TileChange
 * @property {"stages"|"cards"|"handouts"} kind
 * @property {string} name
 * @property {number} files     Files of the tile that change.
 * @property {string[]} added    Added to at least one file.
 * @property {string[]} removed  Removed from at least one file.
 * @property {string[]} fresh    Added tags that no file in the world carries yet (case-insensitive).
 */

/**
 * The file changes of an import (from planTagImport), grouped per tile, with the tags new to the world.
 * @param {{path: string, added: string[], removed: string[]}[]} rows
 * @param {Map<string, {kind: string, name: string}>} tileOf
 * @param {Record<string, string[]>} tagMap  Current tags, before the import.
 * @returns {TileChange[]}  Sorted by kind, then name.
 */
export function groupChangesByTile(rows, tileOf, tagMap) {
  const known = new Set(Object.values(tagMap).flat().map(keyOf));
  /** @type {Map<string, TileChange>} */
  const groups = new Map();
  for ( const row of rows ) {
    const tile = tileOf.get(row.path);
    if ( !tile ) continue;
    const id = `${tile.kind}:${toKey(tile.name)}`;
    const group = groups.get(id) ?? {kind: tile.kind, name: tile.name, files: 0, added: [], removed: [], fresh: []};
    group.files++;
    group.added = normalizeTagList([...group.added, ...row.added]);
    group.removed = normalizeTagList([...group.removed, ...row.removed]);
    groups.set(id, group);
  }
  for ( const group of groups.values() ) group.fresh = group.added.filter(tag => !known.has(keyOf(tag)));
  return [...groups.values()].sort((a, b) => (TILE_KINDS.indexOf(a.kind) - TILE_KINDS.indexOf(b.kind))
    || compareNatural(a.name, b.name));
}
