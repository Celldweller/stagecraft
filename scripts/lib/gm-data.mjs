/**
 * GM data stored as files instead of world settings (tags, recently shown, light presets, dialogs, stage names,
 * unknown names of cards, handout names, revisions of recreated preview images, own order of the session strip):
 * one JSON file per kind and world, read and written by GM browsers only, so players never load it.
 *
 * Pure logic, no Foundry globals (testable with `node --test`): the file format, the operations a change is queued
 * as, applying them to the newest file, the queue kept in the browser's local storage, timing of saves and retries,
 * the backup ring, the move from the old world settings, and the state shown by the save indicator.
 */
import { normalizeRecent, pushRecent } from "./sort.mjs";
import { normalizeTagList, sanitizeTagMap } from "./tags.mjs";
import { sanitizeDismissed } from "./tag-review.mjs";
import { sanitizeLightPresets } from "./lights.mjs";
import { sanitizeDialogs } from "./dialogs.mjs";
import { sanitizeStageNames } from "./stage.mjs";
import { sanitizeHandoutNames } from "./handouts.mjs";
import { sanitizeUnknownNames } from "./name-tags.mjs";
import { sanitizeThumbRevisions } from "./thumb-key.mjs";
import { ORDER_ROWS, sanitizeSessionOrders, setOrder } from "./session-order.mjs";
import {
  SESSION_LOG_FOLDER, SESSION_LOG_KIND, applySessionLogOperation, compactSessionLogOperations, copySessionLog,
  emptySessionLog, isEmptySessionLog, isLogName, isSessionLogOperation, logFile, logNameOfFile, sanitizeSessionLog
} from "./session-log.mjs";

/** Value of `format` in every file. */
export const GM_DATA_FORMAT = "stagecraft-gm-data";

/** Format version written; a file with a higher one is not touched. */
export const GM_DATA_VERSION = 1;

/** The kinds, one file each, in the order they are loaded. */
export const GM_DATA_KINDS = Object.freeze(["tags", "recent", "lights", "dialogs", "stage-names", "unknown-names",
  "handout-names", "thumb-revisions", "session-order"]);

/**
 * Kinds kept as many files in a folder of their own, one per name (a recording of the session log). Not loaded at
 * start and without backups (each file is written by one browser and never replaced); otherwise saved like the others.
 */
export const GM_DATA_FILE_KINDS = Object.freeze([SESSION_LOG_KIND]);

/** Larger files are not read (far above any real data: tags of 1,362 files are about 250 KB). */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Save this long after the last change … */
export const FLUSH_DELAY = 1000;

/** … but at the latest this long after the first unsaved one. */
export const FLUSH_MAX_WAIT = 10000;

/** Waits before the next try after failed saves: the first, the second, and every further one. */
export const RETRY_DELAYS = Object.freeze([5000, 30000, 60000]);

/** Backups per kind, overwritten in turn. */
export const BACKUP_SLOTS = 5;

/** Most operations kept in a queue; older ones are merged (see compactOperations). */
const MAX_QUEUE_OPS = 500;

/** Source and default folder of the storage, as for the thumbnail cache. */
export const GM_DATA_SOURCES = Object.freeze(["auto", "data", "forgevtt", "s3"]);
const DEFAULT_ROOT = "stagecraft/worlds";
const DEFAULT_FORGE_ROOT = "modules/stagecraft/worlds";

const isPlainObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);
const nullObject = () => Object.create(null);

/* -------------------------------------------- */
/*  Kinds                                       */
/* -------------------------------------------- */

/**
 * Per kind: the data of an empty file, how to clean data read from anywhere, and whether it holds anything.
 * @type {Record<string, {empty: () => object, sanitize: (data: unknown) => object, isEmpty: (data: object) => boolean}>}
 */
