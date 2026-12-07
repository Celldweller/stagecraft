/**
 * The handout shown to everyone: an HTML layer above the canvas and the cards, below Foundry's UI (or above it with
 * the size "full"), on every scene. Only the GM shows and takes it away; the players see the same and operate
 * nothing.
 *
 * - State: world setting "shownHandout" (`{key, path, frame, label}` or empty, lib/handouts.mjs). Only GMs write it;
 *   Foundry sends every change to all clients, and a player who connects later reads it on `ready`. No socket needed.
 *   The GM decides `frame` when showing (handout-frame.mjs: tags, transparent edge) and adds the handout's name for the
 *   players (`label`, GM data "handout-names"); the file name never reaches the players' page except in the image URL.
 * - Frame (setting "handoutFrame"): a nine-part border around the handout, drawn from custom properties on the layer
 *   (handout-frame.mjs). A handout with a frame appears only once the frame image is decoded too.
 * - Each client shows a handout once its own copy of the image is decoded; a new one replaces the old one only then.
 *   How it appears and leaves follows the setting "handoutOpening" (fade, approach, lay), how one replaces another
 *   the setting "handoutSwitch" (crossfade, sequence, adapt: the frame glides to the new format while the image
 *   fades over). A variant of the same handout fades over in place. With reduced motion every change is a short
 *   fade (styles/stagecraft.css).
 * - Size (setting "handoutSize"): the free area between Foundry's UI (ui-insets.mjs; for the GM also above the
 *   session strip), or the whole window above the UI with a narrow margin.
 * - The shown cards (setting "handoutCards"): dimmed behind the handout, hidden while it is open, or above the dim
 *   with the handout beside them (attribute data-handout on the card layer; a centred row counts as dimmed).
 * - Section for everyone (setting "handoutZoom"): the GM zooms with the wheel around the pointer (with the client
 *   setting "handoutZoomShift" only while Shift is held, which is followed only while a handout is shown) and moves
 *   the image by dragging; a double click or "Whole handout" in the menu goes back. The GM sees his section at once;
 *   it is stored in "shownHandout" (`view`) only after a pause of SAVE_VIEW_MS without movement, so not every
 *   movement writes a world setting. The players glide there (styles/stagecraft.css), with reduced motion they jump;
 *   a player who connects later sees the section at once. A new handout and a variant start with the whole image.
 *   While the section moves, Foundry's canvas behind the dim does not draw (holdCanvas).
 * - Label: the name for the players stands above the handout as a title, for everyone; the area keeps room for it
 *   while there is one. It changes with the handout (a new label fades over the old one), and a renamed handout takes
 *   the new label at once. The title is hidden from assistive technology, because the image is labelled with the same
 *   name.
 * - Sidebar (setting "collapseSidebarOnHandouts", sidebar-collapse.mjs): when a handout opens, the sidebar collapses
 *   first and the handout appears once it is gone, so it takes its place in the free area only once.
 * - Players: no pointer events; the image is labelled with the name for the players (or "Handout") for assistive
 *   technology. The GM: a menu at the top of the handout once the pointer has rested on it for half a second, with
 *   "Whole handout" (while the section for everyone is on) and "Close handout".
 */
import { MODULE_ID } from "./constants.mjs";
import { getSetting, setSetting } from "./settings.mjs";
import {
  DEFAULT_HANDOUT_CARD_MODE, DEFAULT_HANDOUT_OPENING, DEFAULT_HANDOUT_SIZE, DEFAULT_HANDOUT_SWITCH,
  HANDOUT_CARD_MODES, HANDOUT_OPENINGS, HANDOUT_SIZES, HANDOUT_SWITCHES, choiceOr, handoutChange,
  normalizeHandoutLabel, panHandoutView, sameHandoutView, sanitizeShownHandout, toggleHandout, zoomHandoutView
} from "./lib/handouts.mjs";
import { CARDS_HOOK, CARD_LAYOUT_HOOK } from "./card-layer.mjs";
import { STAGE_SCENE_HOOK } from "./stage-scene.mjs";
import { changeGMData, getGMData } from "./gm-data.mjs";
import { applyFrameProperties, frameImageReady, getHandoutFrame, handoutGetsFrame } from "./handout-frame.mjs";
import { keepOnCommonDisplay } from "./common-display.mjs";
import { watchUiInsets } from "./ui-insets.mjs";
import { collapseBeforeHandout, collapseSidebar } from "./sidebar-collapse.mjs";
import { notifyError } from "./notify.mjs";
import { finishTiming, startTiming } from "./player-timing.mjs";

