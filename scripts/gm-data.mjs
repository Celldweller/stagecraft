/**
 * GM data as files: tags (with dismissed suggestions), recently shown, light presets, dialogs and stage names, one
 * JSON file per kind in a folder per world (lib/gm-data.mjs). Only GM browsers read and write them; players never
 * load them, unlike world settings, which reach every client at login and with every change.
 *
 * - Loading: on `ready`, GM only. The folder is created if missing, listed once, and every listed file read. A kind
 *   whose file cannot be read is locked: shown as loaded so far, never changed, never treated as empty.
 * - A change applies at once in memory and joins the kind's queue (also kept in local storage, so a closed tab or a
 *   failed save loses nothing). Saving is bundled (FLUSH_DELAY after the last change, at most FLUSH_MAX_WAIT after
 *   the first): read the file again, apply the queued operations to it, upload it with the next revision. Other GMs
 *   get a socket message and read the file again.
 * - The first save of a kind in a session first copies the file as it was into a ring of backups.
 * - A kind without a file but with data in its former world settings moves: the file is written, read back and
 *   compared, and only then are the settings emptied.
 * - Named files (a recording of the session log, lib/session-log.mjs) live in a folder of their own below the world
 *   folder, one per name. They are opened when needed, not at start, saved through the same queue, without backups
 *   and without a notice to the other GMs (only the recording browser writes them). A queue of such a file left in
 *   local storage is saved at the next start.
 */
import { MODULE_ID } from "./constants.mjs";
import { SOCKET_EVENT } from "./lib/stage.mjs";
import { getSetting, setSetting } from "./settings.mjs";
import {
  BACKUP_SLOTS, GM_DATA_KINDS, GM_DATA_MESSAGE, SETTINGS_OF_KIND, applyOperations, backupPath, compactOperations,
  dataFromSettings, emptyData, fileName, findListed, flushDelay, gmDataFileFolder, gmDataFileName, gmDataFilePath,
  gmDataLocation, indicatorState, isEmptyData, isGMDataFileKind, isOperation, needsMove, nextBackupSlot,
  parseFile, parseQueue, queueKey, queueOnStart, retryDelay, serializeFile, serializeQueue, stableText,
  validateGMDataMessage
} from "./lib/gm-data.mjs";

/** Hook fired after the data of a kind changed (this GM or another): `(kind)`. */
export const GM_DATA_HOOK = `${MODULE_ID}.gmDataUpdated`;

/** Hook fired when the save state changed (for the indicator): `(state)`, see `getGMDataState`. */
export const GM_DATA_STATE_HOOK = `${MODULE_ID}.gmDataState`;

/** In-memory queues longer than this are merged (lib compactOperations). */
const COMPACT_AT = 200;

/** Longest wait of `flushGMData` per kind (a slow upload on The Forge takes some seconds). */
const FLUSH_WAIT_LIMIT = 30000;

/** Identifies this browser tab in socket messages, so a tab ignores its own notices. */
const SESSION = foundry.utils.randomID(16);

const picker = () => foundry.applications.apps.FilePicker.implementation;
const absolute = path => /^https?:\/\//i.test(path) ? path : foundry.utils.getRoute(path);

/**
 * @typedef {object} KindStore
 * @property {string} kind
 * @property {string|null} name     Name of a named file (session log); null for the file of a kind.
 * @property {string} key           Key in `stores` and of the queue in local storage: the kind, or "kind/name".
 * @property {string} file          Path of the file below the world folder.
 * @property {"loading"|"ready"|"locked"} phase
 * @property {string|null} lockReason
 * @property {{data: object, revision: number, backup: {slot: number, at: string}|null}} remote  The file as last read
 *   or written.
 * @property {object} data          The file plus the queued operations: what the module shows.
 * @property {object[]} queue       Operations not saved yet.
 * @property {number} firstAt       Time of the first unsaved change.
 * @property {number} lastAt        Time of the last change.
 * @property {string|null} url      Address to read the file from (listing entry or upload answer).
 * @property {boolean} backedUp     Whether this session already wrote a backup of the kind.
 * @property {boolean} saving
 * @property {number} inFlight      Operations at the start of the queue that the running save uploads (0 while none
 *   runs); they stay as they are, so the save can take exactly them off the queue afterwards.
 * @property {number} failures      Failed saves in a row.
 * @property {number|null} timer    Pending save.
 * @property {Promise<void>} ready  Resolves once the kind is loaded or locked.
 * @property {() => void} resolveReady
 */

/** @type {Map<string, KindStore>} */
const stores = new Map();

/** @type {{source: string, root: string, folder: string}|null} */
let location = null;

