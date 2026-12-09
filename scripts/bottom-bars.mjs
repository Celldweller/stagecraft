/**
 * The bars at the bottom of the screen, per user (client setting "Macro Bar", every user including players): the macro
 * bar, and for a GM the open session strip as well, above the macro bar (both together) or in its place:
 * - "shown": as Foundry shows it;
 * - "hover": collapsed below the bottom edge. It glides up once the pointer has stayed in a strip along the bottom
 *   edge (as wide as the middle column) for a while, and away again a while after the pointer has left the bar and
 *   the strip. Passing through does not reveal it, nor does a pointer with a button pressed (dragging a token).
 *   Something dragged into the strip reveals it as well, so it can be dropped on the bar. It stays up while a context
 *   menu of the bar is open, while the keyboard focus is in it, while something dragged from it is on the move and
 *   while a button pressed on it is held (a scrollbar); keyboard focus reveals it. Both bars glide by the same
 *   distance, from the top of the upper one to below the edge (--stagecraft-bars-drop on the body);
 * - "hidden": not shown at all.
 * The macro keys 1–0 keep working in every mode (Foundry runs them through ui.hotbar, not the buttons). A collapsed or
 * hidden bar takes no room: the cards and handouts use it (ui-insets.mjs); revealed, the bar lies above them.
 * The key "Toggle Macro Bar" switches between the setting and "shown" without changing the setting; the switch is
 * kept (hidden client setting) until the next press or until the setting changes. A GM who opens the session strip
 * while "hidden" applies gets "shown" the same way, or the strip would open unseen.
 * Argon – Combat HUD hides the macro bar while its HUD is open (class "ech-hidden" on #hotbar, with its setting "Hide
 * Macro Bar and Player list"); meanwhile the session strip is hidden the same way and the edge reveals nothing.
 * The state is set as classes on the body, because Foundry may replace the bar's element when it renders.
 */
import { BOTTOM_BARS_HOOK, MODULE_ID } from "./constants.mjs";
import { getSetting, setSetting } from "./settings.mjs";
import {
  BAR_CLASSES, DROP_MARGIN_PX, GLIDE_MS, HIDE_DELAY_MS, REVEAL_DELAY_MS, effectiveMode, inEdgeZone, inRect
} from "./lib/bottom-bars.mjs";

/** The bars this applies to: the macro bar and the GM's session strip. */
const BAR_SELECTOR = `#hotbar, #${MODULE_ID}-session-strip`;

/** The class Argon – Combat HUD sets on the macro bar while its HUD hides it. */
const ARGON_HIDDEN = "ech-hidden";

/** Custom property on the body: how far the collapsed bars glide down. */
const DROP_PROPERTY = "--stagecraft-bars-drop";

/** Hooks after which the bars may have changed: rendered, opened or closed. */
const BAR_HOOKS = Object.freeze(["renderHotbar", "renderSessionStrip", "closeSessionStrip"]);

/** @type {"shown"|"hover"|"hidden"|null}  The mode in effect; null before the first apply. */
let mode = null;

/** Whether the collapsed bars are up. */
let revealed = false;

/** @type {number|null} */
let revealTimer = null;

/** @type {number|null} */
let hideTimer = null;

/** @type {number|null}  Ends the glide. */
let glideTimer = null;

/** @type {{x: number, y: number}|null}  The pointer's last position; null once it has left the window. */
let lastPoint = null;

/** Whether something dragged from the bar is on the move. */
let dragFromBar = false;

/** Whether a button pressed on a bar is still held. */
let pressOnBar = false;

/** Whether Argon's HUD hides the macro bar now. */
let argonHides = false;

/** @type {ResizeObserver|null}  Measures the bars while they are collapsed. */
let barObserver = null;

/** @type {AbortController|null}  The listeners while the bars are collapsed. */
let listeners = null;

/** @returns {"shown"|"hover"|"hidden"}  How the macro bar shows on this client. */
export function getBarsMode() {
  return mode ?? "shown";
}

/** Apply the setting and the key's switch: classes on the body, listeners while collapsed. */
export function applyBarsMode() {
  const next = effectiveMode(getSetting("macroBar"), Boolean(getSetting("macroBarToggled")));
  const changed = next !== mode;
  mode = next;
  clearTimeout(revealTimer);
  revealTimer = null;
  setRevealed(false);
  const body = document.body;
  body.classList.toggle(BAR_CLASSES.collapsed, mode === "hover");
  body.classList.toggle(BAR_CLASSES.hidden, mode === "hidden");
  if ( mode === "hover" ) {
    listen();
    observeBars();
  }
  else {
    listeners?.abort();
    listeners = null;
    barObserver?.disconnect();
  }
  if ( changed ) Hooks.callAll(BOTTOM_BARS_HOOK, mode);
}