/** Hook fired after the shown handout changed: `(state|null)`. */
export const HANDOUT_HOOK = `${MODULE_ID}.shownHandoutUpdated`;

/** Hook fired after the names of the handouts for the players changed (GM data). */
export const HANDOUT_NAMES_HOOK = `${MODULE_ID}.handoutNamesUpdated`;

const LAYER_ID = `${MODULE_ID}-handout`;
const CARD_LAYER_ID = `${MODULE_ID}-cards`;

/** Durations in ms, the same as in the stylesheet (.handout-layer). */
const TIMES = Object.freeze({enter: 400, move: 500, leave: 280, lay: 180, reduced: 150});

/** The GM's section is stored after this pause without movement. */
const SAVE_VIEW_MS = 300;

/** Zoom per pixel of wheel movement (exponential, so in and out feel the same). */
const WHEEL_ZOOM = 0.0025;

/** After the section stopped moving, the canvas waits this long before it draws again (bridges short pauses). */
const CANVAS_REST_MS = 250;

/** Failsafe for a leaving frame, in case its transition never ends. */
const REMOVE_AFTER_MS = 1500;

/** @type {import("./lib/handouts.mjs").ShownHandout|null|undefined} */
let cache;

/** @returns {import("./lib/handouts.mjs").ShownHandout|null}  The handout shown to everyone. */
export function getShownHandout() {
  if ( cache === undefined ) cache = sanitizeShownHandout(getSetting("shownHandout"));
  return cache;
}

/**
 * Store a new state. GM only.
 * @param {import("./lib/handouts.mjs").ShownHandout|null} state
 */
async function store(state) {
  if ( !game.user.isGM ) throw new Error(game.i18n.localize("STAGECRAFT.Errors.GMOnly"));
  // With the GM's server time: players measure their load time from it while a session log records.
  await setSetting("shownHandout", state ? {...state, at: game.time.serverTime} : {});
}

/**
 * A handout as the players get it: with the frame decision and its name for the players. GM only.
 * @param {{key: string, path: string}} handout
 * @returns {Promise<import("./lib/handouts.mjs").ShownHandout>}
 */
async function describe(handout) {
  const state = sanitizeShownHandout(handout);
  if ( !state ) throw new Error(game.i18n.localize("STAGECRAFT.HandoutLayer.Invalid"));
  return {...state, frame: await handoutGetsFrame(state.path), label: getHandoutNames()[state.key] ?? ""};
}

/**
 * Show a handout to everyone, or take it away if exactly this one is shown. Another one, or another variant of the
 * shown one, replaces it. GM only.
 * @param {{key: string, path: string}} handout
 */
export async function toggleShownHandout(handout) {
  const shown = getShownHandout();
  if ( shown && (shown.key === handout.key) && (shown.path === handout.path) ) return store(null);
  await store(toggleHandout(shown, await describe(handout)));
}

/**
 * Show a handout to everyone (replacing the shown one). GM only.
 * @param {{key: string, path: string}} handout
 */
export async function showHandout(handout) {
  await store(await describe(handout));
}

/** @returns {Record<string, string>}  Names of the handouts for the players, by location key. GM only. */
export function getHandoutNames() {
  return getGMData("handout-names").names;
}

/**
 * Set the name for the players of one or more handouts; empty removes it. The shown handout takes it at once. GM only.
 * @param {string|string[]} keys  Location keys.
 * @param {string} value
 */
export async function setHandoutName(keys, value) {
  const name = normalizeHandoutLabel(value);
  const list = [keys].flat();
  await changeGMData("handout-names", [{op: "names", changes: Object.fromEntries(list.map(k => [k, name || null]))}]);
  const shown = getShownHandout();
  if ( shown && list.includes(shown.key) && (shown.label !== name) ) await store({...shown, label: name});
}

