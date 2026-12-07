/**
 * Recording the session log (GM only, while the world setting "Session log" is on): what the players see, the active
 * scene, the stage, the shown cards with speaker and dialog and the handout, written as an event whenever a part of it
 * changes
 * (lib/session-log.mjs). The recording browser watches the world, so changes by any GM are recorded.
 *
 * - A recording is a GM data file of its own (gm-data.mjs, named files), saved through the same queue as the other
 *   GM data: bundled, kept in local storage until saved, tried again after a failure.
 * - The state (which recording, running or not, the last sign of life, when it stopped) is a client setting of the
 *   recording browser. A start within five minutes of the stop goes on in the same recording as a new segment; a
 *   reload goes on while the last sign of life (every minute) is at most five minutes old, else the recording ends
 *   at that sign of life.
 * - Only the browser that started a recording records it; another GM's buttons do not show it.
 * - While it runs, the players measure their load times and report them to this browser (player-timing.mjs); each
 *   report becomes an event `timing`, with the player's name and the image's name from this GM's index.
 */
import { MODULE_ID } from "./constants.mjs";
import { getSetting, setSetting } from "./settings.mjs";
import { cardIndex, getCardIndex, getHandoutIndex, getStageIndex, handoutIndex } from "./media-index.mjs";
import { getTags } from "./tag-store.mjs";
import { getDialog, getDialogs } from "./dialogs.mjs";
import { CARDS_HOOK, getShownCards } from "./card-layer.mjs";
import { getCurrentStage, getStageNames, getStageScene } from "./stage-scene.mjs";
import { HANDOUT_HOOK, getShownHandout } from "./handout-layer.mjs";
import { changeGMDataFile, flushGMData, getGMDataFile, openGMDataFile, whenGMDataReady } from "./gm-data.mjs";
import { pickSession, sessionValues } from "./lib/session.mjs";
import {
  HEARTBEAT_INTERVAL, SESSION_LOG_KIND, lastView, normalizeRecording, recordingOnLoad, recordingOnStart, viewEvents
} from "./lib/session-log.mjs";
import { SOCKET_EVENT } from "./lib/stage.mjs";
import { TIMING_MESSAGE, reportLimiter, validateTimingMessage } from "./lib/player-timing.mjs";

/** Hook fired when a recording starts or stops in this browser: `(state)`, see `getRecording`. */
export const RECORDING_HOOK = `${MODULE_ID}.recordingUpdated`;

/** Hook fired when the world setting "Session log" changes. */
export const SESSION_LOG_SETTING_HOOK = `${MODULE_ID}.sessionLogUpdated`;

/** Changes in quick succession (a dialog with its stage) become one look at the world. */
const CAPTURE_DELAY = 300;

/** @type {import("./lib/session-log.mjs").RecordingState|null} */
let state = null;

/** The view last written, to write only what changed. */
let last = null;

let hookIds = [];
let heartbeat = null;
let captureTimer = null;

/** Start and stop one after the other. */
let busy = Promise.resolve();

/**
 * The recording state of this browser.
 * @returns {{enabled: boolean, running: boolean, name: string|null, stoppedAt: number|null}}
 */
export function getRecording() {
  return {enabled: Boolean(getSetting("sessionLog")), running: Boolean(state?.running), name: state?.name ?? null,
    stoppedAt: state?.stoppedAt ?? null};
}

/** Keep the state in the client setting. */
function saveState() {
  return setSetting("sessionRecording", state ? {...state} : null)
    .catch(err => console.error(`${MODULE_ID} | The recording state could not be kept.`, err));
}

/* -------------------------------------------- */
/*  What the players see                        */
/* -------------------------------------------- */

/** File name without folder and extension, as a fallback name. */
function baseName(path) {
  const last = String(path).split("/").pop() ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // Keep it encoded.
  }
  return name.replace(/\.[^.]+$/, "");
}

/**
 * What the players see now.
 * @returns {import("./lib/session-log.mjs").SessionView}
 */
export function currentView() {
  const active = game.scenes.active;
  const stageScene = getStageScene();
  const scene = active ? {id: active.id, name: active.name, stage: active.id === stageScene?.id} : null;

  let stage = null;
  const current = getCurrentStage();
  if ( current ) {
    const location = getStageIndex()?.locations.find(l => l.key === current.locationKey);
    const variant = location?.variants.find(v => v.files.some(f => f.path === current.src));
    stage = {path: current.src, location: location?.name ?? baseName(current.src), variant: variant?.variant ?? null,
      name: (current.locationKey && getStageNames()[current.locationKey]) || null};
  }

  const shownCards = getShownCards();
  const locations = new Map((getCardIndex()?.locations ?? []).map(l => [l.key, l]));
  const shown = shownCards.cards.filter(card => !card.hidden).map(card => {
    const location = locations.get(card.key);
    const variant = location?.variants.find(v => v.files.some(f => f.path === card.path));
    const entry = {key: card.key, path: card.path, name: location?.name ?? baseName(card.path),
      variant: variant?.variant ?? null};
    // Shown with a name tag: the players did not see the name.
    if ( shownCards.anonymous?.[card.key] ) entry.anonymous = true;
    return entry;
  });
  const dialog = shownCards.dialog ? {id: shownCards.dialog, name: getDialog(shownCards.dialog)?.name
    ?? shownCards.dialog} : null;
  // The handout: named after its file (the GM's notes), with its name for the players if it has one.
  let handout = null;
  const shownHandout = getShownHandout();
  if ( shownHandout ) {
    const location = getHandoutIndex()?.locations.find(l => l.key === shownHandout.key);
    const variant = location?.variants.find(v => v.files.some(f => f.path === shownHandout.path));
    handout = {path: shownHandout.path, name: location?.name ?? baseName(shownHandout.path),
      variant: variant?.variant ?? null, label: shownHandout.label || null};
  }
  return {scene, stage, cards: {shown, speaker: shownCards.speaking ?? null, dialog}, handout};
}