/** Resolves once the kinds are loaded at start (named files wait for it: the place is known only then). */
let started = null;

/**
 * While the storage location changes: no save starts (changes only queue up), so none can begin at the old place
 * after the new one is set. Saves that already run finish at their own place first (see `switchLocation`).
 */
let moving = false;

/** Changes of the storage location, one after the other. */
let switching = Promise.resolve();

/** Empty data per kind, for players and before loading; frozen copies are not needed, callers do not modify. */
const EMPTY = Object.fromEntries(GM_DATA_KINDS.map(kind => [kind, emptyData(kind)]));

/* -------------------------------------------- */
/*  Reading                                     */
/* -------------------------------------------- */

/**
 * The data of a kind: the stored file plus this GM's unsaved changes. Empty for players and while loading.
 * Do not modify.
 * @param {string} kind
 * @returns {object}
 */
export function getGMData(kind) {
  return stores.get(kind)?.data ?? EMPTY[kind];
}

/**
 * Resolves once a kind is loaded (or locked). At once for players.
 * @param {string} kind
 * @returns {Promise<void>}
 */
export function whenGMDataReady(kind) {
  return stores.get(kind)?.ready ?? Promise.resolve();
}

/**
 * The save state for the indicator: overall and per kind.
 * @returns {{state: "loading"|"error"|"pending"|"saved", kinds: Record<string, {phase: string, lockReason: string|null,
 *   pending: number, saving: boolean, failures: number}>, location: object|null}}
 */
export function getGMDataState() {
  const kinds = {};
  const rank = {ready: 0, loading: 1, locked: 2};
  for ( const store of stores.values() ) {
    const state = {phase: store.phase, lockReason: store.lockReason, pending: store.queue.length,
      saving: store.saving, failures: store.failures};
    // Named files of a kind count together.
    const before = kinds[store.kind];
    kinds[store.kind] = !before ? state : {
      phase: (rank[state.phase] > rank[before.phase]) ? state.phase : before.phase,
      lockReason: before.lockReason ?? state.lockReason, pending: before.pending + state.pending,
      saving: before.saving || state.saving, failures: Math.max(before.failures, state.failures)
    };
  }
  return {state: indicatorState(kinds), kinds, location: location ? {...location} : null};
}

function emitState() {
  Hooks.callAll(GM_DATA_STATE_HOOK, getGMDataState());
}

/* -------------------------------------------- */
/*  Changing                                    */
/* -------------------------------------------- */

/**
 * Change the data of a kind. Applies at once in memory (the returned promise resolves then, not after the upload)
 * and is saved in the background. GM only; refused while the kind is locked.
 * @param {string} kind
 * @param {object[]} ops  Operations (lib/gm-data.mjs).
 * @returns {Promise<void>}
 */
export async function changeGMData(kind, ops) {
  if ( !game.user.isGM ) throw new Error(game.i18n.localize("STAGECRAFT.Errors.GMOnly"));
  const store = stores.get(kind);
  if ( !store || store.name ) throw new Error(`${MODULE_ID} | Unknown GM data kind ${kind}`);
  await changeStore(store, ops);
}

/**
 * Change a named file (opened if needed), like `changeGMData`. GM only.
 * @param {string} kind
 * @param {string} name
 * @param {object[]} ops
 * @returns {Promise<void>}
 */
export async function changeGMDataFile(kind, name, ops) {
  await changeStore(await openStore(kind, name), ops);
}

/**
 * Apply operations to a store in memory and queue them.
 * @param {KindStore} store
 * @param {object[]} ops
 */
async function changeStore(store, ops) {
  const {kind} = store;
  await store.ready;
  // The storage location changed meanwhile: the change belongs to the store of the new place.
  const current = stores.get(store.key);
  if ( current && (current !== store) ) return changeStore(current, ops);
  if ( store.phase === "locked" ) throw new Error(lockedMessage(store));
  const valid = ops.filter(op => isOperation(kind, op));
  if ( !valid.length ) return;
  const now = Date.now();
  if ( !store.queue.length ) store.firstAt = now;
  store.lastAt = now;
  store.queue.push(...valid);
  if ( store.queue.length > COMPACT_AT ) {
    const kept = store.saving ? store.inFlight : 0;
    store.queue = [...store.queue.slice(0, kept), ...compactOperations(kind, store.queue.slice(kept))];
  }
  store.data = applyOperations(kind, store.data, valid);
  persistQueue(store);
  schedule(store);
  Hooks.callAll(GM_DATA_HOOK, kind, store.name);
  emitState();
}

/**
 * Save every queued change now and wait for it. For tests and macros.
 * @returns {Promise<boolean>}  Whether everything is saved.
 */
