/**
 * The session log in the interface (GM only): the record button's action (start, or stop and offer the download),
 * the downloads as Markdown or JSON, and the window "Session logs" in the module settings, which lists the recordings
 * at the GM data's place, newest first, each with both downloads. Foundry cannot delete files, so the list has no
 * delete.
 */
import { MODULE_ID } from "../constants.mjs";
import { listGMDataFiles, readGMDataFile } from "../gm-data.mjs";
import { RECORDING_HOOK, getRecording, startRecording, stopRecording } from "../session-log.mjs";
import { SESSION_LOG_KIND, logJSON, logMarkdown, logSummary } from "../lib/session-log.mjs";
import { notifyError } from "../notify.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** @param {string} iso */
const time = iso => new Date(iso).toLocaleTimeString(game.i18n.lang, {hour: "2-digit", minute: "2-digit"});

/** @param {string} iso  Time of day with seconds, for the slowest load times. */
const clock = iso => new Date(iso).toLocaleTimeString(game.i18n.lang, {hour: "2-digit", minute: "2-digit",
  second: "2-digit"});

/** @param {number} ms  A load time in seconds with one decimal, "0,6 s". */
const seconds = ms => `${new Intl.NumberFormat(game.i18n.lang, {minimumFractionDigits: 1, maximumFractionDigits: 1})
  .format(ms / 1000)} s`;

/** @param {number} share  0–1 as a whole percentage. */
const percent = share => new Intl.NumberFormat(game.i18n.lang, {style: "percent", maximumFractionDigits: 0})
  .format(share);

/** @param {string} iso */
const date = iso => new Date(iso).toLocaleDateString(game.i18n.lang, {year: "numeric", month: "2-digit",
  day: "2-digit"});

/**
 * A duration in words: "2 h 51 min", "12 min", "< 1 min".
 * @param {number} ms
 */
function duration(ms) {
  const minutes = Math.floor(ms / 60000);
  if ( minutes < 1 ) return game.i18n.localize("STAGECRAFT.SessionLog.DurationShort");
  const hours = Math.floor(minutes / 60);
  return hours ? game.i18n.format("STAGECRAFT.SessionLog.DurationHours", {hours, minutes: minutes % 60})
    : game.i18n.format("STAGECRAFT.SessionLog.DurationMinutes", {minutes});
}

/**
 * The texts of a recording in a line: date, times, session, duration, number of events.
 * @param {import("../lib/session-log.mjs").SessionLogData} data
 */
export function describeLog(data) {
  const summary = logSummary(data);
  const start = summary.startedAt;
  return {
    date: start ? date(start) : "–",
    times: start ? `${time(start)}–${summary.endedAt ? time(summary.endedAt) : "…"}` : "",
    session: summary.session ?? "",
    duration: duration(summary.duration),
    events: game.i18n.format("STAGECRAFT.SessionLog.Events", {count: summary.events}),
    open: summary.open
  };
}

/**
 * Download a recording.
 * @param {string} name
 * @param {import("../lib/session-log.mjs").SessionLogData} data
 * @param {"markdown"|"json"} format
 */
export function downloadLog(name, data, format) {
  if ( format === "json" ) {
    foundry.utils.saveDataToFile(logJSON(name, data, game.world.id), "application/json", `${name}.json`);
    return;
  }
  const t = (key, values) => game.i18n.format(`STAGECRAFT.SessionLog.Markdown.${key}`, values ?? {});
  foundry.utils.saveDataToFile(logMarkdown(data, {t, time, date, duration, clock, seconds,
    percent}), "text/markdown", `${name}.md`);
}

/**
 * Read a recording by its name (the opened one with unsaved events, else the stored file).
 * @param {string} name
 * @returns {Promise<object|null>}
 */
export async function readLog(name) {
  const file = (await listGMDataFiles(SESSION_LOG_KIND)).find(f => f.name === name) ?? {name, url: null};
  return readGMDataFile(SESSION_LOG_KIND, file);
}

/**
 * After a stop: offer the recording as Markdown or JSON.
 * @param {string} name
 */