/**
 * The session chosen in the session strip, else the newest: the same choice as the strip's.
 * @returns {string|null}
 */
function currentSession() {
  const lists = [];
  for ( const index of [getStageIndex(), getCardIndex(), getHandoutIndex()] ) {
    for ( const entry of index?.entries ?? [] ) lists.push(getTags(entry.path));
  }
  for ( const dialog of getDialogs() ) lists.push(dialog.tags);
  return pickSession(getSetting("sessionStripSession"), sessionValues(lists), getSetting("sessionStripNewest"));
}

/* -------------------------------------------- */
/*  Load times of the players                   */
/* -------------------------------------------- */

/**
 * Tell the players to measure their load times and report them here, or to stop.
 * @param {boolean} on
 * @param {object} [options]
 * @param {string[]} [options.to]      Only these users; default all.
 * @param {boolean} [options.reply]    It answers a player's query (the player joined during the recording).
 */
function announceTiming(on, {to, reply=false}={}) {
  const message = on ? {type: TIMING_MESSAGE, op: "on", reply} : {type: TIMING_MESSAGE, op: "off"};
  if ( to ) game.socket.emit(SOCKET_EVENT, message, {recipients: to});
  else game.socket.emit(SOCKET_EVENT, message);
}

/**
 * The name of an image for the export: the stage name or location with its variant, or the card's or handout's
 * name with its variant; the file name if the index does not know it.
 * @param {string} kind
 * @param {string} path
 * @returns {string}
 */
function imageName(kind, path) {
  const index = {stage: getStageIndex, card: getCardIndex, handout: getHandoutIndex}[kind]?.();
  const location = index?.locations.find(l => l.variants.some(v => v.files.some(f => f.path === path)));
  if ( !location ) return baseName(path);
  const variant = location.variants.find(v => v.files.some(f => f.path === path))?.variant;
  const name = ((kind === "stage") && getStageNames()[location.key]) || location.name;
  return variant ? `${name} (${variant})` : name;
}

/** Whether a player's report is accepted: a player sending far more than any table produces is cut off. */
const acceptReport = reportLimiter();

/**
 * A player's report: written into the running recording. Other messages of the load times are the players' own.
 * @param {unknown} data
 * @param {string} senderId  Set by the server from the sender's session; cannot be forged.
 */
function onTimingMessage(data, senderId) {
  const message = validateTimingMessage(data);
  if ( !message || !state?.running ) return;
  const sender = game.users.get(senderId);
  if ( !sender?.active || sender.isGM ) return;
  if ( message.op === "query" ) {
    announceTiming(true, {to: [senderId], reply: true});
    return;
  }
  if ( (message.op !== "report") || !acceptReport(senderId, performance.now()) ) return;
  const {report} = message;
  const timing = {user: {id: sender.id, name: sender.name}, ...report};
  if ( report.path ) timing.name = imageName(report.kind, report.path);
  const event = {at: new Date().toISOString(), type: "timing", timing};
  changeGMDataFile(SESSION_LOG_KIND, state.name, [{op: "logEvents", events: [event]}])
    .catch(err => console.warn(`${MODULE_ID} | A load time could not be recorded.`, err));
}

/* -------------------------------------------- */
/*  Recording                                   */
/* -------------------------------------------- */

/** Look at the world soon; changes until then are seen together. */
function captureSoon() {
  clearTimeout(captureTimer);
  captureTimer = setTimeout(() => {
    captureTimer = null;
    capture().catch(err => console.error(`${MODULE_ID} | The session log could not record a change.`, err));
  }, CAPTURE_DELAY);
}

/** Write what changed since the last look. */
async function capture() {
  if ( !state?.running ) return;
  const view = currentView();
  const events = viewEvents(last, view, new Date().toISOString());
  last = view;
  if ( events.length ) await changeGMDataFile(SESSION_LOG_KIND, state.name, [{op: "logEvents", events}]);
}

/** A look now, instead of a pending one. */
async function captureNow() {
  clearTimeout(captureTimer);
  captureTimer = null;
  await capture();
}