export async function flushGMData() {
  await switching;
  for ( const store of stores.values() ) {
    const deadline = Date.now() + FLUSH_WAIT_LIMIT;
    while ( (store.queue.length || store.saving) && (store.phase === "ready") && (Date.now() < deadline) ) {
      // A save is running (from the timer or another call), or the location changes: wait; calling flush now would
      // return at once.
      if ( store.saving || moving ) {
        await new Promise(resolve => setTimeout(resolve, 50));
        continue;
      }
      clearTimeout(store.timer);
      store.timer = null;
      const before = store.failures;
      await flush(store);
      if ( store.failures > before ) break;
    }
  }
  return getGMDataState().state === "saved";
}

/**
 * Try again now: reload locked kinds, save kinds whose saves failed.
 * @returns {Promise<void>}
 */
export async function retryGMData() {
  if ( !game.user.isGM ) return;
  for ( const store of stores.values() ) {
    if ( (store.phase === "locked") && store.name ) await loadFileStore(store);
    else if ( store.phase === "locked" ) await loadKind(store, await listFolder());
    else if ( store.failures ) {
      clearTimeout(store.timer);
      store.timer = null;
      await flush(store);
    }
  }
}

/* -------------------------------------------- */
/*  Queue                                       */
/* -------------------------------------------- */