/** Take the shown handout away. GM only. */
export async function closeHandout() {
  if ( getShownHandout() ) await store(null);
}

/* -------------------------------------------- */
/*  Section for everyone                        */
/* -------------------------------------------- */

/** @returns {boolean}  Whether the section for everyone is on. */
function zoomEnabled() {
  return getSetting("handoutZoom") !== false;
}

/**
 * The GM's own section while he zooms or moves (shown at once, stored after a pause); undefined while it follows the
 * stored one.
 * @type {import("./lib/handouts.mjs").HandoutView|null|undefined}
 */
let localView;

/** Timer of the pending save of the GM's section. */
let saveTimer = 0;

/** Counts the GM's movements, so a save that finishes after a newer movement keeps the local section. */
let movements = 0;

/** @returns {import("./lib/handouts.mjs").HandoutView|null}  The section this client shows. */
function shownView() {
  if ( !zoomEnabled() ) return null;
  return (localView !== undefined) ? localView : (getShownHandout()?.view ?? null);
}

/** Forget the GM's own section (another handout, closed, section switched off). */
function dropLocalView() {
  clearTimeout(saveTimer);
  localView = undefined;
}

/**
 * Show a section on a frame: the image scaled and moved inside its view.
 * @param {HTMLElement|null} frame
 * @param {import("./lib/handouts.mjs").HandoutView|null} view
 */
function applyView(frame, view) {
  const zoom = frame?.querySelector(".handout-zoom");
  if ( !zoom ) return;
  const transform = view
    ? `scale(${view.scale}) translate(${(0.5 - view.x) * 100}%, ${(0.5 - view.y) * 100}%)` : "";
  const changed = zoom.style.transform !== transform;
  zoom.style.transform = transform;
  frame.classList.toggle("zoomed", Boolean(view));
  if ( changed && zoom.isConnected ) holdCanvas(zoom);
}

/** Whether this module stopped the canvas's ticker; the number of the latest movement that holds it. */
let canvasHeld = false;
let holds = 0;

/**
 * While the section moves, Foundry's canvas behind the dim does not draw. Drawing it every frame held a large window
 * at about 30 frames per second, and the moving handout stuttered; without it the section moves at the screen's full
 * rate. The canvas draws again CANVAS_REST_MS after the section's last transition has ended (a newer movement takes
 * over). Only a running ticker is stopped, and only one stopped here is started again. Without a transition (reduced
 * motion) the section jumps and the canvas keeps drawing.
 * @param {HTMLElement} zoom  The section's element, its transform just set.
 */
function holdCanvas(zoom) {
  const ticker = canvas?.app?.ticker;
  const moving = zoom.getAnimations().filter(a => a.transitionProperty === "transform");
  if ( !ticker || !moving.length ) return;
  if ( !canvasHeld ) {
    if ( !ticker.started ) return;
    ticker.stop();
    canvasHeld = true;
  }
  const mine = ++holds;
  Promise.allSettled(moving.map(a => a.finished))
    .then(() => new Promise(resolve => setTimeout(resolve, CANVAS_REST_MS)))
    .then(() => {
      if ( (mine !== holds) || !canvasHeld ) return;
      canvasHeld = false;
      ticker.start();
    });
}

/**
 * The GM moved the section: show it at once, store it after a pause.
 * @param {import("./lib/handouts.mjs").HandoutView|null} view
 */
function setLocalView(view) {
  const shown = getShownHandout();
  if ( !shown || !zoomEnabled() ) return;
  localView = view;
  applyView(currentFrame(), view);
  const mine = ++movements;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const current = getShownHandout();
    if ( !current || (current.key !== shown.key) || (current.path !== shown.path) ) return;
    try {
      if ( !sameHandoutView(current.view, view) ) await store({...current, view});
    } catch ( err ) {
      notifyError(err);
    }
    if ( mine === movements ) localView = undefined;
  }, SAVE_VIEW_MS);
}

