/**
 * Load times of the players during a session log recording: how long it takes on each player's client from the
 * GM's action until the image is on screen (stage, card, handout), and how long a player took to join.
 *
 * - The recording GM tells the players to measure ("on"/"off"); a player that joins asks ("query") and gets "on"
 *   with `reply` while a recording runs. Players report each measurement ("report") to the recording GM only.
 * - The GM stores each report as an event `timing` of the recording (lib/session-log.mjs), with the player and the
 *   image's name from the GM's index.
 *
 * Pure logic, no Foundry globals (testable with `node --test`): the messages, the stored value and the summary.
 */

/** `type` of the socket messages (on the module's socket, next to the stage and GM data messages). */
export const TIMING_MESSAGE = "timing";

/** What is measured: an image of each kind, and joining the game. */
export const TIMING_KINDS = Object.freeze(["stage", "card", "handout", "join"]);

/** The kinds with an image, in the order of the summary. */
export const IMAGE_KINDS = Object.freeze(["stage", "card", "handout"]);

/** Longest time accepted; anything above is no measurement. */
export const MAX_TIMING_MS = 10 * 60 * 1000;

/** A measurement above this counts as slow. */
export const SLOW_MS = 1000;

/** How many of the slowest measurements the summary lists. */
export const SLOWEST_COUNT = 10;

/** Most measurements kept in one recording; later ones are dropped, so they never push out what happened. */
export const MAX_TIMING_EVENTS = 2000;

/** Most reports the GM accepts from one player within REPORT_WINDOW_MS. */
export const MAX_REPORTS = 30;
export const REPORT_WINDOW_MS = 10 * 1000;

/** Values of `navigator.connection.effectiveType`. */
const CONNECTIONS = Object.freeze(["slow-2g", "2g", "3g", "4g"]);

/** Longest text kept (paths, names). */
const MAX_TEXT = 1000;

/** Longest user id kept. */
const MAX_ID = 64;

/** Control characters (line breaks among them): a path or name with one is refused. */
const CONTROL = /[\u0000-\u001f\u007f]/;

const isPlainObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);
const text = (value, max=MAX_TEXT) => ((typeof value === "string") && value.trim() && (value.length <= max)
  && !CONTROL.test(value)) ? value : null;

/**
 * A time in whole milliseconds, or null if it is none.
 * @param {unknown} value
 * @returns {number|null}
 */
function duration(value) {
  return ((typeof value === "number") && Number.isFinite(value) && (value >= 0) && (value <= MAX_TIMING_MS))
    ? Math.round(value) : null;
}

/**
 * A moment of the GM's action in Foundry's server time (`game.time.serverTime`), or null if the value is none.
 * Players measure their load times from it (player-timing.mjs).
 * @param {unknown} value
 * @returns {number|null}
 */
export function serverMoment(value) {
  return ((typeof value === "number") && Number.isFinite(value) && (value > 0)) ? value : null;
}

/** The measured parts besides the total, in their stored order. */
const PARTS = Object.freeze(["network", "wait", "load", "ready", "canvas"]);

/** Flags of a measurement. */
const FLAGS = Object.freeze(["cached", "textureCached", "preloadInTime"]);

/**
 * The measurement in a player's report, checked. A kind with an image needs its path, every kind its total.
 * @param {unknown} value
 * @returns {object|null}
 */
export function sanitizeTimingReport(value) {
  if ( !isPlainObject(value) || !TIMING_KINDS.includes(value.kind) ) return null;
  const total = duration(value.total);
  if ( total === null ) return null;
  const report = {kind: value.kind};
  if ( value.kind !== "join" ) {
    const path = text(value.path);
    if ( !path ) return null;
    report.path = path;
  }
  report.total = total;
  for ( const key of PARTS ) {
    const part = duration(value[key]);
    if ( part !== null ) report[key] = part;
  }
  for ( const key of FLAGS ) if ( typeof value[key] === "boolean" ) report[key] = value[key];
  if ( value.hidden === true ) report.hidden = true;
  if ( CONNECTIONS.includes(value.connection) ) report.connection = value.connection;
  return report;
}

/**
 * A socket message of the load times, checked; null if it is none.
 * - `{op: "query"}`: a player joined and asks whether to measure.
 * - `{op: "on", reply}`: measure, and report to the sender; `reply` when it answers a query.
 * - `{op: "off"}`: stop measuring.
 * - `{op: "report", report}`: a measurement.
 * @param {unknown} data
 * @returns {object|null}
 */
export function validateTimingMessage(data) {
  if ( !isPlainObject(data) || (data.type !== TIMING_MESSAGE) ) return null;
  switch ( data.op ) {
    case "query":
    case "off":
      return {op: data.op};
    case "on":
      return {op: "on", reply: data.reply === true};
    case "report": {
      const report = sanitizeTimingReport(data.report);
      return report ? {op: "report", report} : null;
    }
  }
  return null;
}

/**
 * The stored value of an event `timing`, checked: the player, the measurement and the image's name (set by the GM).
 * @param {unknown} value
 * @returns {object|null}
 */
