/**
 * The session log: what the players saw during a recording, as timed events, each written when its part changed:
 * the active scene, the stage (image, location, variant, stage name) and the cards (the shown ones in their order, the
 * speaker, the dialog they come from). Every recording is a file of its own, named after its start (local date and
 * time with seconds). A recording stopped and started again within five minutes goes on in the same file, as a new
 * segment; a recording found running at a load goes on, unless its last sign of life is older than five minutes (the
 * browser was closed): it then ends there.
 *
 * Pure logic, no Foundry globals (testable with `node --test`): names, the recording state, the data and its
 * operations, the events of a change, the summary and the Markdown export.
 *
 * Besides what the players see, a recording holds the players' load times as events `timing`
 * (lib/player-timing.mjs); they are no part of the view and have a section of their own in the export.
 */
import { limitTimingEvents, sanitizeTiming, timingSummary } from "./player-timing.mjs";


/** Kind of the GM data files that hold recordings. */
export const SESSION_LOG_KIND = "session-log";

/** Folder of the recordings below the world's GM data folder. */
export const SESSION_LOG_FOLDER = "session-logs";

/** A start within this time after the stop goes on in the same recording; so does a load after a sign of life. */
export const RESUME_WINDOW = 5 * 60 * 1000;

/** How often a running recording records a sign of life. */
export const HEARTBEAT_INTERVAL = 60 * 1000;

/** Most events kept in one recording. */
export const MAX_LOG_EVENTS = 10000;

/** The parts of what the players see, in the order their events are written. */
export const VIEW_PARTS = Object.freeze(["scene", "stage", "cards", "handout"]);

/** Longest text kept (names, paths). */
const MAX_TEXT = 1000;

const NAME_PATTERN = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/;

const isPlainObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);
const text = value => ((typeof value === "string") && value && (value.length <= MAX_TEXT)) ? value : null;
const isTime = value => (typeof value === "string") && (value.length <= 40) && !Number.isNaN(Date.parse(value));

/* -------------------------------------------- */
/*  Names                                       */
/* -------------------------------------------- */

/**
 * The name of a recording started at a time: local date and time with seconds, "2026-11-28_20-14-05".
 * @param {number} time  Milliseconds since the epoch.
 * @returns {string}
 */