/**
 * The GM zooms around the pointer; with the setting "handoutZoomShift" only while Shift is held. macOS turns Shift with
 * a mouse wheel into horizontal scrolling (deltaX, deltaY 0), so with Shift the horizontal movement counts as well.
 * @param {WheelEvent} event
 */
function onWheel(event) {
  const view = event.target.closest?.(".handout-frame.in:not(.out) .handout-view");
  if ( !view || !zoomEnabled() ) return;
  if ( getSetting("handoutZoomShift") && !event.shiftKey ) return;
  const delta = (event.shiftKey && !event.deltaY) ? event.deltaX : event.deltaY;
  event.preventDefault();
  const rect = view.getBoundingClientRect();
  const px = ((event.clientX - rect.left) / rect.width) - 0.5;
  const py = ((event.clientY - rect.top) / rect.height) - 0.5;
  setLocalView(zoomHandoutView(shownView(), px, py, Math.exp(-delta * WHEEL_ZOOM)));
}

/** @param {PointerEvent} event  The GM drags the section. */
function onPointerDown(event) {
  const view = event.target.closest?.(".handout-frame.in:not(.out) .handout-view");
  if ( !view || (event.button !== 0) || !zoomEnabled() || !shownView() ) return;
  event.preventDefault();
  const frame = view.closest(".handout-frame");
  const rect = view.getBoundingClientRect();
  const start = {x: event.clientX, y: event.clientY, view: shownView()};
  view.setPointerCapture(event.pointerId);
  frame.classList.add("dragging");
  const move = moveEvent => setLocalView(panHandoutView(start.view, (moveEvent.clientX - start.x) / rect.width,
    (moveEvent.clientY - start.y) / rect.height));
  const end = () => {
    frame.classList.remove("dragging");
    view.removeEventListener("pointermove", move);
    view.removeEventListener("pointerup", end);
    view.removeEventListener("pointercancel", end);
  };
  view.addEventListener("pointermove", move);
  view.addEventListener("pointerup", end);
  view.addEventListener("pointercancel", end);
}

/** @param {MouseEvent} event  A double click on the handout: the whole handout again. */
function onDoubleClick(event) {
  if ( !event.target.closest?.(".handout-frame.in:not(.out) .handout-view") || !zoomEnabled() ) return;
  setLocalView(null);
}

/** Setting onChange (all clients): forget the cached state, redraw, tell the UI. */
export function onShownHandoutChanged() {
  cache = undefined;
  renderHandout();
  Hooks.callAll(HANDOUT_HOOK, getShownHandout());
}

/** Setting onChange (all clients): apply the size, the card mode, the transitions, the frame and the section. */
export function onHandoutLayoutChanged() {
  if ( !zoomEnabled() ) dropLocalView();
  markLayer();
  applyView(currentFrame(), shownView());
}

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

const size = () => choiceOr(getSetting("handoutSize"), HANDOUT_SIZES, DEFAULT_HANDOUT_SIZE);
const opening = () => choiceOr(getSetting("handoutOpening"), HANDOUT_OPENINGS, DEFAULT_HANDOUT_OPENING);
const switching = () => choiceOr(getSetting("handoutSwitch"), HANDOUT_SWITCHES, DEFAULT_HANDOUT_SWITCH);
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The card mode in force: a centred row has no room beside the handout, so "above" counts as dimmed there.
 * @returns {"dim"|"hide"|"above"}
 */
function cardMode() {
  const mode = choiceOr(getSetting("handoutCards"), HANDOUT_CARD_MODES, DEFAULT_HANDOUT_CARD_MODE);
  const position = document.getElementById(CARD_LAYER_ID)?.dataset.position;
  return ((mode === "above") && (position === "center")) ? "dim" : mode;
}

/* -------------------------------------------- */
/*  The layer                                   */
/* -------------------------------------------- */