/** Watch the world and keep a sign of life. */
function attach() {
  detach();
  hookIds = [
    ["updateScene", () => captureSoon()],
    [CARDS_HOOK, () => captureSoon()],
    // Only the handout itself counts, not the section everyone sees (the part holds no view).
    [HANDOUT_HOOK, () => captureSoon()],
    // A rescan may name the stage, the cards or the handout now.
    [cardIndex.hook, () => captureSoon()],
    [handoutIndex.hook, () => captureSoon()]
  ].map(([hook, fn]) => [hook, Hooks.on(hook, fn)]);
  heartbeat = setInterval(() => {
    if ( !state?.running ) return;
    state.lastAlive = Date.now();
    saveState();
  }, HEARTBEAT_INTERVAL);
}

function detach() {
  for ( const [hook, id] of hookIds ) Hooks.off(hook, id);
  hookIds = [];
  clearInterval(heartbeat);
  heartbeat = null;
  clearTimeout(captureTimer);
  captureTimer = null;
}

/** Run start and stop one after the other. */
function queue(task) {
  const run = busy.then(task);
  busy = run.catch(() => {});
  return run;
}

/**
 * Start recording (GM only, with the setting on): go on in the last recording if it stopped at most five minutes
 * ago, else begin a new one. The view is written at once.
 * @returns {Promise<string|null>}  The recording's name; null if nothing started.
 */
export function startRecording() {
  return queue(async () => {
    if ( !game.user.isGM || !getSetting("sessionLog") || state?.running ) return state?.running ? state.name : null;
    const now = Date.now();
    const {name, resumed} = recordingOnStart(state, now);
    if ( !(await openGMDataFile(SESSION_LOG_KIND, name)) ) {
      throw new Error(game.i18n.localize("STAGECRAFT.SessionLog.Unwritable"));
    }
    await changeGMDataFile(SESSION_LOG_KIND, name, [{op: "logStart", at: new Date(now).toISOString(),
      session: resumed ? null : currentSession()}]);
    last = resumed ? lastView(getGMDataFile(SESSION_LOG_KIND, name)) : null;
    state = {name, running: true, lastAlive: now, stoppedAt: null};
    await saveState();
    attach();
    await capture();
    announceTiming(true);
    Hooks.callAll(RECORDING_HOOK, getRecording());
    return name;
  });
}

/**
 * Stop recording: write what changed last and the end of the segment, then save.
 * @returns {Promise<string|null>}  The recording's name; null if none was running.
 */
export function stopRecording() {
  return queue(async () => {
    if ( !state?.running ) return null;
    await captureNow();
    const now = Date.now();
    detach();
    const {name} = state;
    announceTiming(false);
    state = {...state, running: false, stoppedAt: now};
    await saveState();
    await changeGMDataFile(SESSION_LOG_KIND, name, [{op: "logStop", at: new Date(now).toISOString()}]);
    Hooks.callAll(RECORDING_HOOK, getRecording());
    flushGMData().catch(err => console.warn(`${MODULE_ID} | The session log will be saved later.`, err));
    return name;
  });
}

/**
 * The world setting changed: tell the buttons; switched off, a running recording stops.
 * @returns {Promise<string|null>}  The stopped recording's name, if one stopped.
 */
export async function onSessionLogSettingChanged() {
  Hooks.callAll(SESSION_LOG_SETTING_HOOK, getRecording());
  if ( !getSetting("sessionLog") && state?.running ) return stopRecording();
  return null;
}

/**
 * Pick up the recording of this browser at a load (GM only): go on with one that ran until a moment ago, end one
 * whose browser was closed at its last sign of life. Call in the `ready` hook.
 */
export async function registerSessionLog() {
  if ( !game.user.isGM ) return;
  game.socket.on(SOCKET_EVENT, onTimingMessage);
  const {state: next, resume, stopAt} = recordingOnLoad(normalizeRecording(getSetting("sessionRecording")), Date.now());
  state = next;
  if ( !state ) return;
  if ( stopAt ) {
    await saveState();
    await changeGMDataFile(SESSION_LOG_KIND, state.name, [{op: "logStop", at: new Date(stopAt).toISOString()}]);
    return;
  }
  if ( !resume ) return;
  if ( !getSetting("sessionLog") ) {
    // Switched off meanwhile (another GM): it ends now.
    state = {...state, running: false, stoppedAt: Date.now()};
    await saveState();
    await changeGMDataFile(SESSION_LOG_KIND, state.name, [{op: "logStop", at: new Date(state.stoppedAt).toISOString()}]);
    return;
  }
  // Dialogs and stage names name what is shown.
  await Promise.all(["dialogs", "stage-names"].map(kind => whenGMDataReady(kind)));
  await openGMDataFile(SESSION_LOG_KIND, state.name);
  last = lastView(getGMDataFile(SESSION_LOG_KIND, state.name));
  state.lastAlive = Date.now();
  await saveState();
  attach();
  await capture();
  announceTiming(true);
  Hooks.callAll(RECORDING_HOOK, getRecording());
}