function persistQueue(store) {
  const key = queueKey(game.world.id, store.key);
  try {
    const text = serializeQueue(store.kind, {base: store.remote.revision, since: store.firstAt, ops: store.queue});
    if ( text ) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch ( err ) {
    // Full or blocked: saving still works, only without the copy for a closed tab.
    console.warn(`${MODULE_ID} | The queue of unsaved GM data could not be kept in this browser.`, err);
  }
}

function storedQueue(store) {
  try {
    return parseQueue(store.kind, localStorage.getItem(queueKey(game.world.id, store.key)));
  } catch {
    return null;
  }
}

/** Plan the next save of a kind, unless one runs or a retry is due. */
function schedule(store) {
  if ( moving || store.saving || !store.queue.length || (store.phase !== "ready") ) return;
  if ( store.failures && store.timer ) return;
  clearTimeout(store.timer);
  store.timer = setTimeout(() => {
    store.timer = null;
    flush(store);
  }, flushDelay({firstAt: store.firstAt, lastAt: store.lastAt, now: Date.now()}));
}

/* -------------------------------------------- */
/*  Files                                       */
/* -------------------------------------------- */

/** Create each missing folder segment; on The Forge browsing a missing folder does not fail, uploads create it. */
async function ensureFolder(source, folder) {
  let path = "";
  for ( const part of folder.split("/") ) {
    path = path ? `${path}/${part}` : part;
    try {
      await picker().browse(source, path);
    } catch {
      try {
        await picker().createDirectory(source, path, {});
      } catch {
        // Created by someone else meanwhile, or not allowed: the listing below tells.
      }
    }
  }
}

/**
 * List the world folder (creating it if needed).
 * @returns {Promise<{files: string[]}|{error: string}>}
 */
async function listFolder() {
  try {
    await ensureFolder(location.source, location.folder);
    const listing = await picker().browse(location.source, location.folder);
    return {files: Array.isArray(listing?.files) ? listing.files : []};
  } catch ( err ) {
    return {error: String(err?.message ?? err)};
  }
}

/**
 * Read a kind's file.
 * @param {KindStore} store
 * @param {{source: string, folder: string}} [at]  The storage location; the current one by default.
 * @returns {Promise<{missing: true}|{file: import("./lib/gm-data.mjs").GMDataFile}>}  Throws if it cannot be read.
 */
async function readFile(store, at=location) {
  const url = store.url ?? foundry.utils.getRoute(`${at.folder}/${store.file}`);
  const response = await fetch(url, {cache: "no-store"});
  if ( response.status === 404 ) return {missing: true};
  if ( !response.ok ) throw new Error(`HTTP ${response.status}`);
  const result = parseFile(await response.text(), {kind: store.kind, world: game.world.id});
  if ( !result.ok ) throw new Error(game.i18n.localize(`STAGECRAFT.GMData.Reason.${result.reason}`));
  return {file: result.file};
}

/**
 * Upload a text as a file.
 * @param {{source: string}} at  The storage location the save started at.
 * @param {string} folder
 * @param {string} name
 * @param {string} text
 * @returns {Promise<string>}  The address of the uploaded file.
 */
async function upload(at, folder, name, text) {
  const result = await picker().upload(at.source, folder, new File([text], name, {type: "application/json"}),
    {}, {notify: false});
  if ( !result?.path ) throw new Error(String(result?.error ?? result?.message ?? "upload failed"));
  return result.path;
}

/* -------------------------------------------- */
/*  Loading                                     */
/* -------------------------------------------- */

function lockedMessage(store) {
  return game.i18n.format("STAGECRAFT.GMData.ReadOnly", {kind: game.i18n.localize(`STAGECRAFT.GMData.Kind.${store.kind}`),
    reason: store.lockReason ?? ""});
}

function lock(store, reason) {
  store.phase = "locked";
  store.lockReason = reason;
  console.error(`${MODULE_ID} | GM data "${store.kind}" is locked: ${reason}`);
  ui.notifications?.error(lockedMessage(store));
}

/**
 * Load one kind from a listing: read its file, or move it from the world settings, or start empty; then take over
 * a queue left in local storage.
 * @param {KindStore} store
 * @param {{files: string[]}|{error: string}} listing
 */
async function loadKind(store, listing) {
  const {kind} = store;
  store.phase = "loading";
  store.lockReason = null;
  emitState();
  // Data still in the old world settings while their move fails: shown read only, never lost from view.
  let unmoved = null;
  try {
    if ( listing.error ) throw new Error(listing.error);
    const entry = findListed(listing.files, location.folder, fileName(kind));
    if ( entry ) {
      store.url = absolute(entry);
      const read = await readFile(store);
      if ( read.missing ) throw new Error(game.i18n.localize("STAGECRAFT.GMData.Reason.missing"));
      store.remote = {data: read.file.data, revision: read.file.revision, backup: read.file.backup};
    }
    else {
      store.url = null;
      store.remote = {data: emptyData(kind), revision: 0, backup: null};
      const fromSettings = dataFromSettings(kind, Object.fromEntries(SETTINGS_OF_KIND[kind]
        .map(name => [name, getSetting(name)])));
      if ( needsMove(kind, {listed: false, fromSettings}) ) {
        unmoved = fromSettings;
        await moveFromSettings(store, fromSettings);
        unmoved = null;
      }
    }
    store.data = applyOperations(kind, store.remote.data, store.queue);
    store.phase = "ready";
  } catch ( err ) {
    if ( unmoved ) store.data = unmoved;
    lock(store, String(err?.message ?? err));
  }
  store.resolveReady();
  if ( store.phase === "ready" ) await takeOverStoredQueue(store);
  Hooks.callAll(GM_DATA_HOOK, kind);
  emitState();
  schedule(store);
}

/**
 * Write a kind's file from its former world settings, read it back, and empty the settings only if it matches.
 * Throws if anything fails; the settings then stay as they are.
 */
async function moveFromSettings(store, fromSettings) {
  const {kind} = store;
  const savedAt = new Date().toISOString();
  const path = await upload(location, location.folder, fileName(kind),
    serializeFile(kind, game.world.id, {revision: 1, savedAt, data: fromSettings}));
  store.url = absolute(path);
  const read = await readFile(store);
  if ( read.missing || (stableText(read.file.data) !== stableText(fromSettings)) ) {
    throw new Error(game.i18n.localize("STAGECRAFT.GMData.Reason.moveMismatch"));
  }
  store.remote = {data: read.file.data, revision: read.file.revision, backup: null};
  for ( const name of SETTINGS_OF_KIND[kind] ) {
    const setting = game.settings.settings.get(`${MODULE_ID}.${name}`);
    await setSetting(name, foundry.utils.deepClone(setting?.default));
  }
  console.info(`${MODULE_ID} | GM data "${kind}" moved from the world settings to ${location.folder}.`);
}

/** Take over a queue that a former session of this browser left unsaved: silently, or after asking. */
async function takeOverStoredQueue(store) {
  const queue = storedQueue(store);
  if ( !queue || store.queue.length ) return;
  // A named file is written by one browser only: its queue is always saved.
  let take = Boolean(store.name) || (queueOnStart(queue, store.remote.revision) === "save");
  if ( !take ) {
    take = await foundry.applications.api.DialogV2.confirm({
      window: {title: game.i18n.localize("STAGECRAFT.GMData.Pending.Title")},
      content: `<p>${game.i18n.format("STAGECRAFT.GMData.Pending.Content", {
        kind: game.i18n.localize(`STAGECRAFT.GMData.Kind.${store.kind}`), count: queue.ops.length,
        date: new Date(queue.since).toLocaleString(game.i18n.lang)})}</p>`,
      yes: {label: game.i18n.localize("STAGECRAFT.GMData.Pending.Save")},
      no: {label: game.i18n.localize("STAGECRAFT.GMData.Pending.Discard")},
      rejectClose: false
    });
  }
  if ( !take ) {
    persistQueue(store);
    return;
  }
  store.firstAt = queue.since || Date.now();
  store.lastAt = Date.now();
  store.queue.push(...queue.ops);
  store.data = applyOperations(store.kind, store.remote.data, store.queue);
}

/** Load every kind (GM only). */
async function loadAll() {
  location = gmDataLocation({source: getSetting("gmDataSource"), root: getSetting("gmDataRoot"),
    onForge: Boolean(globalThis.ForgeVTT?.usingTheForge), worldId: game.world.id});
  const listing = await listFolder();
  await Promise.all([...stores.values()].map(store => store.name ? loadFileStore(store) : loadKind(store, listing)));
}

/**
 * Load a named file: read it if it is listed in its folder (created if missing), else start empty; then take over a
 * queue left in local storage.
 * @param {KindStore} store
 */
async function loadFileStore(store) {
  const {kind} = store;
  store.phase = "loading";
  store.lockReason = null;
  emitState();
  try {
    const folder = `${location.folder}/${gmDataFileFolder(kind)}`;
    await ensureFolder(location.source, folder);
    const listing = await picker().browse(location.source, folder);
    const entry = findListed(listing?.files, location.folder, store.file);
    if ( entry ) {
      store.url = absolute(entry);
      const read = await readFile(store);
      if ( read.missing ) throw new Error(game.i18n.localize("STAGECRAFT.GMData.Reason.missing"));
      store.remote = {data: read.file.data, revision: read.file.revision, backup: null};
    }
    else {
      store.url = null;
      store.remote = {data: emptyData(kind), revision: 0, backup: null};
    }
    store.data = applyOperations(kind, store.remote.data, store.queue);
    store.phase = "ready";
  } catch ( err ) {
    lock(store, String(err?.message ?? err));
  }
  store.resolveReady();
  if ( store.phase === "ready" ) await takeOverStoredQueue(store);
  Hooks.callAll(GM_DATA_HOOK, kind, store.name);
  emitState();
  schedule(store);
}

/**
 * The store of a named file, opened and loaded if needed.
 * @param {string} kind
 * @param {string} name
 * @returns {Promise<KindStore>}  Loaded or locked.
 */
async function openStore(kind, name) {
  if ( !game.user.isGM ) throw new Error(game.i18n.localize("STAGECRAFT.Errors.GMOnly"));
  if ( !isGMDataFileKind(kind) || !gmDataFilePath(kind, name) ) throw new Error(`${MODULE_ID} | No file ${kind} ${name}`);
  await started;
  const key = `${kind}/${name}`;
  let store = stores.get(key);
  if ( !store ) {
    store = createStore(kind, name);
    stores.set(key, store);
    loadFileStore(store).catch(err => console.error(`${MODULE_ID} | GM data file ${key} could not be loaded.`, err));
  }
  await store.ready;
  return store;
}

/**
 * Open a named file (GM only): load it, so it can be read and changed.
 * @param {string} kind
 * @param {string} name
 * @returns {Promise<boolean>}  Whether it can be changed (false: locked, unreadable).
 */
export async function openGMDataFile(kind, name) {
  return (await openStore(kind, name)).phase === "ready";
}

/**
 * The data of an opened named file: the stored file plus this GM's unsaved changes; null if it is not open.
 * Do not modify.
 * @param {string} kind
 * @param {string} name
 * @returns {object|null}
 */
export function getGMDataFile(kind, name) {
  return stores.get(`${kind}/${name}`)?.data ?? null;
}

/**
 * The named files of a kind at the current place, newest name first. GM only.
 * @param {string} kind
 * @returns {Promise<{name: string, url: string}[]>}
 */
export async function listGMDataFiles(kind) {
  if ( !game.user.isGM ) return [];
  await started;
  if ( !location ) return [];
  const folder = `${location.folder}/${gmDataFileFolder(kind)}`;
  await ensureFolder(location.source, folder);
  const listing = await picker().browse(location.source, folder);
  const found = new Map();
  for ( const entry of listing?.files ?? [] ) {
    const name = gmDataFileName(kind, entry);
    if ( name ) found.set(name, absolute(entry));
  }
  // Opened files not saved yet are listed too.
  for ( const store of stores.values() ) {
    if ( (store.kind === kind) && store.name && !found.has(store.name) ) found.set(store.name, null);
  }
  return [...found].map(([name, url]) => ({name, url})).sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * Read a named file: an opened one with this GM's unsaved changes, else as stored. GM only.
 * @param {string} kind
 * @param {{name: string, url: string|null}} file  From `listGMDataFiles`.
 * @returns {Promise<object|null>}  Its data; null if it cannot be read.
 */
export async function readGMDataFile(kind, {name, url}) {
  const open = getGMDataFile(kind, name);
  if ( open ) return open;
  if ( !url ) return null;
  try {
    const response = await fetch(url, {cache: "no-store"});
    if ( !response.ok ) return null;
    const result = parseFile(await response.text(), {kind, world: game.world.id});
    return result.ok ? result.file.data : null;
  } catch {
    return null;
  }
}

/** Open the named files whose queue a former session of this browser left unsaved, so it is saved now. */
function openLeftoverFiles() {
  const prefix = queueKey(game.world.id, "");
  for ( let i = 0; i < localStorage.length; i++ ) {
    const key = localStorage.key(i);
    if ( !key?.startsWith(prefix) ) continue;
    const [kind, name, ...rest] = key.slice(prefix.length).split("/");
    if ( rest.length || !name || !isGMDataFileKind(kind) || !gmDataFilePath(kind, name) ) continue;
    openStore(kind, name).catch(err => console.warn(`${MODULE_ID} | Unsaved ${kind} ${name} could not be saved.`, err));
  }
}

/* -------------------------------------------- */
/*  Saving                                      */
/* -------------------------------------------- */

/**
 * Save a kind's queue: read the file again, apply the queued operations to it, write a backup on the session's
 * first save, upload, tell the other GMs.
 * @param {KindStore} store
 */
async function flush(store) {
  if ( moving || store.saving || !store.queue.length || (store.phase !== "ready") ) return;
  // A store of a previous storage location (a retry planned before the change) saves nothing.
  if ( stores.get(store.key) !== store ) return;
  const {kind} = store;
  // The whole save goes to the place it started at, even if the location changes meanwhile.
  const at = location;
  const ops = store.queue.slice();
  store.saving = true;
  store.inFlight = ops.length;
  emitState();
  try {
    const read = await readFile(store, at);
    // Another GM (or another tab) saved meanwhile: only then does the data shown change beyond this GM's own.
    const foreign = !read.missing && (read.file.revision !== store.remote.revision);
    // A file deleted meanwhile is written again from the last known state.
    if ( !read.missing ) store.remote = {data: read.file.data, revision: read.file.revision, backup: read.file.backup};
    const next = applyOperations(kind, store.remote.data, ops);
    let backup = store.remote.backup;
    if ( !store.name && !store.backedUp && (store.remote.revision > 0) && !read.missing ) {
      backup = await writeBackup(store, at);
      store.backedUp = true;
    }
    const revision = store.remote.revision + 1;
    const parts = `${at.folder}/${store.file}`.split("/");
    const name = parts.pop();
    const folder = parts.join("/");
    if ( store.name && !store.folderReady ) {
      await ensureFolder(at.source, folder);
      store.folderReady = true;
    }
    const path = await upload(at, folder, name, serializeFile(kind, game.world.id,
      {revision, savedAt: new Date().toISOString(), backup, data: next}));
    store.url = absolute(path);
    store.remote = {data: next, revision, backup};
    store.queue.splice(0, ops.length);
    store.failures = 0;
    persistQueue(store);
    if ( !store.name ) notifyGMs(kind, revision);
    // Without a foreign change the data shown is already this file plus the rest of the queue: no new data, no
    // re-render (a browser would redraw its grid, the tag editor would replace its input mid-typing).
    if ( foreign ) {
      store.data = applyOperations(kind, next, store.queue);
      Hooks.callAll(GM_DATA_HOOK, kind, store.name);
    }
  } catch ( err ) {
    store.failures++;
    console.warn(`${MODULE_ID} | GM data "${kind}" could not be saved (try ${store.failures}).`, err);
    clearTimeout(store.timer);
    // Not while the location changes: the store is about to be replaced, its queue goes on at the new place.
    if ( !moving ) store.timer = setTimeout(() => {
      store.timer = null;
      flush(store);
    }, retryDelay(store.failures));
  } finally {
    store.saving = false;
    store.inFlight = 0;
    emitState();
  }
  if ( !store.failures ) schedule(store);
}

/**
 * Copy a kind's file as it is now into the next slot of the backup ring. A failure only warns: saving goes on.
 * @param {KindStore} store
 * @param {{source: string, folder: string}} place  The storage location the save started at.
 * @returns {Promise<{slot: number, at: string}|null>}  The backup written, else the previous one.
 */
async function writeBackup(store, place) {
  const slot = nextBackupSlot(store.remote.backup?.slot);
  const at = new Date().toISOString();
  try {
    const folder = `${place.folder}/backup`;
    await ensureFolder(place.source, folder);
    const name = backupPath(store.kind, slot).split("/").pop();
    await upload(place, folder, name, serializeFile(store.kind, game.world.id, {revision: store.remote.revision,
      savedAt: at, backup: null, data: store.remote.data}));
    return {slot, at};
  } catch ( err ) {
    console.warn(`${MODULE_ID} | Backup of GM data "${store.kind}" failed.`, err);
    return store.remote.backup;
  }
}

/** Tell every GM (also this user's other tabs) that a kind was saved. */
function notifyGMs(kind, revision) {
  const recipients = game.users.filter(u => u.isGM && u.active).map(u => u.id);
  if ( recipients.length ) game.socket.emit(SOCKET_EVENT, {type: GM_DATA_MESSAGE, kind, revision, session: SESSION},
    {recipients});
}

/** Another GM saved a kind: read it again and put this GM's queue on top. */
async function onSocketMessage(data, senderId) {
  if ( !game.user.isGM || (data?.type !== GM_DATA_MESSAGE) ) return;
  const message = validateGMDataMessage(data);
  if ( !message || (message.session === SESSION) || !game.users.get(senderId)?.isGM ) return;
  const store = stores.get(message.kind);
  if ( !store || (store.phase !== "ready") || (message.revision <= store.remote.revision) ) return;
  try {
    if ( !store.url ) store.url = absolute(`${location.folder}/${fileName(message.kind)}`);
    const read = await readFile(store);
    if ( read.missing ) return;
    store.remote = {data: read.file.data, revision: read.file.revision, backup: read.file.backup};
    store.data = applyOperations(store.kind, store.remote.data, store.queue);
    Hooks.callAll(GM_DATA_HOOK, store.kind);
  } catch ( err ) {
    console.warn(`${MODULE_ID} | GM data "${store.kind}" from another GM could not be read.`, err);
  }
}

/* -------------------------------------------- */
/*  Start                                       */
/* -------------------------------------------- */

/**
 * @param {string} kind
 * @param {string|null} [name]  For a named file.
 * @returns {KindStore}
 */
function createStore(kind, name=null) {
  let resolveReady;
  const ready = new Promise(resolve => resolveReady = resolve);
  return {kind, name, key: name ? `${kind}/${name}` : kind, file: name ? gmDataFilePath(kind, name) : fileName(kind),
    phase: "loading", lockReason: null, remote: {data: emptyData(kind), revision: 0, backup: null},
    data: emptyData(kind), queue: [], firstAt: 0, lastAt: 0, url: null, backedUp: false, folderReady: false,
    saving: false, inFlight: 0, failures: 0, timer: null, ready, resolveReady};
}

/**
 * Start loading the GM data (GM only; players keep empty data and load nothing). Call once in the `ready` hook;
 * does not wait for the files.
 */
export function registerGMData() {
  if ( !game.user.isGM ) return;
  for ( const kind of GM_DATA_KINDS ) stores.set(kind, createStore(kind));
  game.socket.on(SOCKET_EVENT, onSocketMessage);
  window.addEventListener("beforeunload", event => {
    if ( [...stores.values()].some(s => s.queue.length || s.saving) ) event.preventDefault();
  });
  emitState();
  started = loadAll().catch(err => console.error(`${MODULE_ID} | GM data could not be loaded.`, err));
  started.then(() => openLeftoverFiles());
}

/**
 * The storage location setting changed: load every kind from the new place. If the new place holds nothing for a
 * kind this GM has data of, the active GM is asked whether to take the data along (copied; the old files stay);
 * otherwise queued changes are saved at the new place. Changes follow one another. GM only.
 * @returns {Promise<void>}
 */
export function onGMDataLocationChanged() {
  if ( !game.user.isGM || !stores.size ) return Promise.resolve();
  const loaded = switching.then(switchLocation);
  // The offer to copy is not part of the change: saving (flushGMData) waits for the change, not for the GM's answer.
  switching = loaded.catch(() => {});
  return loaded.then(offerCopy);
}

/**
 * Change to the storage location of the settings. First no save starts any more, and saves that run finish at the
 * old place (each keeps the place it started at); changes made meanwhile only queue up. Then the new place is
 * loaded and the queue goes on there.
 * @returns {Promise<Map<string, KindStore>>}  The stores of the previous place.
 */
async function switchLocation() {
  moving = true;
  try {
    for ( const store of stores.values() ) {
      clearTimeout(store.timer);
      store.timer = null;
    }
    await Promise.all([...stores.values()].map(waitForSave));
  } finally {
    moving = false;
  }
  const previous = new Map();
  for ( const [key, store] of stores ) {
    clearTimeout(store.timer);
    previous.set(key, store);
    const fresh = createStore(store.kind, store.name);
    // A copy: a save of the old store that outlasted the wait takes its operations off its own queue only.
    fresh.queue = store.queue.slice();
    fresh.firstAt = store.firstAt;
    fresh.lastAt = store.lastAt;
    stores.set(key, fresh);
  }
  await (started = loadAll());
  return previous;
}

/**
 * After a change of the storage location, ask the active GM whether to copy the kinds that the new place lacks.
 * @param {Map<string, KindStore>} previous  The stores of the previous place.
 */
async function offerCopy(previous) {
  if ( !game.users.activeGM?.isSelf ) return;
  // Named files (a running recording) go on at the new place with what is still queued; only the kinds are offered.
  const missing = [...stores.values()].filter(store => !store.name && (store.phase === "ready")
    && (store.remote.revision === 0) && !isEmptyData(store.kind, previous.get(store.key).data));
  if ( !missing.length ) return;
  const take = await foundry.applications.api.DialogV2.confirm({
    window: {title: game.i18n.localize("STAGECRAFT.GMData.Move.Title")},
    content: `<p>${foundry.utils.escapeHTML(game.i18n.format("STAGECRAFT.GMData.Move.Content", {folder: location.folder,
      kinds: missing.map(store => game.i18n.localize(`STAGECRAFT.GMData.Kind.${store.kind}`)).join(", ")}))}</p>`,
    yes: {label: game.i18n.localize("STAGECRAFT.GMData.Move.Copy")},
    no: {label: game.i18n.localize("STAGECRAFT.GMData.Move.Skip")},
    rejectClose: false
  });
  if ( !take ) return;
  for ( const store of missing ) {
    // The old data already holds the carried-over queue.
    store.queue = [];
    await changeGMData(store.kind, [{op: "replace", data: previous.get(store.kind).data}]);
  }
}

/**
 * Wait until a running save of a store has ended, at most FLUSH_WAIT_LIMIT. One that takes longer still saves at its
 * own place; its operations then stay queued for the new place as well and are saved there once more.
 * @param {KindStore} store
 */
async function waitForSave(store) {
  const deadline = Date.now() + FLUSH_WAIT_LIMIT;
  while ( store.saving && (Date.now() < deadline) ) await new Promise(resolve => setTimeout(resolve, 50));
}

/* -------------------------------------------- */
/*  Backups                                     */
/* -------------------------------------------- */

/**
 * @typedef {object} GMDataBackup
 * @property {string} kind
 * @property {number} slot
 * @property {number} revision  Revision of the file that was backed up.
 * @property {string|null} savedAt  When the backup was written.
 * @property {string} url
 */

/**
 * The backups of every kind at the current place, newest first per kind. GM only.
 * @returns {Promise<GMDataBackup[]>}
 */
export async function listGMDataBackups() {
  if ( !game.user.isGM || !location ) return [];
  const folder = `${location.folder}/backup`;
  let files = [];
  try {
    files = (await picker().browse(location.source, folder))?.files ?? [];
  } catch {
    return [];
  }
  const found = [];
  for ( const kind of GM_DATA_KINDS ) {
    for ( let slot = 1; slot <= BACKUP_SLOTS; slot++ ) {
      const entry = findListed(files, location.folder, backupPath(kind, slot));
      if ( !entry ) continue;
      const backup = await readBackup(kind, absolute(entry));
      if ( backup ) found.push({kind, slot, revision: backup.revision, savedAt: backup.savedAt, url: absolute(entry)});
    }
  }
  return found.sort((a, b) => GM_DATA_KINDS.indexOf(a.kind) - GM_DATA_KINDS.indexOf(b.kind)
    || String(b.savedAt).localeCompare(String(a.savedAt)));
}

/** Read a backup file; null if it is not usable. */
async function readBackup(kind, url) {
  try {
    const response = await fetch(url, {cache: "no-store"});
    if ( !response.ok ) return null;
    const result = parseFile(await response.text(), {kind, world: game.world.id});
    return result.ok ? result.file : null;
  } catch {
    return null;
  }
}

/**
 * Put a backup back: its data replaces the kind's data, saved as a new revision (the state before goes into the
 * backup ring like any other). GM only.
 * @param {GMDataBackup} backup
 * @returns {Promise<void>}
 */
export async function restoreGMDataBackup(backup) {
  const file = await readBackup(backup.kind, backup.url);
  if ( !file ) throw new Error(game.i18n.localize("STAGECRAFT.GMData.Backups.Unreadable"));
  await changeGMData(backup.kind, [{op: "replace", data: file.data}]);
}
