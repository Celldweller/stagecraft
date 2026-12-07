/**
 * Load times on a player's client while a GM records the session log: how long it takes from the GM's action until
 * an image is on screen here (stage, card, handout), and how long this client took to join. The GM's side, and the
 * data, are in session-log.mjs and lib/player-timing.mjs.
 *
 * - Measuring runs only while the recording GM said "on". At the `ready` hook this client asks the GMs ("query"):
 *   a recording that runs answers "on" with `reply`, and this client reports its join. A recording started later
 *   says "on" to everyone (no join then); "off", or the recording GM going offline, ends it.
 * - A measurement starts when the GM's change arrives (`startTiming`, with the GM's server time `at`) and ends one
 *   frame after the image is decoded and in place (`finishTiming`). The GM's action and the arrival are compared in
 *   Foundry's server time (`game.time.serverTime`), so the clocks of the two computers do not matter. A transition
 *   of the settings does not count.
 * - Stages: the GM's request to preload starts it (`stagePreloadRequested`), the canvas drawn with the new image ends
 *   it (`stageDrawn`, from stage-hold.mjs). Cards and handouts: card-layer.mjs and handout-layer.mjs.
 * - A measurement during which the tab was in the background is marked `hidden`: the browser draws late then.
 *
 * GMs measure nothing. Without a recording nothing is measured and nothing sent.
 */
import { SOCKET_EVENT } from "./lib/stage.mjs";
import { TIMING_MESSAGE, validateTimingMessage } from "./lib/player-timing.mjs";

/** The recording GM's user id while measuring, else null. */
let recorder = null;

/** Whether this client still has to report its join (it asked, and no answer came yet). */
let joinPending = false;

/** When this page first drew the canvas and reached `ready`, in ms since the page was opened. */
const marks = {canvas: null, ready: null};

// Registered when the module loads: Foundry draws the canvas before the `ready` hook.
Hooks.once("canvasReady", () => marks.canvas ??= performance.now());
Hooks.once("ready", () => marks.ready ??= performance.now());

/* -------------------------------------------- */
/*  Background tab                              */
/* -------------------------------------------- */

/** Visibility changes counted where the browser keeps no visibility entries (Firefox, Safari). */
let visibilityChanges = 0;
const startedHidden = document.visibilityState === "hidden";
document.addEventListener("visibilitychange", () => visibilityChanges++);

/** @returns {PerformanceEntry[]|null}  The visibility history, where the browser records it (Chromium). */
function visibilityEntries() {
  return ("VisibilityStateEntry" in globalThis) ? performance.getEntriesByType("visibility-state") : null;
}

/** What `wasHidden` compares with later. */
function visibilityMark() {
  return {changes: visibilityChanges, hidden: document.visibilityState === "hidden"};
}

/**
 * Whether the page was in the background at any moment between two times.
 * @param {{changes: number, hidden: boolean}} mark  Taken at `from`.
 * @param {number} from  performance.now() at the start.
 * @param {number} to
 * @returns {boolean}
 */
function wasHidden(mark, from, to) {
  const entries = visibilityEntries();
  if ( entries?.length ) {
    let state = "visible";
    for ( const entry of entries ) {
      if ( entry.startTime <= from ) state = entry.name;
      else if ( entry.startTime <= to ) return true;
    }
    return state === "hidden";
  }
  return mark.hidden || (visibilityChanges !== mark.changes) || (document.visibilityState === "hidden");
}

/* -------------------------------------------- */
/*  Browser cache                               */
/* -------------------------------------------- */

/** Latest resource timing by address, kept while measuring (the timeline buffer may be full). */
const resources = new Map();
const MAX_RESOURCES = 200;
let resourceObserver = null;

function observeResources(on) {
  if ( !on ) {
    resourceObserver?.disconnect();
    resourceObserver = null;
    resources.clear();
    return;
  }
  if ( resourceObserver || !globalThis.PerformanceObserver?.supportedEntryTypes?.includes("resource") ) return;
  resourceObserver = new PerformanceObserver(list => {
    for ( const entry of list.getEntries() ) {
      resources.delete(entry.name);
      resources.set(entry.name, entry);
      if ( resources.size > MAX_RESOURCES ) resources.delete(resources.keys().next().value);
    }
  });
  resourceObserver.observe({type: "resource"});
}

/**
 * Whether the browser took an image from its cache; undefined where it does not tell. An image from another domain
 * without `Timing-Allow-Origin` reports no sizes; for stage images the local test found no entry at all (how the
 * canvas loads them was not looked into).
 * @param {string} path
 * @returns {boolean|undefined}
 */
function fromCache(path) {
  let url;
  try {
    url = new URL(path, document.baseURI).href;
  } catch {
    return undefined;
  }
  const entry = resources.get(url) ?? performance.getEntriesByName(url, "resource").at(-1);
  if ( !entry?.decodedBodySize ) return undefined;
  return entry.transferSize === 0;
}

/* -------------------------------------------- */
/*  Measuring                                   */
/* -------------------------------------------- */

/** @returns {string|undefined}  Kind of connection, where the browser tells (Chromium). */
const connection = () => globalThis.navigator?.connection?.effectiveType;

/**
 * @typedef {object} TimingToken  A measurement under way.
 * @property {string} kind
 * @property {string} path
 * @property {number} received   performance.now() when the GM's change arrived.
 * @property {number|null} network  Milliseconds from the GM's action until then; null without the GM's time.
 * @property {{changes: number, hidden: boolean}} mark
 */

/**
 * Begin a measurement as the GM's change arrives; null while nothing is measured (no recording, or a GM).
 * @param {"stage"|"card"|"handout"} kind
 * @param {string} path
 * @param {number|null|undefined} at  The GM's action in server time.
 * @returns {TimingToken|null}
 */
