/**
 * What the session strip shows: the sessions in use (values of the tags "Session:…"), and for one session the stage
 * and card variants and the saved dialogs carrying its tag. Tags belong to files, so a variant is in the strip when one
 * of its files carries the tag; each such variant is an entry of its own.
 *
 * No Foundry globals in here, so everything is testable with `node --test`.
 */
import { compareNatural } from "./filenames.mjs";
import { SESSION_PREFIX, compareNames, prefixValues } from "./sort.mjs";

/** The tabs beside the stages, in their order. */
export const SESSION_TABS = Object.freeze(["dialogs", "cards", "handouts"]);

/**
 * All session values of some tag lists, each once (case-insensitive, the first spelling wins), newest first: natural
 * order, descending, as in the sort "by session".
 * @param {Iterable<string[]>} tagLists
 * @returns {string[]}
 */
export function sessionValues(tagLists) {
  const seen = new Map();
  for ( const tags of tagLists ) {
    for ( const value of prefixValues(tags, SESSION_PREFIX) ) {
      const key = value.toLowerCase();
      if ( !seen.has(key) ) seen.set(key, value);
    }
  }
  return [...seen.values()].sort((a, b) => compareNatural(b, a));
}

/**
 * The session to show: the one the GM chose, while it is still in use (in its current spelling) and no session newer
 * than the newest at the time of the choice has come up since; else the newest. So a new session takes over, and an
 * older one chosen on purpose stays until then.
 * @param {unknown} stored  The session chosen.
 * @param {string[]} values  From `sessionValues`, newest first.
 * @param {unknown} [newestThen]  The newest session when it was chosen; none: the choice holds.
 * @returns {string|null}  Null without any session.
 */
export function pickSession(stored, values, newestThen) {
  const newest = values[0] ?? null;
  if ( typeof stored !== "string" ) return newest;
  const wanted = stored.toLowerCase();
  const found = values.find(v => v.toLowerCase() === wanted);
  if ( !found ) return newest;
  const newer = (typeof newestThen === "string") && newestThen && (compareNatural(newest, newestThen) > 0);
  return newer ? newest : found;
}

/**
 * Whether tags hold the tag of a session (case-insensitive).
 * @param {string[]} tags
 * @param {string} session
 * @returns {boolean}
 */
export function hasSession(tags, session) {
  const wanted = session.toLowerCase();
  return prefixValues(tags, SESSION_PREFIX).some(v => v.toLowerCase() === wanted);
}

/**
 * @typedef {object} SessionEntry  A stage or card variant of the strip.
 * @property {string} key            Location key (stage) or card key.
 * @property {string} name           Location or person name.
 * @property {string|null} variant   Variant label; null for the base variant.
 * @property {string} path           The variant's preferred file, as the browsers show it.
 */

/**
 * The variants of an index whose files carry the tag of a session, by name (natural order), the variants of one
 * location in the index's order. By the name from the file, or with `customNameOf` by the custom name where one is set
 * (see `compareNames` in sort.mjs); the entries keep the name from the file.
 * @param {import("./filenames.mjs").StageLocation[]} locations
 * @param {(path: string) => string[]} tagsOf  Tags of a file.
 * @param {string|null} session
 * @param {{customNameOf?: ((location: import("./filenames.mjs").StageLocation) => string|null|undefined)|null}}
 *   [options]  customNameOf: the custom name to sort by (a stage name, a handout's name for the players).
 * @returns {SessionEntry[]}
 */
export function sessionEntries(locations, tagsOf, session, {customNameOf=null} = {}) {
  if ( !session ) return [];
  const found = [];
  const custom = new Map();
  for ( const location of locations ?? [] ) {
    if ( customNameOf ) custom.set(location.key, customNameOf(location) || undefined);
    for ( const variant of location.variants ) {
      if ( !variant.files.some(file => hasSession(tagsOf(file.path), session)) ) continue;
      found.push({key: location.key, name: location.name, variant: variant.variant, path: variant.preferred.path});
    }
  }
  const order = new Map(found.map((entry, i) => [entry, i]));
  const sortable = entry => ({key: entry.key, name: entry.name, customName: custom.get(entry.key)});
  return found.sort((a, b) => compareNames(sortable(a), sortable(b), Boolean(customNameOf))
    || (order.get(a) - order.get(b)));
}

/**
 * The saved dialogs carrying the tag of a session, by name.
 * @template {{name: string, id: string, tags: string[]}} D
 * @param {D[]} dialogs
 * @param {string|null} session
 * @returns {D[]}
 */
export function sessionDialogs(dialogs, session) {
  if ( !session ) return [];
  return dialogs.filter(d => hasSession(d.tags, session))
    .sort((a, b) => compareNatural(a.name, b.name) || compareNatural(a.id, b.id));
}

/**
 * A file name without its extension, e.g. "Harbor (Night)" for "Harbor (Night).webp". Only the given extension is
 * removed, so a dot inside the name stays.
 * @param {string} file
 * @param {string} ext  Extension without dot, as the index has it ("" for none).
 * @returns {string}
 */
export function fileStem(file, ext) {
  const name = String(file);
  const suffix = ext ? `.${ext}` : "";
  return (suffix && name.toLowerCase().endsWith(suffix.toLowerCase())) ? name.slice(0, -suffix.length) : name;
}

/**
 * The tab shown: the one the GM chose for this session, else "dialogs" if the session has a dialog, else "cards".
 * @param {{chosen?: unknown, dialogCount: number}} options
 * @returns {"dialogs"|"cards"}
 */
export function sessionTab({chosen, dialogCount}) {
  if ( SESSION_TABS.includes(chosen) ) return chosen;
  return dialogCount > 0 ? "dialogs" : "cards";
}