/** Watch for Argon's HUD and for changes of the bars. Call once in the `ready` hook. */
export function registerBottomBars() {
  for ( const hook of BAR_HOOKS ) Hooks.on(hook, () => {
    if ( mode === "hover" ) observeBars();
  });
  window.addEventListener("resize", () => {
    if ( mode === "hover" ) measureDrop();
  }, {passive: true});
  const column = document.getElementById("ui-bottom");
  if ( !column ) return;
  new MutationObserver(checkArgon).observe(column, {subtree: true, childList: true, attributes: true,
    attributeFilter: ["class"]});
  checkArgon();
}

/**
 * The GM opens the session strip: while "hidden" applies, switch to "shown" like the key, so it does not open unseen.
 */
export function showBarsForStrip() {
  if ( getBarsMode() !== "hidden" ) return;
  setSetting("macroBarToggled", true);
  ui.notifications.info(game.i18n.localize("STAGECRAFT.MacroBar.State.shown"));
}

/** Follow Argon's class on the macro bar: hide the session strip with it, and let the edge reveal nothing. */
function checkArgon() {
  const hides = Boolean(document.getElementById("hotbar")?.classList.contains(ARGON_HIDDEN));
  if ( hides === argonHides ) return;
  argonHides = hides;
  document.body.classList.toggle(BAR_CLASSES.argon, hides);
  if ( hides ) {
    clearTimeout(revealTimer);
    revealTimer = null;
    setRevealed(false);
  }
}

/** (Re-)observe the bars' sizes and measure how far they glide; the strip may have opened or closed. */
function observeBars() {
  barObserver ??= new ResizeObserver(() => measureDrop());
  barObserver.disconnect();
  for ( const bar of document.querySelectorAll(BAR_SELECTOR) ) barObserver.observe(bar);
  measureDrop();
}

/**
 * Measure how far the collapsed bars glide down: from the top of the upper one, where it stands without its own
 * shift (offsetTop ignores translate), to a little below the bottom edge. Hidden bars do not count.
 * A new distance applies at once, without the glide: measuring has already styled a bar that just appeared (the strip
 * opened, or the macro bar back in its place) with the old distance, and gliding from there to the new one would
 * show it above the edge for a moment.
 */
function measureDrop() {
  const bars = [...document.querySelectorAll(BAR_SELECTOR)];
  let top = Infinity;
  for ( const bar of bars ) {
    const parent = bar.offsetParent;
    if ( !parent ) continue;
    top = Math.min(top, parent.getBoundingClientRect().top + parent.clientTop + bar.offsetTop);
  }
  const style = document.body.style;
  const drop = Number.isFinite(top) ? `${Math.ceil(window.innerHeight - top + DROP_MARGIN_PX)}px` : "";
  if ( drop === style.getPropertyValue(DROP_PROPERTY) ) return;
  for ( const bar of bars ) bar.style.transition = "none";
  if ( drop ) style.setProperty(DROP_PROPERTY, drop);
  else style.removeProperty(DROP_PROPERTY);
  // Style the bars with the new distance while the transition is off, then let them glide again.
  for ( const bar of bars ) getComputedStyle(bar).translate;
  for ( const bar of bars ) bar.style.transition = "";
}

/** The setting "Macro Bar" changed: a switch by the key ends, and the new setting applies. */
export function onMacroBarSettingChanged() {
  if ( getSetting("macroBarToggled") ) {
    // Its own onChange applies the mode.
    setSetting("macroBarToggled", false);
    return;
  }
  applyBarsMode();
}

/**
 * The key "Toggle Macro Bar": switch between the setting and "shown", with a message naming the new state.
 * @returns {boolean}  Whether the key was used; with the setting "shown" it has no effect.
 */
export function toggleBars() {
  const setting = getSetting("macroBar");
  if ( effectiveMode(setting, false) === "shown" ) return false;
  const toggled = !getSetting("macroBarToggled");
  setSetting("macroBarToggled", toggled);
  ui.notifications.info(game.i18n.localize(`STAGECRAFT.MacroBar.State.${effectiveMode(setting, toggled)}`));
  return true;
}

/**
 * Raise or lower the collapsed bars.
 * @param {boolean} value
 */
function setRevealed(value) {
  // Only a real glide: leaving "hover" ends the collapse at once.
  if ( (value !== revealed) && (mode === "hover") ) glide();
  revealed = value;
  document.body.classList.toggle(BAR_CLASSES.revealed, value);
  if ( !value ) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
}

/**
 * While the bars glide, they take no pointer events: a slot passing under the resting pointer would light up as
 * hovered for a moment, though the pointer rests below the bar once it is up.
 */