export function startTiming(kind, path, at) {
  if ( !recorder || game.user.isGM ) return null;
  const network = Number.isFinite(at) ? Math.max(0, game.time.serverTime - at) : null;
  return {kind, path, received: performance.now(), network, mark: visibilityMark()};
}

/**
 * End a measurement one frame after the image is in place, and report it to the recording GM.
 * @param {TimingToken|null} token
 * @param {object} [details]
 * @param {number} [details.wait]  Milliseconds spent waiting for the sidebar to collapse: before a card loads,
 *   after a handout's image was ready. Not part of `load`.
 * @param {boolean} [details.preloadInTime]   Stage: the preload ended before the scene update came.
 * @param {boolean} [details.textureCached]   Stage: the texture was loaded already.
 */
export function finishTiming(token, {wait, ...flags}={}) {
  if ( !token ) return;
  requestAnimationFrame(() => {
    if ( !recorder ) return;
    const end = performance.now();
    const elapsed = end - token.received;
    const report = {kind: token.kind, path: token.path, total: (token.network ?? 0) + elapsed};
    if ( token.network !== null ) report.network = token.network;
    if ( wait !== undefined ) report.wait = wait;
    report.load = Math.max(0, elapsed - (wait ?? 0));
    for ( const [key, value] of Object.entries(flags) ) if ( typeof value === "boolean" ) report[key] = value;
    const cached = fromCache(token.path);
    if ( cached !== undefined ) report.cached = cached;
    if ( wasHidden(token.mark, token.received, end) ) report.hidden = true;
    const kind = connection();
    if ( kind ) report.connection = kind;
    send(report);
  });
}

/** @param {object} report */
function send(report) {
  if ( !recorder ) return;
  game.socket.emit(SOCKET_EVENT, {type: TIMING_MESSAGE, op: "report", report}, {recipients: [recorder]});
}

/** Report this client's join: from opening the page until the canvas was drawn and Foundry was ready. */
function reportJoin() {
  joinPending = false;
  if ( marks.ready === null ) return;
  const report = {kind: "join", total: Math.max(marks.ready, marks.canvas ?? 0), ready: marks.ready};
  if ( marks.canvas !== null ) report.canvas = marks.canvas;
  const entries = visibilityEntries();
  const hidden = entries?.length
    ? entries.some(e => (e.name === "hidden") && (e.startTime <= report.total))
    : (startedHidden || (visibilityChanges > 0));
  if ( hidden ) report.hidden = true;
  const kind = connection();
  if ( kind ) report.connection = kind;
  send(report);
}

/* -------------------------------------------- */
/*  Stage                                       */
/* -------------------------------------------- */

/** The stage switch being measured: `{token, preloaded, preloadInTime, textureCached}`. */
let stage = null;

/**
 * The GM asked to preload a stage image (stage-scene.mjs): the switch begins.
 * @param {string} src
 * @param {number|undefined} at  The GM's action in server time.
 */
export function stagePreloadRequested(src, at) {
  const token = startTiming("stage", src, at);
  stage = token ? {token, preloaded: false, preloadInTime: undefined,
    textureCached: Boolean(foundry.canvas.getTexture(src)?.valid)} : null;
}

/**
 * The preload of a stage image ended.
 * @param {string} src
 */
export function stagePreloaded(src) {
  if ( stage?.token.path === src ) stage.preloaded = true;
}

/**
 * The canvas drew the stage scene (stage-hold.mjs): ends the measurement of a switch to this image.
 * @param {string|null|undefined} src  The image it drew.
 */
export function stageDrawn(src) {
  if ( !stage || (stage.token.path !== src) ) return;
  const {token, preloaded, preloadInTime, textureCached} = stage;
  stage = null;
  finishTiming(token, {preloadInTime: preloadInTime ?? preloaded, textureCached});
}

/* -------------------------------------------- */
/*  Messages                                    */
/* -------------------------------------------- */

/**
 * Start or stop measuring.
 * @param {boolean} on
 * @param {string|null} [senderId]  The recording GM.
 */
function measure(on, senderId=null) {
  recorder = on ? senderId : null;
  observeResources(on);
  if ( !on ) stage = null;
}

/**
 * @param {unknown} data
 * @param {string} senderId  Set by the server from the sender's session; cannot be forged.
 */
function onSocketMessage(data, senderId) {
  const message = validateTimingMessage(data);
  if ( !message || !["on", "off"].includes(message.op) || !game.users.get(senderId)?.isGM ) return;
  if ( message.op === "off" ) {
    if ( senderId === recorder ) measure(false);
    return;
  }
  measure(true, senderId);
  // Only an answer to this client's own question means it joined during the recording.
  if ( message.reply && joinPending ) reportJoin();
  joinPending = false;
}

/** Listen to the recording GM and ask whether a recording runs. Players only; call once in the `ready` hook. */
export function registerPlayerTiming() {
  if ( game.user.isGM ) return;
  game.socket.on(SOCKET_EVENT, onSocketMessage);
  // The scene update of a switch: did the preload end before it?
  Hooks.on("updateScene", scene => {
    if ( stage && (stage.preloadInTime === undefined) && (scene.id === canvas.scene?.id) ) {
      stage.preloadInTime = stage.preloaded;
    }
  });
  Hooks.on("userConnected", (user, connected) => {
    if ( !connected && (user.id === recorder) ) measure(false);
  });
  const gms = game.users.filter(u => u.isGM && u.active).map(u => u.id);
  if ( !gms.length ) return;
  joinPending = true;
  game.socket.emit(SOCKET_EVENT, {type: TIMING_MESSAGE, op: "query"}, {recipients: gms});
}