/** @returns {HTMLElement}  The layer, created right after the card layer on first use. */
function layer() {
  let element = document.getElementById(LAYER_ID);
  if ( element ) return element;
  element = document.createElement("div");
  element.id = LAYER_ID;
  element.className = `${MODULE_ID} handout-layer`;
  keepOnCommonDisplay(element, "block");
  const dim = document.createElement("div");
  dim.className = "handout-dim";
  const area = document.createElement("div");
  area.className = "handout-area";
  // The label above the handout, at the top of the area (styles/stagecraft.css).
  const title = document.createElement("div");
  title.className = "handout-title";
  title.setAttribute("aria-hidden", "true");
  const text = document.createElement("span");
  text.className = "handout-title-text";
  title.append(text);
  area.append(title);
  element.append(dim, area);
  if ( game.user.isGM ) {
    element.classList.add("gm");
    element.addEventListener("click", onLayerClick);
    element.addEventListener("wheel", onWheel, {passive: false});
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("dblclick", onDoubleClick);
  }
  // After the card layer (same stacking level), so the handout and its dim lie over the cards. Without a canvas
  // (disabled in the client settings) the layer goes into the body on its own.
  const anchor = document.getElementById(CARD_LAYER_ID) ?? document.getElementById(`${MODULE_ID}-stage-hold`)
    ?? document.getElementById("board");
  if ( anchor ) anchor.after(element);
  else document.body.append(element);
  return element;
}

/** Listeners that follow Shift for the zoom cursor; null while none are attached. */
let shiftWatch = null;

/**
 * Follow Shift for the zoom cursor with "Zoom only with Shift" (class "shift-held", styles/stagecraft.css), but only
 * while a GM sees a handout he can zoom; otherwise no listener is attached. Keys in the capture phase, so Foundry's
 * keyboard handling cannot hide them; the pointer brings Shift held before the window had the focus.
 * @param {HTMLElement} root  The layer.
 * @param {boolean} shown     Whether a handout is shown.
 */
function watchShift(root, shown) {
  const wanted = game.user.isGM && shown && zoomEnabled() && Boolean(getSetting("handoutZoomShift"));
  if ( wanted === Boolean(shiftWatch) ) return;
  if ( !wanted ) {
    shiftWatch.abort();
    shiftWatch = null;
    root.classList.remove("shift-held");
    return;
  }
  shiftWatch = new AbortController();
  const {signal} = shiftWatch;
  const onKey = event => {
    if ( event.key === "Shift" ) root.classList.toggle("shift-held", event.type === "keydown");
  };
  window.addEventListener("keydown", onKey, {capture: true, signal});
  window.addEventListener("keyup", onKey, {capture: true, signal});
  window.addEventListener("blur", () => root.classList.remove("shift-held"), {signal});
  root.addEventListener("pointermove", event => root.classList.toggle("shift-held", event.shiftKey), {signal});
}

/**
 * A GM's click in the layer: only the menu does something.
 * @param {PointerEvent} event
 */
function onLayerClick(event) {
  const item = event.target.closest(".handout-menu button[data-menu]");
  if ( !item ) return;
  event.preventDefault();
  if ( item.dataset.menu === "close" ) closeHandout().catch(err => notifyError(err));
  else if ( item.dataset.menu === "whole" ) setLocalView(null);
}

/**
 * Size, transitions, card mode and frame on the layer, and the card mode on the card layer while a handout is shown.
 */
function markLayer() {
  const root = layer();
  applyFrameProperties(root, getHandoutFrame());
  root.dataset.size = size();
  root.dataset.opening = opening();
  root.dataset.switch = switching();
  root.dataset.zoom = !zoomEnabled() ? "off" : (getSetting("handoutZoomShift") ? "shift" : "on");
  const cards = document.getElementById(CARD_LAYER_ID);
  const shown = Boolean(getShownHandout());
  const mode = cardMode();
  root.dataset.cards = mode;
  watchShift(root, shown);
  if ( cards ) {
    if ( shown ) {
      cards.dataset.handout = mode;
      cards.dataset.handoutSize = root.dataset.size;
    } else {
      delete cards.dataset.handout;
      delete cards.dataset.handoutSize;
    }
  }
  measureCards();
}

/**
 * With the cards above the dim: the room their row or column takes, so the handout keeps clear of it.
 * Custom properties --handout-cards-top, -bottom, -left and -right on the layer (0 when not needed).
 */