export function sanitizeTiming(value) {
  if ( !isPlainObject(value) || !isPlainObject(value.user) ) return null;
  const id = text(value.user.id, MAX_ID);
  const userName = text(value.user.name);
  const report = sanitizeTimingReport(value);
  if ( !id || !userName || !report ) return null;
  const {kind, path, ...rest} = report;
  const timing = {user: {id, name: userName}, kind};
  if ( path ) timing.path = path;
  const name = text(value.name);
  if ( name && (kind !== "join") ) timing.name = name;
  return Object.assign(timing, rest);
}

/**
 * Keep at most MAX_TIMING_EVENTS events `timing`, the first ones; other events stay as they are.
 * @param {object[]} events  Checked events of a recording.
 * @returns {object[]}  The same array if nothing was dropped.
 */
export function limitTimingEvents(events) {
  let count = 0;
  for ( const event of events ) if ( event.type === "timing" ) count++;
  if ( count <= MAX_TIMING_EVENTS ) return events;
  let kept = 0;
  return events.filter(e => (e.type !== "timing") || (kept++ < MAX_TIMING_EVENTS));
}

/**
 * A limit of reports per player: at most MAX_REPORTS within REPORT_WINDOW_MS.
 * @returns {(userId: string, now: number) => boolean}  Whether a report that comes now is accepted.
 */
export function reportLimiter() {
  const times = new Map();
  return (userId, now) => {
    const recent = (times.get(userId) ?? []).filter(t => now - t < REPORT_WINDOW_MS);
    const accepted = recent.length < MAX_REPORTS;
    if ( accepted ) recent.push(now);
    times.set(userId, recent);
    return accepted;
  };
}

/* -------------------------------------------- */
/*  Summary                                     */
/* -------------------------------------------- */

/**
 * The median of a list of numbers (the mean of the middle two for an even count).
 * @param {number[]} values  Not empty.
 * @returns {number}
 */
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted.length % 2) ? sorted[middle] : ((sorted[middle - 1] + sorted[middle]) / 2);
}

/**
 * @typedef {object} TimingRow  One player and kind.
 * @property {string} user        The player's name.
 * @property {string} kind
 * @property {number} count
 * @property {number} median      Milliseconds.
 * @property {number} max
 * @property {number} slow        How many took longer than SLOW_MS.
 * @property {number|null} cached  Share from the browser cache (0–1), null if the browser told for none.
 */

/**
 * @typedef {object} TimingSummary
 * @property {TimingRow[]} rows      By player name, then kind.
 * @property {number} hidden          Measurements of an image left out: the player's tab was in the background.
 * @property {object[]} slowest       The slowest image measurements (at most SLOWEST_COUNT), slowest first:
 *   `{at, user, kind, name, total, network, wait, load}`.
 * @property {object[]} joins         `{at, user, canvas, ready, hidden}` in time order.
 */

/**
 * The load times of a recording, summed up.
 * @param {object[]} events  The recording's events (any type; only `timing` counts).
 * @returns {TimingSummary|null}  Null without any event `timing`.
 */
export function timingSummary(events) {
  const timings = events.filter(e => e.type === "timing");
  if ( !timings.length ) return null;
  const images = timings.filter(e => e.timing.kind !== "join");
  const counted = images.filter(e => !e.timing.hidden);
  const groups = new Map();
  for ( const event of counted ) {
    const {user, kind} = event.timing;
    const key = `${user.id}\u0000${kind}`;
    if ( !groups.has(key) ) groups.set(key, {user: user.name, kind, values: [], known: 0, cached: 0});
    const group = groups.get(key);
    group.values.push(event.timing.total);
    if ( typeof event.timing.cached === "boolean" ) {
      group.known++;
      if ( event.timing.cached ) group.cached++;
    }
  }
  const rows = [...groups.values()].map(g => ({user: g.user, kind: g.kind, count: g.values.length,
    median: median(g.values), max: Math.max(...g.values), slow: g.values.filter(v => v > SLOW_MS).length,
    cached: g.known ? (g.cached / g.known) : null}));
  rows.sort((a, b) => a.user.localeCompare(b.user) || (IMAGE_KINDS.indexOf(a.kind) - IMAGE_KINDS.indexOf(b.kind)));
  const slowest = [...counted].sort((a, b) => b.timing.total - a.timing.total).slice(0, SLOWEST_COUNT)
    .map(e => ({at: e.at, user: e.timing.user.name, kind: e.timing.kind, name: e.timing.name ?? e.timing.path,
      total: e.timing.total, network: e.timing.network ?? null, wait: e.timing.wait ?? null,
      load: e.timing.load ?? null}));
  const joins = timings.filter(e => e.timing.kind === "join").map(e => ({at: e.at, user: e.timing.user.name,
    canvas: e.timing.canvas ?? null, ready: e.timing.ready ?? null, hidden: e.timing.hidden === true}));
  return {rows, hidden: images.length - counted.length, slowest, joins};
}