export async function offerDownload(name) {
  const data = await readLog(name);
  if ( !data ) return;
  const d = describeLog(data);
  const esc = foundry.utils.escapeHTML;
  const summary = [d.session && game.i18n.format("STAGECRAFT.SessionLog.SessionValue", {session: d.session}),
    `${d.date}, ${d.times}`, d.duration, d.events].filter(Boolean).map(esc).join(" · ");
  const format = await DialogV2.wait({
    id: `${MODULE_ID}-session-log-download`,
    classes: [MODULE_ID, "session-log-download"],
    window: {title: "STAGECRAFT.SessionLog.Stopped", icon: "fa-solid fa-circle"},
    content: `<p>${summary}</p><p>${esc(game.i18n.localize("STAGECRAFT.SessionLog.DownloadPrompt"))}</p>`,
    buttons: [
      {action: "markdown", label: "STAGECRAFT.SessionLog.Markdown.Label", icon: "fa-solid fa-file-lines", default: true},
      {action: "json", label: "STAGECRAFT.SessionLog.JSON", icon: "fa-solid fa-file-code"},
      {action: "later", label: "STAGECRAFT.SessionLog.Later", icon: "fa-solid fa-xmark"}
    ],
    rejectClose: false
  });
  if ( (format === "markdown") || (format === "json") ) downloadLog(name, data, format);
}

/**
 * The record button: start, or stop and offer the download.
 * @returns {Promise<void>}
 */
export async function toggleRecording() {
  try {
    if ( getRecording().running ) {
      const name = await stopRecording();
      if ( name ) await offerDownload(name);
    }
    else await startRecording();
  } catch ( err ) {
    notifyError(err);
  }
}

/**
 * Mark a record button: pressed and red while recording; the tooltip says what a click does. Hidden while the
 * setting is off.
 * @param {HTMLElement|null} button
 */
export function markRecordButton(button) {
  if ( !button ) return;
  const {enabled, running} = getRecording();
  button.hidden = !enabled;
  button.setAttribute("aria-pressed", String(running));
  button.dataset.tooltipText = game.i18n.localize(running ? "STAGECRAFT.SessionLog.Stop" : "STAGECRAFT.SessionLog.Start");
  if ( game.tooltip.element === button ) game.tooltip.activate(button);
}

/** The window "Session logs": the recordings with their downloads. */
export class SessionLogList extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-session-logs`,
    classes: [MODULE_ID, "session-logs"],
    window: {title: "STAGECRAFT.SessionLog.ListTitle", icon: "fa-solid fa-circle", resizable: true},
    position: {width: 620, height: 460},
    actions: {
      download: SessionLogList.#onDownload
    }
  };

  /** @override */
  static PARTS = {
    list: {template: `modules/${MODULE_ID}/templates/session-logs.hbs`, scrollable: [".session-logs-list"]}
  };

  /** Hook id of the recording hook, removed on close. */
  #hookId = null;

  /** @override */
  async _prepareContext(options) {
    let files = [];
    let error = null;
    try {
      files = await listGMDataFiles(SESSION_LOG_KIND);
    } catch ( err ) {
      error = String(err?.message ?? err);
    }
    const running = getRecording();
    const logs = (await Promise.all(files.map(async file => {
      const data = await readGMDataFile(SESSION_LOG_KIND, file);
      if ( !data ) return {name: file.name, unreadable: true};
      return {name: file.name, ...describeLog(data), running: running.running && (running.name === file.name)};
    })));
    return {
      logs,
      error: error ? game.i18n.format("STAGECRAFT.SessionLog.ListError", {error}) : null,
      empty: !logs.length && !error,
      hint: game.i18n.localize("STAGECRAFT.SessionLog.ListHint")
    };
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.#hookId = Hooks.on(RECORDING_HOOK, () => this.render());
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    Hooks.off(RECORDING_HOOK, this.#hookId);
  }

  /**
   * A download button of a recording.
   * @this {SessionLogList}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onDownload(event, target) {
    const name = target.closest("[data-name]")?.dataset.name;
    const data = name ? await readLog(name) : null;
    if ( !data ) {
      ui.notifications.error(game.i18n.localize("STAGECRAFT.SessionLog.Unreadable"));
      return;
    }
    downloadLog(name, data, target.dataset.format);
  }
}