function measureCards() {
  const root = document.getElementById(LAYER_ID);
  if ( !root ) return;
  const cards = document.getElementById(CARD_LAYER_ID);
  const values = {top: 0, bottom: 0, left: 0, right: 0};
  const visible = cards && !cards.classList.contains("off-stage") && cards.querySelector(".card-layer-card");
  if ( (root.dataset.cards === "above") && visible ) {
    const rect = cards.getBoundingClientRect();
    switch ( cards.dataset.position ) {
      case "top": values.top = rect.bottom; break;
      case "bottom": values.bottom = window.innerHeight - rect.top; break;
      case "left": values.left = rect.right; break;
      case "right": values.right = window.innerWidth - rect.left; break;
    }
  }
  for ( const [side, value] of Object.entries(values) ) {
    root.style.setProperty(`--handout-cards-${side}`, `${Math.max(0, Math.round(value))}px`);
  }
}

/* -------------------------------------------- */
/*  Drawing                                     */
/* -------------------------------------------- */

/** What this client shows, or is about to show once decoded. */
let drawn = null;

/** Every change gets a number; an older one still waiting for its image gives up. */
let token = 0;

/** Pending swap of the title's text while it fades out. */
let titleTimer = null;

/**
 * The label above the handout. While a title is on show, a new one fades over it; otherwise it is set at once (it
 * comes with the handout). An empty label hides the title and gives its room back to the handout.
 * @param {string} label
 */
function showTitle(label) {
  const root = layer();
  const title = root.querySelector(".handout-title");
  const text = title?.querySelector(".handout-title-text");
  if ( !text ) return;
  const visible = root.classList.contains("shown") && root.hasAttribute("data-titled");
  root.toggleAttribute("data-titled", Boolean(label));
  clearTimeout(titleTimer);
  if ( !label || (text.textContent === label) ) {
    title.classList.remove("changing");
    return;
  }
  if ( !visible || !text.textContent ) {
    title.classList.remove("changing");
    text.textContent = label;
    return;
  }
  title.classList.add("changing");
  titleTimer = setTimeout(() => {
    text.textContent = label;
    title.classList.remove("changing");
  }, reducedMotion() ? TIMES.reduced : TIMES.leave);
}

/** @returns {HTMLElement|null}  The frame on show (or entering), not one that leaves. */
function currentFrame() {
  return layer().querySelector(".handout-frame:not(.out)");
}

/**
 * The label of the image for assistive technology: the name for the players, else "Handout".
 * @param {import("./lib/handouts.mjs").ShownHandout} state
 */
function imageLabel(state) {
  return state.label || game.i18n.localize("STAGECRAFT.HandoutLayer.Label");
}

/** @param {import("./lib/handouts.mjs").ShownHandout} state  Whether its frame is drawn. */
function framed(state) {
  return state.frame && Boolean(getHandoutFrame());
}

/**
 * Load and decode a handout's image, and its frame image if it gets the frame.
 * @param {import("./lib/handouts.mjs").ShownHandout} state
 * @returns {Promise<{image: HTMLImageElement, framed: boolean}>}
 */
async function loadImage(state) {
  const image = new Image();
  image.className = "handout-image";
  image.alt = imageLabel(state);
  image.draggable = false;
  image.src = state.path;
  const [, frameReady] = await Promise.all([image.decode(), framed(state) ? frameImageReady(getHandoutFrame())
    : false]);
  return {image, framed: frameReady};
}

/** @param {HTMLImageElement} image */
const ratioOf = image => (image.naturalWidth && image.naturalHeight) ? (image.naturalWidth / image.naturalHeight) : 1;

/**
 * A frame for a decoded image, not yet visible.
 * @param {HTMLImageElement} image
 * @param {import("./lib/handouts.mjs").ShownHandout} state
 * @param {boolean} withFrame  Whether the handout frame is drawn around it.
 */