function glide() {
  clearTimeout(glideTimer);
  document.body.classList.add(BAR_CLASSES.gliding);
  glideTimer = setTimeout(() => {
    glideTimer = null;
    document.body.classList.remove(BAR_CLASSES.gliding);
  }, GLIDE_MS + 50);
}

/**
 * Whether an element belongs to one of the bars.
 * @param {EventTarget|null} target
 * @returns {boolean}
 */
function inBar(target) {
  return Boolean((target instanceof Element) && target.closest(BAR_SELECTOR));
}

/** @returns {boolean}  Whether the last pointer position is in the strip along the bottom edge. */
function pointerInZone() {
  const column = document.getElementById("ui-bottom")?.getBoundingClientRect() ?? null;
  return inEdgeZone(lastPoint, column, window.innerHeight);
}

/** @returns {boolean}  Whether the pointer holds the revealed bars up: in the strip or over a bar. */
function pointerHolds() {
  if ( pointerInZone() ) return true;
  return [...document.querySelectorAll(BAR_SELECTOR)].some(bar => inRect(lastPoint, bar.getBoundingClientRect()));
}

/** @returns {boolean}  Whether something else holds the bars up: keyboard focus, a context menu, a drag. */
function somethingHolds() {
  if ( dragFromBar || pressOnBar ) return true;
  const focused = document.activeElement;
  if ( inBar(focused) && focused.matches(":focus-visible") ) return true;
  return inBar(ui.context?.target ?? null);
}

/** Lower the revealed bars a while from now, unless that is already pending. */
function scheduleHide() {
  if ( !revealed || hideTimer ) return;
  hideTimer = setTimeout(tryHide, HIDE_DELAY_MS);
}

/** Lower the bars unless the pointer or something else holds them; check again while something holds them. */
function tryHide() {
  hideTimer = null;
  if ( pointerHolds() ) return;
  if ( somethingHolds() ) {
    hideTimer = setTimeout(tryHide, HIDE_DELAY_MS);
    return;
  }
  setRevealed(false);
}

/** Raise the bars now; lower them later unless something holds them. */
function reveal() {
  clearTimeout(revealTimer);
  revealTimer = null;
  setRevealed(true);
  if ( !pointerHolds() ) scheduleHide();
}

/**
 * The pointer moved, or something is dragged across the window.
 * @param {PointerEvent|DragEvent} event
 * @param {boolean} counts  Whether staying in the strip counts towards revealing (no button pressed, or a drag).
 */
function onPoint(event, counts) {
  lastPoint = {x: event.clientX, y: event.clientY};
  if ( argonHides ) return;
  if ( revealed ) {
    if ( pointerHolds() ) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    else scheduleHide();
    return;
  }
  if ( counts && pointerInZone() ) revealTimer ??= setTimeout(reveal, REVEAL_DELAY_MS);
  else {
    clearTimeout(revealTimer);
    revealTimer = null;
  }
}

/** Follow pointer, drags and focus while the bars are collapsed. */
function listen() {
  if ( listeners ) return;
  listeners = new AbortController();
  const options = {capture: true, passive: true, signal: listeners.signal};
  // At the window in the capture phase, before the canvas or a window can stop them.
  window.addEventListener("pointermove", event => onPoint(event, event.buttons === 0), options);
  // While dragging, the browser sends no pointer events.
  window.addEventListener("dragover", event => onPoint(event, true), options);
  window.addEventListener("dragstart", event => {
    if ( inBar(event.target) ) dragFromBar = true;
  }, options);
  // A drop on the bar may render it anew, and "dragend" does not reach the document from a removed element.
  for ( const type of ["dragend", "drop"] ) window.addEventListener(type, event => {
    dragFromBar = false;
    if ( event.type === "drop" ) lastPoint = {x: event.clientX, y: event.clientY};
    scheduleHide();
  }, options);
  document.documentElement.addEventListener("pointerleave", () => {
    lastPoint = null;
    clearTimeout(revealTimer);
    revealTimer = null;
    scheduleHide();
  }, {passive: true, signal: listeners.signal});
  window.addEventListener("pointerdown", event => {
    if ( inBar(event.target) ) pressOnBar = true;
  }, options);
  for ( const type of ["pointerup", "pointercancel"] ) window.addEventListener(type, () => {
    if ( !pressOnBar ) return;
    pressOnBar = false;
    scheduleHide();
  }, options);
  document.addEventListener("focusin", event => {
    if ( !argonHides && inBar(event.target) && event.target.matches(":focus-visible") ) reveal();
  }, {signal: listeners.signal});
  document.addEventListener("focusout", () => scheduleHide(), {signal: listeners.signal});
}