export function logName(time) {
  const d = new Date(time);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-`
    + p(d.getSeconds());
}

/**
 * @param {unknown} name
 * @returns {boolean}  Whether it is the name of a recording.
 */
export function isLogName(name) {
  return (typeof name === "string") && NAME_PATTERN.test(name);
}

/**
 * The file of a recording, relative to the world's GM data folder.
 * @param {string} name
 * @returns {string}
 */
export function logFile(name) {
  return `${SESSION_LOG_FOLDER}/${name}.json`;
}

/**
 * The name of a recording from a listed file (path or address), or null if it is none.
 * @param {string} entry
 * @returns {string|null}
 */
export function logNameOfFile(entry) {
  const last = String(entry).split("?")[0].split("/").pop() ?? "";
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    return null;
  }
  const name = decoded.endsWith(".json") ? decoded.slice(0, -5) : null;
  return isLogName(name) ? name : null;
}

/* -------------------------------------------- */
/*  Recording state                             */
/* -------------------------------------------- */

/**
 * @typedef {object} RecordingState  Kept in the recording GM's browser.
 * @property {string} name             The recording.
 * @property {boolean} running
 * @property {number|null} lastAlive   Last sign of life while running (ms since the epoch).
 * @property {number|null} stoppedAt   When it was stopped.
 */

/**
 * Clean a stored recording state.
 * @param {unknown} value
 * @returns {RecordingState|null}
 */
export function normalizeRecording(value) {
  if ( !isPlainObject(value) || !isLogName(value.name) ) return null;
  const time = v => (Number.isFinite(v) && (v > 0)) ? v : null;
  const lastAlive = time(value.lastAlive);
  const stoppedAt = time(value.stoppedAt);
  // Running without a sign of life cannot be judged: taken as stopped.
  const running = (value.running === true) && (lastAlive !== null);
  return {name: value.name, running, lastAlive, stoppedAt: running ? null : (stoppedAt ?? lastAlive)};
}

/**
 * What a load does with a recording found in the browser: go on while its last sign of life is recent, else end it
 * at that sign of life.
 * @param {RecordingState|null} state
 * @param {number} now
 * @returns {{state: RecordingState|null, resume: boolean, stopAt: number|null}}  `stopAt`: write the end there.
 */
export function recordingOnLoad(state, now) {
  if ( !state?.running ) return {state, resume: false, stopAt: null};
  if ( (now - state.lastAlive) <= RESUME_WINDOW ) return {state, resume: true, stopAt: null};
  return {state: {...state, running: false, stoppedAt: state.lastAlive}, resume: false, stopAt: state.lastAlive};
}

/**
 * Which recording a start goes on in: the last one, if it was stopped at most five minutes ago, else a new one.
 * @param {RecordingState|null} state
 * @param {number} now
 * @returns {{name: string, resumed: boolean}}
 */
export function recordingOnStart(state, now) {
  const since = state?.stoppedAt ? now - state.stoppedAt : Infinity;
  if ( state && !state.running && (since >= 0) && (since <= RESUME_WINDOW) ) return {name: state.name, resumed: true};
  return {name: logName(now), resumed: false};
}

/* -------------------------------------------- */
/*  Data                                        */
/* -------------------------------------------- */

/**
 * @typedef {object} ViewScene
 * @property {string} id
 * @property {string} name
 * @property {boolean} stage  Whether it is the stage scene.
 */

/**
 * @typedef {object} ViewStage
 * @property {string} path
 * @property {string} location        Location name from the file name.
 * @property {string|null} variant
 * @property {string|null} name       The stage name, if one is set.
 */

/**
 * @typedef {object} ViewCards
 * @property {{key: string, path: string, name: string, variant: string|null, anonymous?: true}[]} shown  In their
 *   order; `anonymous` while the card was shown with a name tag (the players did not see the name).
 * @property {string|null} speaker    Key of the card that speaks.
 * @property {{id: string, name: string}|null} dialog
 */

/**
 * @typedef {object} ViewHandout
 * @property {string} path
 * @property {string} name          The handout's name (from its file name).
 * @property {string|null} variant
 * @property {string|null} label    Its name for the players, if set.
 */

/**
 * @typedef {object} SessionView  What the players see.
 * @property {ViewScene|null} scene
 * @property {ViewStage|null} stage
 * @property {ViewCards} cards
 * @property {ViewHandout|null} [handout]  The handout shown to everyone.
 */

/**
 * @typedef {object} SessionLogData
 * @property {string|null} startedAt   ISO time of the first start.
 * @property {string|null} session     The session chosen at the first start (value of a tag "Session:…").
 * @property {{start: string, end: string|null}[]} segments  From each start to its stop; the last may be open.
 * @property {object[]} events         `{at, type, [type]: value}`, type one of VIEW_PARTS or "timing" (a player's
 *   load time, lib/player-timing.mjs).
 */

/** @returns {SessionLogData} */
export function emptySessionLog() {
  return {startedAt: null, session: null, segments: [], events: []};
}

/** @returns {ViewScene|null} */
function sanitizeScene(value) {
  if ( !isPlainObject(value) || !text(value.id) || !text(value.name) ) return null;
  return {id: value.id, name: value.name, stage: value.stage === true};
}

/** @returns {ViewStage|null} */
function sanitizeStage(value) {
  if ( !isPlainObject(value) || !text(value.path) || !text(value.location) ) return null;
  return {path: value.path, location: value.location, variant: text(value.variant), name: text(value.name)};
}

/** @returns {ViewCards} */
function sanitizeCards(value) {
  const source = isPlainObject(value) ? value : {};
  const shown = (Array.isArray(source.shown) ? source.shown : [])
    .filter(c => isPlainObject(c) && text(c.key) && text(c.path) && text(c.name))
    .slice(0, 50)
    .map(c => ({key: c.key, path: c.path, name: c.name, variant: text(c.variant),
      ...((c.anonymous === true) ? {anonymous: true} : {})}));
  const speaker = shown.some(c => c.key === source.speaker) ? source.speaker : null;
  const dialog = (isPlainObject(source.dialog) && text(source.dialog.id) && text(source.dialog.name))
    ? {id: source.dialog.id, name: source.dialog.name} : null;
  return {shown, speaker, dialog};
}

/** @returns {ViewHandout|null} */
function sanitizeHandout(value) {
  if ( !isPlainObject(value) || !text(value.path) || !text(value.name) ) return null;
  return {path: value.path, name: value.name, variant: text(value.variant), label: text(value.label)};
}

const SANITIZE_PART = {scene: sanitizeScene, stage: sanitizeStage, cards: sanitizeCards, handout: sanitizeHandout};

/**
 * Clean an event; null if it is none.
 * @param {unknown} event
 * @returns {object|null}
 */
export function sanitizeEvent(event) {
  if ( !isPlainObject(event) || !isTime(event.at) ) return null;
  if ( event.type === "timing" ) {
    const timing = sanitizeTiming(event.timing);
    return timing ? {at: event.at, type: "timing", timing} : null;
  }
  if ( !VIEW_PARTS.includes(event.type) ) return null;
  return {at: event.at, type: event.type, [event.type]: SANITIZE_PART[event.type](event[event.type])};
}

/**
 * Clean the data of a recording read from anywhere.
 * @param {unknown} data
 * @returns {SessionLogData}
 */
export function sanitizeSessionLog(data) {
  const source = isPlainObject(data) ? data : {};
  const segments = (Array.isArray(source.segments) ? source.segments : [])
    .filter(s => isPlainObject(s) && isTime(s.start))
    .map(s => ({start: s.start, end: isTime(s.end) ? s.end : null}));
  const events = limitTimingEvents((Array.isArray(source.events) ? source.events : []).map(sanitizeEvent)
    .filter(Boolean)).slice(-MAX_LOG_EVENTS);
  return {startedAt: isTime(source.startedAt) ? source.startedAt : (segments[0]?.start ?? null),
    session: text(source.session), segments, events};
}

/**
 * Whether a recording holds nothing.
 * @param {SessionLogData} data
 * @returns {boolean}
 */
export function isEmptySessionLog(data) {
  return !data.segments.length && !data.events.length;
}

/* -------------------------------------------- */
/*  Operations                                  */
/* -------------------------------------------- */

/**
 * Whether an operation on a recording has the right shape:
 * - `{op: "logStart", at, session}`: the first start (sets start and session) or a new segment;
 * - `{op: "logEvents", events}`: events appended;
 * - `{op: "logStop", at}`: the open segment ends.
 * @param {object} op
 * @returns {boolean}
 */
export function isSessionLogOperation(op) {
  switch ( op.op ) {
    case "logStart": return isTime(op.at) && ((op.session === null) || (op.session === undefined)
      || (typeof op.session === "string"));
    case "logEvents": return Array.isArray(op.events);
    case "logStop": return isTime(op.at);
    default: return false;
  }
}

/**
 * Apply one operation to a recording (a copy the caller may change).
 * @param {SessionLogData} data
 * @param {object} op
 */
export function applySessionLogOperation(data, op) {
  const open = data.segments.at(-1)?.end === null;
  switch ( op.op ) {
    case "logStart":
      if ( !data.startedAt ) {
        data.startedAt = op.at;
        data.session = text(op.session);
      }
      if ( !open ) data.segments.push({start: op.at, end: null});
      break;
    case "logEvents":
      data.events.push(...op.events.map(sanitizeEvent).filter(Boolean));
      data.events = limitTimingEvents(data.events);
      if ( data.events.length > MAX_LOG_EVENTS ) data.events.splice(0, data.events.length - MAX_LOG_EVENTS);
      break;
    case "logStop":
      if ( open ) data.segments.at(-1).end = op.at;
      break;
  }
}

/**
 * A copy of a recording whose lists can be changed.
 * @param {SessionLogData} data
 * @returns {SessionLogData}
 */
export function copySessionLog(data) {
  return {startedAt: data.startedAt, session: data.session, segments: data.segments.map(s => ({...s})),
    events: [...data.events]};
}

/**
 * Merge a queue of operations: consecutive appends become one. The order stays.
 * @param {object[]} ops  Valid operations.
 * @returns {object[]}
 */
export function compactSessionLogOperations(ops) {
  const result = [];
  for ( const op of ops ) {
    const last = result.at(-1);
    if ( (op.op === "logEvents") && (last?.op === "logEvents") ) result[result.length - 1] = {op: "logEvents",
      events: [...last.events, ...op.events]};
    else result.push(op);
  }
  return result;
}

/* -------------------------------------------- */
/*  Events                                      */
/* -------------------------------------------- */

const stable = value => JSON.stringify(value);

/**
 * The events for what changed between two views; for each part that differs. A part the previous view does not know
 * (undefined, or no previous view at all) is written; the handout only while one is shown (none is not news).
 * @param {Partial<SessionView>|null} previous
 * @param {SessionView} current
 * @param {string} at  ISO time.
 * @returns {object[]}
 */
export function viewEvents(previous, current, at) {
  const events = [];
  for ( const part of VIEW_PARTS ) {
    const value = SANITIZE_PART[part](current[part]);
    const known = previous && (previous[part] !== undefined);
    if ( known && (stable(SANITIZE_PART[part](previous[part])) === stable(value)) ) continue;
    if ( !known && (part === "handout") && !value ) continue;
    events.push({at, type: part, [part]: value});
  }
  return events;
}

/**
 * The view at the end of a recording, from its events; a part without an event stays undefined, so the next view
 * writes it.
 * @param {SessionLogData} data
 * @returns {Partial<SessionView>|null}  Null without events of the view (load times do not count).
 */
export function lastView(data) {
  if ( !data.events.length ) return null;
  const view = {scene: undefined, stage: undefined, cards: undefined, handout: undefined};
  let seen = false;
  for ( const event of data.events ) {
    if ( !VIEW_PARTS.includes(event.type) ) continue;
    view[event.type] = event[event.type];
    seen = true;
  }
  return seen ? view : null;
}

/* -------------------------------------------- */
/*  Summary and export                          */
/* -------------------------------------------- */

/**
 * @typedef {object} SessionLogSummary
 * @property {string|null} startedAt
 * @property {string|null} endedAt   End of the last segment, or the last event while it is open.
 * @property {boolean} open          The last segment has no end (running, or not stopped yet).
 * @property {number} duration       Recorded milliseconds: the segments, an open one up to its last event.
 * @property {number} events         What the players saw (the load times not counted).
 * @property {string|null} session
 */

/**
 * @param {SessionLogData} data
 * @returns {SessionLogSummary}
 */
export function logSummary(data) {
  const lastEvent = data.events.at(-1)?.at ?? null;
  let duration = 0;
  data.segments.forEach((segment, i) => {
    const isLast = i === data.segments.length - 1;
    const end = segment.end ?? (isLast ? (lastEvent ?? segment.start) : segment.start);
    duration += Math.max(0, Date.parse(end) - Date.parse(segment.start));
  });
  const last = data.segments.at(-1);
  return {startedAt: data.startedAt, endedAt: last?.end ?? lastEvent ?? last?.start ?? null, open: last?.end === null,
    duration, events: data.events.filter(e => e.type !== "timing").length, session: data.session};
}

/** Characters with a meaning in Markdown, escaped in names. */
const MARKDOWN_SPECIAL = /[\\`*_[\]<>#|]/g;

/**
 * A name for the export: Markdown characters escaped, line breaks and other control characters as spaces (they
 * would break a line of the timeline or a table row).
 * @param {string} value
 * @returns {string}
 */
export function escapeMarkdown(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(MARKDOWN_SPECIAL, char => `\\${char}`);
}

/**
 * @typedef {object} MarkdownTexts  Localized texts and formats of the export.
 * @property {(key: string, data?: object) => string} t  Texts: Title, TitleSession, Recorded, Scene, Stage, Cards,
 *   Dialog, NoCards, NoStage, Anonymous, Speaking, Paused, Resumed, Ended, Handout, HandoutClosed; for the load
 *   times TimingTitle, TimingIntro, TimingHidden, TimingPlayer, TimingKind, TimingCount, TimingMedian, TimingMax,
 *   TimingSlow, TimingCached, TimingCacheUnknown, KindStage, KindCard, KindHandout, SlowestTitle, TimingTime,
 *   TimingImage, TimingTotal, TimingNetwork, TimingWait, TimingLoad, JoinTitle, JoinCanvas, JoinReady,
 *   TimingBackground.
 * @property {(iso: string) => string} time   Time of day, e.g. "20:14".
 * @property {(iso: string) => string} date   Date, e.g. "28.11.2026".
 * @property {(ms: number) => string} duration
 * @property {(iso: string) => string} [clock]     Time of day with seconds, e.g. "20:14:05"; default `time`.
 * @property {(ms: number) => string} [seconds]    A load time, e.g. "0,6 s".
 * @property {(share: number) => string} [percent] A share of 0–1, e.g. "40 %".
 */

/** A card in the export: name, variant, whether it was anonymous and whether it speaks. */
function cardText(card, speaker, t) {
  const notes = [card.variant, card.anonymous ? t("Anonymous") : null, (card.key === speaker) ? t("Speaking") : null]
    .filter(Boolean);
  return escapeMarkdown(card.name) + (notes.length ? ` (${notes.map(escapeMarkdown).join(", ")})` : "");
}

/** The words of an event in the export. */
function eventText(event, t) {
  switch ( event.type ) {
    case "scene":
      return t("Scene", {name: event.scene ? escapeMarkdown(event.scene.name) : "–"});
    case "stage": {
      const stage = event.stage;
      if ( !stage ) return t("NoStage");
      const name = escapeMarkdown(stage.name ?? stage.location);
      return t("Stage", {name: stage.variant ? `${name} (${escapeMarkdown(stage.variant)})` : name});
    }
    case "cards": {
      const {shown, speaker, dialog} = event.cards;
      const list = shown.length ? shown.map(card => cardText(card, speaker, t)).join(", ") : t("NoCards");
      return dialog ? t("Dialog", {name: escapeMarkdown(dialog.name), cards: list}) : t("Cards", {cards: list});
    }
    case "handout": {
      const handout = event.handout;
      if ( !handout ) return t("HandoutClosed");
      const notes = [handout.variant, handout.label].filter(Boolean).map(escapeMarkdown);
      const name = escapeMarkdown(handout.name);
      return t("Handout", {name: notes.length ? `${name} (${notes.join(", ")})` : name});
    }
  }
  return "";
}

/** A row of a Markdown table. */
const tableRow = cells => `| ${cells.join(" | ")} |`;

/**
 * The section with the players' load times: a table per player and kind, the slowest measurements, the joins.
 * @param {import("./player-timing.mjs").TimingSummary} summary
 * @param {Required<MarkdownTexts>} texts
 * @returns {string[]}
 */
function timingLines(summary, {t, time, clock, seconds, percent}) {
  const kind = k => t(`Kind${k.charAt(0).toUpperCase()}${k.slice(1)}`);
  const sec = ms => ((ms === null) || (ms === undefined)) ? "–" : seconds(ms);
  const lines = ["", `## ${t("TimingTitle")}`, ""];
  lines.push([t("TimingIntro"), summary.hidden ? t("TimingHidden", {count: summary.hidden}) : null]
    .filter(Boolean).join(" "));
  if ( summary.rows.length ) {
    lines.push("", tableRow([t("TimingPlayer"), t("TimingKind"), t("TimingCount"), t("TimingMedian"), t("TimingMax"),
      t("TimingSlow"), t("TimingCached")]), "|---|---|---:|---:|---:|---:|---:|");
    for ( const row of summary.rows ) {
      lines.push(tableRow([escapeMarkdown(row.user), kind(row.kind), String(row.count), sec(row.median),
        sec(row.max), String(row.slow), (row.cached === null) ? "–" : percent(row.cached)]));
    }
    if ( summary.rows.some(row => row.cached === null) ) lines.push("", t("TimingCacheUnknown"));
  }
  if ( summary.slowest.length ) {
    lines.push("", `### ${t("SlowestTitle", {count: summary.slowest.length})}`, "",
      tableRow([t("TimingTime"), t("TimingPlayer"), t("TimingKind"), t("TimingImage"), t("TimingTotal"),
        t("TimingNetwork"), t("TimingWait"), t("TimingLoad")]), "|---|---|---|---|---:|---:|---:|---:|");
    for ( const item of summary.slowest ) {
      lines.push(tableRow([clock(item.at), escapeMarkdown(item.user), kind(item.kind), escapeMarkdown(item.name),
        sec(item.total), sec(item.network), item.wait ? sec(item.wait) : "–", sec(item.load)]));
    }
  }
  if ( summary.joins.length ) {
    lines.push("", `### ${t("JoinTitle")}`, "", tableRow([t("TimingPlayer"), t("TimingTime"), t("JoinCanvas"),
      t("JoinReady")]), "|---|---|---:|---:|");
    for ( const join of summary.joins ) {
      const user = escapeMarkdown(join.user) + (join.hidden ? ` (${t("TimingBackground")})` : "");
      lines.push(tableRow([user, time(join.at), sec(join.canvas), sec(join.ready)]));
    }
  }
  return lines;
}

/**
 * The recording as Markdown: a heading with session and date, when it was recorded, and a list of what the players
 * saw, one line per event with its time; pauses between segments as lines of their own. Below, if the recording has
 * any, the players' load times.
 * @param {SessionLogData} data
 * @param {MarkdownTexts} texts
 * @returns {string}
 */
export function logMarkdown(data, {t, time, date, duration, clock=time, seconds=ms => `${(ms / 1000).toFixed(1)} s`,
  percent=share => `${Math.round(share * 100)} %`}) {
  const summary = logSummary(data);
  const start = summary.startedAt;
  const day = start ? date(start) : "";
  const title = data.session ? t("TitleSession", {session: escapeMarkdown(data.session), date: day})
    : t("Title", {date: day});
  const lines = [`# ${title}`, ""];
  if ( start ) {
    lines.push(t("Recorded", {from: time(start), to: summary.endedAt ? time(summary.endedAt) : "…",
      duration: duration(summary.duration)}), "");
  }
  // Events and the ends and starts of segments, in time order; at the same time an end comes before the events.
  const marks = [];
  data.segments.forEach((segment, i) => {
    if ( i > 0 ) marks.push({at: segment.start, order: 1, text: t("Resumed")});
    if ( segment.end ) marks.push({at: segment.end, order: 0,
      text: t((i === data.segments.length - 1) ? "Ended" : "Paused")});
  });
  const items = [
    ...marks,
    ...data.events.filter(event => VIEW_PARTS.includes(event.type))
      .map(event => ({at: event.at, order: 2, text: eventText(event, t)}))
  ].map((item, i) => ({...item, i}));
  items.sort((a, b) => (Date.parse(a.at) - Date.parse(b.at)) || (a.order - b.order) || (a.i - b.i));
  for ( const item of items ) lines.push(`- ${time(item.at)} · ${item.text}`);
  const timings = timingSummary(data.events);
  if ( timings ) lines.push(...timingLines(timings, {t, time, clock, seconds, percent}));
  return `${lines.join("\n")}\n`;
}

/**
 * The recording as JSON for the download.
 * @param {string} name
 * @param {SessionLogData} data
 * @param {string} world
 * @returns {string}
 */
export function logJSON(name, data, world) {
  return `${JSON.stringify({format: "stagecraft-session-log", version: 1, world, name, ...data}, null, 2)}\n`;
}