function createFrame(image, state, withFrame) {
  const frame = document.createElement("figure");
  frame.className = "handout-frame";
  frame.classList.toggle("framed", withFrame);
  frame.dataset.key = state.key;
  frame.dataset.path = state.path;
  frame.style.setProperty("--stagecraft-handout-ratio", String(ratioOf(image)));
  const view = document.createElement("div");
  view.className = "handout-view";
  // The section: the image scaled and moved inside the view.
  const zoom = document.createElement("div");
  zoom.className = "handout-zoom";
  zoom.append(image);
  view.append(zoom);
  frame.append(view);
  applyView(frame, zoomEnabled() ? state.view : null);
  if ( game.user.isGM ) frame.append(createMenu());
  return frame;
}

/** The GM's menu on the handout (mouse only; the browser, the controls and a key offer the same). */
function createMenu() {
  const menu = document.createElement("div");
  menu.className = "handout-menu";
  for ( const [action, iconClass, text] of [["whole", "fa-solid fa-expand", "STAGECRAFT.HandoutLayer.Whole"],
    ["close", "fa-solid fa-xmark", "STAGECRAFT.HandoutLayer.Close"]] ) {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.dataset.menu = action;
    const icon = document.createElement("i");
    icon.className = iconClass;
    icon.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = game.i18n.localize(text);
    button.append(icon, label);
    menu.append(button);
  }
  return menu;
}

/**
 * Bring a new frame in, from its starting state (styled first, so its entrance runs).
 * @param {HTMLElement} frame
 * @param {{plain?: boolean}} [options]  Plain: fade only, whatever the opening (cross-fade).
 */
function enter(frame, {plain=false} = {}) {
  frame.classList.toggle("plain", plain);
  layer().querySelector(".handout-area").append(frame);
  getComputedStyle(frame).opacity;
  frame.classList.add("in");
}

/**
 * Let a frame leave and remove it once it is gone.
 * @param {HTMLElement|null} frame
 * @param {{plain?: boolean}} [options]  Plain: fade only (cross-fade).
 */
function leave(frame, {plain=false} = {}) {
  if ( !frame ) return;
  frame.classList.toggle("plain", plain);
  frame.classList.add("out");
  frame.classList.remove("in");
  let done = false;
  const remove = () => {
    if ( done ) return;
    done = true;
    frame.remove();
  };
  frame.addEventListener("transitionend", event => {
    if ( (event.target === frame) && (event.propertyName === "opacity") ) remove();
  });
  setTimeout(remove, REMOVE_AFTER_MS);
}

/**
 * Fade a new image over the one in the frame; the frame glides to its format.
 * @param {HTMLElement} frame
 * @param {HTMLImageElement} image
 * @param {string} path
 */
function swapInPlace(frame, image, path) {
  const view = frame.querySelector(".handout-zoom");
  for ( const old of view.querySelectorAll(".handout-image.next") ) old.remove();
  const previous = view.querySelector(".handout-image:not(.next)");
  image.classList.add("next");
  view.append(image);
  // Another image starts with the whole of it.
  applyView(frame, null);
  frame.dataset.path = path;
  frame.style.setProperty("--stagecraft-handout-ratio", String(ratioOf(image)));
  getComputedStyle(image).opacity;
  image.classList.add("in");
  const ms = reducedMotion() ? TIMES.reduced : TIMES.move;
  setTimeout(() => {
    if ( !image.isConnected ) return;
    previous?.remove();
    image.classList.remove("next", "in");
  }, ms);
}

/**
 * Tell the GM that a handout's image could not be loaded (the players' clients only log it).
 * @param {string} path
 * @param {unknown} err
 */
function reportFailure(path, err) {
  console.warn(`${MODULE_ID} | Handout image could not be loaded: ${path}`, err);
  if ( game.user.isGM ) ui.notifications.warn("STAGECRAFT.HandoutLayer.LoadFailed", {format: {path}});
}