const KINDS = {
  tags: {
    empty: () => ({tags: nullObject(), dismissed: []}),
    sanitize: data => ({tags: sanitizeTagMap(data?.tags), dismissed: sanitizeDismissed(data?.dismissed)}),
    isEmpty: data => !Object.keys(data.tags).length && !data.dismissed.length
  },
  recent: {
    empty: () => ({stages: [], cards: [], handouts: []}),
    sanitize: data => ({stages: normalizeRecent(data?.stages), cards: normalizeRecent(data?.cards),
      handouts: normalizeRecent(data?.handouts)}),
    isEmpty: data => !data.stages.length && !data.cards.length && !data.handouts.length
  },
  lights: {
    empty: () => ({presets: nullObject()}),
    sanitize: data => ({presets: sanitizeLightPresets(data?.presets)}),
    isEmpty: data => !Object.keys(data.presets).length
  },
  dialogs: {
    empty: () => ({dialogs: []}),
    sanitize: data => ({dialogs: sanitizeDialogs(data?.dialogs)}),
    isEmpty: data => !data.dialogs.length
  },
  "stage-names": {
    empty: () => ({names: nullObject()}),
    sanitize: data => ({names: sanitizeStageNames(data?.names)}),
    isEmpty: data => !Object.keys(data.names).length
  },
  "unknown-names": {
    empty: () => ({unknown: nullObject()}),
    sanitize: data => ({unknown: sanitizeUnknownNames(data?.unknown)}),
    isEmpty: data => !Object.keys(data.unknown).length
  },
  "handout-names": {
    empty: () => ({names: nullObject()}),
    sanitize: data => ({names: sanitizeHandoutNames(data?.names)}),
    isEmpty: data => !Object.keys(data.names).length
  },
  "thumb-revisions": {
    empty: () => ({revisions: nullObject()}),
    sanitize: data => ({revisions: sanitizeThumbRevisions(data?.revisions)}),
    isEmpty: data => !Object.keys(data.revisions).length
  },
  "session-order": {
    empty: () => ({orders: nullObject()}),
    sanitize: data => ({orders: sanitizeSessionOrders(data?.orders)}),
    isEmpty: data => !Object.keys(data.orders).length
  },
  [SESSION_LOG_KIND]: {
    empty: emptySessionLog,
    sanitize: sanitizeSessionLog,
    isEmpty: isEmptySessionLog
  }
};

/**
 * @param {string} kind
 * @returns {boolean}
 */
export function isGMDataKind(kind) {
  return GM_DATA_KINDS.includes(kind);
}

/**
 * @param {string} kind
 * @returns {boolean}  Whether a kind is kept as many named files.
 */
export function isGMDataFileKind(kind) {
  return GM_DATA_FILE_KINDS.includes(kind);
}

/**
 * The file of a named kind, relative to the world folder.
 * @param {string} kind
 * @param {string} name
 * @returns {string|null}  Null if the name does not fit the kind.
 */
export function gmDataFilePath(kind, name) {
  if ( (kind === SESSION_LOG_KIND) && isLogName(name) ) return logFile(name);
  return null;
}

/**
 * The folder of a named kind, relative to the world folder.
 * @param {string} kind
 * @returns {string}
 */
export function gmDataFileFolder(kind) {
  if ( kind === SESSION_LOG_KIND ) return SESSION_LOG_FOLDER;
  throw new Error(`Unknown file kind ${kind}`);
}

/**
 * The name of a listed file of a named kind (path or address), or null if it is none.
 * @param {string} kind
 * @param {string} entry
 * @returns {string|null}
 */
export function gmDataFileName(kind, entry) {
  return (kind === SESSION_LOG_KIND) ? logNameOfFile(entry) : null;
}

/**
 * The data of an empty file of a kind.
 * @param {string} kind
 * @returns {object}
 */
export function emptyData(kind) {
  return KINDS[kind].empty();
}

/**
 * Clean data of a kind. Never throws; anything unusable is dropped.
 * @param {string} kind
 * @param {unknown} data
 * @returns {object}
 */
export function sanitizeData(kind, data) {
  return KINDS[kind].sanitize(isPlainObject(data) ? data : {});
}

/**
 * Whether data of a kind holds nothing.
 * @param {string} kind
 * @param {object} data  Cleaned data.
 * @returns {boolean}
 */
export function isEmptyData(kind, data) {
  return KINDS[kind].isEmpty(data);
}

/**
 * A text of cleaned data with sorted keys, so equal data gives equal texts (to compare a written file with its
 * source).
 * @param {unknown} value
 * @returns {string}
 */
export function stableText(value) {
  if ( Array.isArray(value) ) return `[${value.map(stableText).join(",")}]`;
  if ( (value !== null) && (typeof value === "object") ) {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableText(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/* -------------------------------------------- */
/*  Location and files                          */
/* -------------------------------------------- */

/**
 * Where the files of a world lie: "auto" means The Forge's Asset Library on The Forge, otherwise the user data
 * folder; an empty folder setting means the default folder of the source.
 * @param {{source?: unknown, root?: unknown, onForge: boolean, worldId: string}} options
 * @returns {{source: string, root: string, folder: string}}
 */
export function gmDataLocation({source, root, onForge, worldId}) {
  const chosen = GM_DATA_SOURCES.includes(source) ? source : "auto";
  const resolved = (chosen === "auto") ? (onForge ? "forgevtt" : "data") : chosen;
  const configured = (typeof root === "string") ? root.trim().replace(/^\/+|\/+$/g, "") : "";
  const base = configured || ((resolved === "forgevtt") ? DEFAULT_FORGE_ROOT : DEFAULT_ROOT);
  return {source: resolved, root: base, folder: `${base}/${worldId}`};
}

/**
 * @param {string} kind
 * @returns {string}  File name of a kind.
 */
export function fileName(kind) {
  return `${kind}.json`;
}

/**
 * @param {string} kind
 * @param {number} slot  1 … BACKUP_SLOTS.
 * @returns {string}  Path of a backup, relative to the world folder.
 */
export function backupPath(kind, slot) {
  return `backup/${kind}-${slot}.json`;
}

/**
 * The listing entry of a file, or null. Listings name files by their storage path, except on The Forge, where
 * they give each file's full assets.forge-vtt.com address; so entries are compared by their path's end.
 * @param {string[]} files  Listing of the folder.
 * @param {string} folder
 * @param {string} name
 * @returns {string|null}  The entry as listed (an address on The Forge).
 */
export function findListed(files, folder, name) {
  const wanted = `${folder}/${name}`;
  for ( const entry of Array.isArray(files) ? files : [] ) {
    if ( typeof entry !== "string" ) continue;
    let path = entry.split("?")[0];
    try {
      path = decodeURIComponent(path);
    } catch {
      continue;
    }
    if ( (path === wanted) || path.endsWith(`/${wanted}`) ) return entry;
  }
  return null;
}

/* -------------------------------------------- */
/*  File format                                 */
/* -------------------------------------------- */

/**
 * @typedef {object} GMDataFile
 * @property {string} kind
 * @property {number} revision      Rises by one with every save.
 * @property {string|null} savedAt  ISO time of the last save.
 * @property {{slot: number, at: string}|null} backup  The last backup written.
 * @property {object} data          Cleaned data of the kind.
 */

/**
 * The text of a file.
 * @param {string} kind
 * @param {string} world
 * @param {{revision: number, savedAt: string, backup?: {slot: number, at: string}|null, data: object}} file
 * @returns {string}
 */
export function serializeFile(kind, world, {revision, savedAt, backup=null, data}) {
  return JSON.stringify({format: GM_DATA_FORMAT, kind, version: GM_DATA_VERSION, world, revision, savedAt, backup,
    data});
}

/**
 * Read the text of a file. Never throws.
 * @param {string} text
 * @param {{kind: string, world: string}} expected
 * @returns {{ok: true, file: GMDataFile}|{ok: false, reason: "size"|"json"|"format"|"kind"|"world"|"version"}}
 */
export function parseFile(text, {kind, world}) {
  if ( (typeof text !== "string") || (text.length > MAX_FILE_BYTES) ) return {ok: false, reason: "size"};
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return {ok: false, reason: "json"};
  }
  if ( !isPlainObject(raw) || (raw.format !== GM_DATA_FORMAT) ) return {ok: false, reason: "format"};
  if ( raw.kind !== kind ) return {ok: false, reason: "kind"};
  if ( raw.world !== world ) return {ok: false, reason: "world"};
  if ( !Number.isSafeInteger(raw.version) || (raw.version < 1) || (raw.version > GM_DATA_VERSION) ) {
    return {ok: false, reason: "version"};
  }
  const revision = (Number.isSafeInteger(raw.revision) && (raw.revision >= 0)) ? raw.revision : 0;
  const savedAt = (typeof raw.savedAt === "string") ? raw.savedAt : null;
  const backup = (isPlainObject(raw.backup) && Number.isSafeInteger(raw.backup.slot)
    && (raw.backup.slot >= 1) && (raw.backup.slot <= BACKUP_SLOTS) && (typeof raw.backup.at === "string"))
    ? {slot: raw.backup.slot, at: raw.backup.at} : null;
  return {ok: true, file: {kind, revision, savedAt, backup, data: sanitizeData(kind, raw.data)}};
}

/* -------------------------------------------- */
/*  Operations                                  */
/* -------------------------------------------- */

/**
 * A queued change. Per kind:
 * - tags: `{op: "tags", changes: {path: string[]}}` (empty list removes), `{op: "dismiss", tags: string[]}`,
 *   `{op: "clearDismissed"}`
 * - recent: `{op: "recent", list: "stages"|"cards"|"handouts", keys: string[], at: number}`
 * - lights: `{op: "lights", changes: {key: Preset|null}}`
 * - dialogs: `{op: "dialog", id: string, dialog: SavedDialog|null}` (null deletes)
 * - stage-names: `{op: "names", changes: {key: string|null}}`
 * - unknown-names: `{op: "unknown", changes: {key: true|null}}` (null: the name is known)
 * - handout-names: `{op: "names", changes: {key: string|null}}`
 * - thumb-revisions: `{op: "revisions", changes: {path: string|null}}` (null: back to the first thumbnail)
 * - session-order: `{op: "order", session: string, row: string, keys: string[]|null}` (null: back to the order by name)
 * - every kind: `{op: "replace", data}` replaces everything (restoring a backup, taking data to a new folder)
 * @typedef {object} GMDataOperation
 */

/** Operation names allowed per kind. */
const OPERATIONS = {
  tags: ["tags", "dismiss", "clearDismissed", "replace"],
  recent: ["recent", "replace"],
  lights: ["lights", "replace"],
  dialogs: ["dialog", "replace"],
  "stage-names": ["names", "replace"],
  "unknown-names": ["unknown", "replace"],
  "handout-names": ["names", "replace"],
  "thumb-revisions": ["revisions", "replace"],
  "session-order": ["order", "replace"],
  [SESSION_LOG_KIND]: ["logStart", "logEvents", "logStop", "replace"]
};

/**
 * Whether an operation fits a kind (shape only; values are cleaned when applied).
 * @param {string} kind
 * @param {unknown} op
 * @returns {boolean}
 */
export function isOperation(kind, op) {
  if ( !isPlainObject(op) || !OPERATIONS[kind]?.includes(op.op) ) return false;
  switch ( op.op ) {
    case "tags": case "lights": case "names": case "unknown": case "revisions": return isPlainObject(op.changes);
    case "dismiss": return Array.isArray(op.tags);
    case "clearDismissed": return true;
    case "replace": return isPlainObject(op.data);
    case "recent": return ["stages", "cards", "handouts"].includes(op.list) && Array.isArray(op.keys)
      && Number.isFinite(op.at);
    case "dialog": return (typeof op.id === "string") && !!op.id && ((op.dialog === null) || isPlainObject(op.dialog));
    case "logStart": case "logEvents": case "logStop": return isSessionLogOperation(op);
    case "order": return (typeof op.session === "string") && ORDER_ROWS.includes(op.row)
      && ((op.keys === null) || Array.isArray(op.keys));
    default: return false;
  }
}

/**
 * A copy of cleaned data whose maps and lists can be changed. Maps keep a null prototype, so a key such as
 * "__proto__" stays an ordinary key (structuredClone would give them Object's prototype). Values are shared; the
 * operations replace them, never change them.
 * @param {string} kind
 * @param {object} data
 * @returns {object}
 */
function copyData(kind, data) {
  switch ( kind ) {
    case "tags": return {tags: Object.assign(nullObject(), data.tags), dismissed: [...data.dismissed]};
    case "recent": return {stages: [...data.stages], cards: [...data.cards], handouts: [...data.handouts]};
    case "lights": return {presets: Object.assign(nullObject(), data.presets)};
    case "dialogs": return {dialogs: [...data.dialogs]};
    case "stage-names": case "handout-names": return {names: Object.assign(nullObject(), data.names)};
    case "unknown-names": return {unknown: Object.assign(nullObject(), data.unknown)};
    case "thumb-revisions": return {revisions: Object.assign(nullObject(), data.revisions)};
    case "session-order": return {orders: Object.assign(nullObject(), data.orders)};
    case SESSION_LOG_KIND: return copySessionLog(data);
    default: throw new Error(`Unknown kind ${kind}`);
  }
}

/**
 * Apply operations to data, in order. Unknown or misshaped operations are skipped. The data passed in is not
 * changed; the result is cleaned like data read from a file.
 * @param {string} kind
 * @param {object} data  Cleaned data.
 * @param {GMDataOperation[]} ops
 * @returns {object}  New cleaned data.
 */
export function applyOperations(kind, data, ops) {
  let next = copyData(kind, data);
  for ( const op of ops ) {
    if ( !isOperation(kind, op) ) continue;
    switch ( op.op ) {
      case "replace":
        next = copyData(kind, sanitizeData(kind, op.data));
        break;
      case "tags":
        for ( const [path, tags] of Object.entries(op.changes) ) {
          const list = normalizeTagList(Array.isArray(tags) ? tags : []);
          if ( list.length ) next.tags[path] = list;
          else delete next.tags[path];
        }
        break;
      case "dismiss":
        next.dismissed = sanitizeDismissed([...next.dismissed, ...op.tags]);
        break;
      case "clearDismissed":
        next.dismissed = [];
        break;
      case "recent":
        next[op.list] = pushRecent(next[op.list], op.keys.filter(k => typeof k === "string"), op.at);
        break;
      case "lights":
      case "names":
      case "unknown":
      case "revisions": {
        const target = {lights: next.presets, names: next.names, unknown: next.unknown,
          revisions: next.revisions}[op.op];
        for ( const [key, value] of Object.entries(op.changes) ) {
          if ( (value === null) || (value === undefined) ) delete target[key];
          else target[key] = value;
        }
        break;
      }
      case "dialog": {
        const index = next.dialogs.findIndex(d => d.id === op.id);
        if ( op.dialog === null ) {
          if ( index !== -1 ) next.dialogs.splice(index, 1);
        }
        else if ( index === -1 ) next.dialogs.push({...op.dialog, id: op.id});
        else next.dialogs[index] = {...op.dialog, id: op.id};
        break;
      }
      case "logStart":
      case "logEvents":
      case "logStop":
        applySessionLogOperation(next, op);
        break;
      case "order":
        next.orders = setOrder(next.orders, op);
        break;
    }
  }
  return sanitizeData(kind, next);
}

/**
 * Merge a queue of operations into fewer with the same effect: changes of the same key keep only the last value,
 * consecutive "recent" operations of a list stay as they are (their order matters), dismissals are joined.
 * @param {string} kind
 * @param {GMDataOperation[]} ops
 * @returns {GMDataOperation[]}
 */
export function compactOperations(kind, ops) {
  const all = ops.filter(op => isOperation(kind, op));
  // Nothing before the last "replace" matters.
  const start = all.findLastIndex(op => op.op === "replace");
  if ( start > 0 ) return [all[start], ...compactOperations(kind, all.slice(start + 1))];
  if ( start === 0 ) return [all[0], ...compactOperations(kind, all.slice(1))];
  const valid = all;
  if ( kind === "recent" ) return valid.slice(-MAX_QUEUE_OPS);
  if ( kind === SESSION_LOG_KIND ) return compactSessionLogOperations(valid);
  if ( kind === "session-order" ) {
    // Only the last order of each row of each session counts.
    const last = new Map();
    for ( const op of valid ) {
      const id = `${op.session.trim().toLocaleLowerCase("en")}\n${op.row}`;
      last.delete(id);
      last.set(id, op);
    }
    return [...last.values()];
  }
  if ( kind === "dialogs" ) {
    const last = new Map();
    for ( const op of valid ) {
      last.delete(op.id);
      last.set(op.id, op);
    }
    return [...last.values()];
  }
  if ( kind === "tags" ) {
    // A clear drops the dismissals before it; tag changes are independent of them.
    const changes = nullObject();
    let dismissed = [];
    let cleared = false;
    for ( const op of valid ) {
      if ( op.op === "tags" ) Object.assign(changes, op.changes);
      else if ( op.op === "dismiss" ) dismissed.push(...op.tags);
      else {
        cleared = true;
        dismissed = [];
      }
    }
    const result = [];
    if ( Object.keys(changes).length ) result.push({op: "tags", changes: {...changes}});
    if ( cleared ) result.push({op: "clearDismissed"});
    if ( dismissed.length ) result.push({op: "dismiss", tags: dismissed});
    return result;
  }
  const name = {lights: "lights", "unknown-names": "unknown", "thumb-revisions": "revisions"}[kind] ?? "names";
  const changes = nullObject();
  for ( const op of valid ) Object.assign(changes, op.changes);
  return Object.keys(changes).length ? [{op: name, changes: {...changes}}] : [];
}

/* -------------------------------------------- */
/*  Queue in local storage                      */
/* -------------------------------------------- */

/**
 * @typedef {object} StoredQueue
 * @property {number} base   Revision of the file the operations were made on.
 * @property {number} since  When the oldest queued operation was made (ms since the epoch).
 * @property {GMDataOperation[]} ops
 */

/**
 * Key of a queue in local storage.
 * @param {string} world
 * @param {string} kind
 * @returns {string}
 */
export function queueKey(world, kind) {
  return `stagecraft.gmDataQueue.${world}.${kind}`;
}

/**
 * The text kept in local storage for a queue, or null if it is empty (the key is then removed).
 * @param {string} kind
 * @param {StoredQueue} queue
 * @returns {string|null}
 */
export function serializeQueue(kind, {base, since, ops}) {
  const compact = compactOperations(kind, ops);
  if ( !compact.length ) return null;
  return JSON.stringify({kind, base, since, ops: compact});
}

/**
 * Read a queue from local storage. Never throws.
 * @param {string} kind
 * @param {unknown} text
 * @returns {StoredQueue|null}  Null if there is none or it is unusable.
 */
export function parseQueue(kind, text) {
  if ( typeof text !== "string" ) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if ( !isPlainObject(raw) || (raw.kind !== kind) || !Array.isArray(raw.ops) ) return null;
  const ops = compactOperations(kind, raw.ops);
  if ( !ops.length ) return null;
  const base = (Number.isSafeInteger(raw.base) && (raw.base >= 0)) ? raw.base : 0;
  const since = Number.isFinite(raw.since) ? raw.since : 0;
  return {base, since, ops};
}

/**
 * What to do with a queue found at start: save it silently if the file did not change since, else ask.
 * @param {StoredQueue} queue
 * @param {number} revision  Revision of the file now.
 * @returns {"save"|"ask"}
 */
export function queueOnStart(queue, revision) {
  return (queue.base === revision) ? "save" : "ask";
}

/* -------------------------------------------- */
/*  Timing                                      */
/* -------------------------------------------- */

/**
 * How long to wait before saving.
 * @param {{firstAt: number, lastAt: number, now: number}} times  First and last unsaved change, and now.
 * @returns {number}  Milliseconds, at least 0.
 */
export function flushDelay({firstAt, lastAt, now}) {
  return Math.max(0, Math.min(lastAt + FLUSH_DELAY, firstAt + FLUSH_MAX_WAIT) - now);
}

/**
 * How long to wait after a failed save.
 * @param {number} failures  Failed saves in a row, at least 1.
 * @returns {number}  Milliseconds.
 */
export function retryDelay(failures) {
  return RETRY_DELAYS[Math.min(Math.max(1, failures), RETRY_DELAYS.length) - 1];
}

/**
 * The backup slot after another.
 * @param {number|null|undefined} last  The slot written last, or nothing.
 * @returns {number}  1 … BACKUP_SLOTS.
 */
export function nextBackupSlot(last) {
  return (Number.isSafeInteger(last) && (last >= 1) && (last < BACKUP_SLOTS)) ? last + 1 : 1;
}

/* -------------------------------------------- */
/*  Move from world settings                    */
/* -------------------------------------------- */

/**
 * The data of a kind as held in the old world settings.
 * @param {string} kind
 * @param {Record<string, unknown>} settings  Values by setting name.
 * @returns {object}  Cleaned data.
 */
export function dataFromSettings(kind, settings) {
  switch ( kind ) {
    case "tags": return sanitizeData(kind, {tags: settings.tags, dismissed: settings.dismissedSuggestions});
    case "recent": return sanitizeData(kind, {stages: settings.recentStages, cards: settings.recentCards});
    case "lights": return sanitizeData(kind, {presets: settings.lightPresets});
    case "dialogs": return sanitizeData(kind, {dialogs: settings.dialogs});
    case "stage-names": return sanitizeData(kind, {names: settings.stageNames});
    // New with the files: never kept in world settings.
    case "unknown-names": case "handout-names": case "thumb-revisions": case "session-order": return emptyData(kind);
    default: throw new Error(`Unknown kind ${kind}`);
  }
}

/** The world settings a kind replaces, emptied after the move. */
export const SETTINGS_OF_KIND = Object.freeze({
  tags: ["tags", "dismissedSuggestions"],
  recent: ["recentStages", "recentCards"],
  lights: ["lightPresets"],
  dialogs: ["dialogs"],
  "stage-names": ["stageNames"],
  "unknown-names": [],
  "handout-names": [],
  "thumb-revisions": [],
  "session-order": []
});

/**
 * Whether a kind moves from the world settings now: its file does not exist yet and the settings hold data.
 * @param {string} kind
 * @param {{listed: boolean, fromSettings: object}} state
 * @returns {boolean}
 */
export function needsMove(kind, {listed, fromSettings}) {
  return !listed && !isEmptyData(kind, fromSettings);
}

/* -------------------------------------------- */
/*  Save indicator                              */
/* -------------------------------------------- */

/**
 * @typedef {object} KindState
 * @property {"loading"|"ready"|"locked"} phase
 * @property {number} pending     Queued operations.
 * @property {boolean} saving     A save is running.
 * @property {number} failures    Failed saves in a row.
 */

/**
 * State of the save indicator over all kinds: "loading" until every kind is loaded, "error" if one is locked or its
 * saves fail, "pending" while changes wait or a save runs, else "saved".
 * @param {Record<string, KindState>} states
 * @returns {"loading"|"error"|"pending"|"saved"}
 */
export function indicatorState(states) {
  const list = Object.values(states);
  if ( list.some(s => s.phase === "locked") || list.some(s => s.failures > 0) ) return "error";
  if ( list.some(s => s.phase === "loading") ) return "loading";
  if ( list.some(s => (s.pending > 0) || s.saving) ) return "pending";
  return "saved";
}

/* -------------------------------------------- */
/*  Socket                                      */
/* -------------------------------------------- */

/** Type of the socket message a GM sends after saving a kind. */
export const GM_DATA_MESSAGE = "gmData";

const SESSION_PATTERN = /^[A-Za-z0-9]{1,64}$/;

/**
 * Check a socket message "a kind was saved": `{type: "gmData", kind, revision, session}`.
 * @param {unknown} data
 * @returns {{type: "gmData", kind: string, revision: number, session: string}|null}
 */
export function validateGMDataMessage(data) {
  if ( !isPlainObject(data) || (data.type !== GM_DATA_MESSAGE) || !isGMDataKind(data.kind) ) return null;
  if ( !Number.isSafeInteger(data.revision) || (data.revision < 1) ) return null;
  if ( (typeof data.session !== "string") || !SESSION_PATTERN.test(data.session) ) return null;
  return {type: GM_DATA_MESSAGE, kind: data.kind, revision: data.revision, session: data.session};
}