/** Draw the current state: open, close, swap the variant or switch to another handout. */
export function renderHandout() {
  markLayer();
  const state = getShownHandout();
  const change = handoutChange(drawn, state);
  drawn = state;
  // Another handout or variant: the GM's own section belonged to the old one.
  if ( !["none", "view"].includes(change) ) dropLocalView();
  if ( change === "view" ) {
    applyView(currentFrame(), shownView());
    return;
  }
  if ( change === "none" ) {
    // The same image: only its name for the players may have changed.
    const image = currentFrame()?.querySelector(".handout-image:not(.next)");
    if ( state && image ) image.alt = imageLabel(state);
    if ( state ) showTitle(state.label);
    return;
  }
  const my = ++token;
  const root = layer();
  // A frame still waiting for its image from an earlier change is dropped.
  if ( change === "close" ) {
    root.classList.remove("shown");
    leave(currentFrame());
    return;
  }
  // A handout opening brings its label with it; a switch changes the label when the new handout comes.
  if ( change === "open" ) showTitle(state.label);
  root.classList.add("shown");
  const current = currentFrame();
  const reduced = reducedMotion();
  const how = (change === "switch") && current ? (reduced ? "crossfade" : switching()) : null;
  // Sequence: the old one leaves while the new image is decoded.
  if ( how === "sequence" ) leave(current);
  const started = performance.now();
  // A player measuring while a session log records: from the GM's change until the image is ready to come.
  const timing = startTiming("handout", state.path, state.at);
  // Collapsing the sidebar runs while the image loads; the handout comes once both are done.
  const sidebar = collapseBeforeHandout(change) ? collapseSidebar() : null;
  loadImage(state).then(async ({image, framed: withFrame}) => {
    const loaded = performance.now();
    if ( sidebar ) await sidebar.catch(() => {});
    if ( my !== token ) return;
    // The entrance and a "sequence" switch's wait for the old one to leave are transitions, no load time.
    finishTiming(timing, {wait: sidebar ? performance.now() - loaded : 0});
    const frame = currentFrame();
    // In place only with the same frame; a handout with the frame and one without cross-fade instead.
    const sameFrame = frame && (frame.classList.contains("framed") === withFrame);
    showTitle(state.label);
    if ( sameFrame && ((change === "variant") || (how === "adapt")) ) {
      frame.dataset.key = state.key;
      return swapInPlace(frame, image, state.path);
    }
    if ( how === "sequence" ) {
      const rest = TIMES.leave - (performance.now() - started);
      if ( rest > 0 ) await new Promise(resolve => setTimeout(resolve, rest));
      if ( my !== token ) return;
      return enter(createFrame(image, state, withFrame));
    }
    // Cross-fade, or the first handout (an open, or a switch while nothing was on show yet).
    const plain = (how !== null) || (change === "variant");
    if ( frame ) leave(frame, {plain});
    enter(createFrame(image, state, withFrame), {plain: plain && Boolean(frame)});
  }).catch(err => {
    if ( my !== token ) return;
    reportFailure(state.path, err);
    // Nothing to show: the dim goes too, unless an older handout is still on show.
    if ( !currentFrame() ) root.classList.remove("shown");
  });
}

/* -------------------------------------------- */
/*  Keys                                        */
/* -------------------------------------------- */

/**
 * The key "Close handout" (GM): any key bound to it, and Escape while no window has the focus. Returns whether it
 * was used, so Escape otherwise goes on to Foundry (close windows, main menu).
 * @param {{event: KeyboardEvent, key: string}} context
 * @returns {boolean}
 */
export function onCloseHandoutKey(context) {
  if ( !game.user.isGM || !getShownHandout() ) return false;
  if ( context.key === "Escape" ) {
    const focused = document.activeElement;
    if ( focused && (focused !== document.body) && focused.closest(".application, .window-app") ) return false;
  }
  closeHandout().catch(err => notifyError(err));
  return true;
}

/** Draw the current state and keep clear of the UI. Call once in the `ready` hook, after the card layer. */
export function registerHandoutLayer() {
  renderHandout();
  watchUiInsets(layer());
  // The cards above the dim: their row may move or grow.
  const cards = document.getElementById(CARD_LAYER_ID);
  if ( cards ) new ResizeObserver(measureCards).observe(cards);
  window.addEventListener("resize", measureCards);
  // Another stage may bring another card position.
  for ( const hook of [CARDS_HOOK, CARD_LAYOUT_HOOK, STAGE_SCENE_HOOK] ) Hooks.on(hook, markLayer);
}
