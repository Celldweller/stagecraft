/**
 * Foundry's UI measured into custom properties of the layers that keep clear of it (cards, handouts), 0 where an
 * element is hidden:
 * - `--ui-left`: the right edge of the scene controls;
 * - `--ui-top-left`: the bottom of the scene navigation's visible entries;
 * - `--ui-right`: the room the sidebar takes on the right;
 * - `--ui-bottom`: the hotbar at the bottom;
 * - `--ui-bottom-left`: the player list at the bottom left where it reaches past the scene controls;
 * - `--ui-bottom-right`: the chat input at the bottom right while it stands outside the collapsed sidebar;
 * - `--ui-strip`: the GM's session strip at the bottom while it is open (players have none).
 * Measured once per frame at most, on window resizes and whenever one of these elements changes its size.
 */
import { MODULE_ID } from "./constants.mjs";

/**
 * Foundry's UI the layers keep clear of (v14). The scene navigation element spans the whole column, so its visible
 * part is measured from its entries; the chat input stands outside the sidebar while that is collapsed.
 */
const UI_SELECTORS = Object.freeze(["#scene-controls", "#players", "#players > *", "#sidebar", "#hotbar", "#chat-message",
  "#scene-navigation-expand", "#scene-navigation .scene-navigation-menu", `#${MODULE_ID}-session-strip`]);

/** Hooks after which the UI elements may have been replaced. */
const UI_HOOKS = Object.freeze(["collapseSidebar", "renderSceneNavigation", "renderSceneControls", "renderHotbar",
  "renderChatLog", "renderPlayers", "renderSessionStrip", "closeSessionStrip"]);

/** @type {Set<HTMLElement>}  The layers that get the measurements. */
const layers = new Set();

/** Measure Foundry's UI into the custom properties of every layer. */
function measureUi() {
  const visible = element => {
    const rect = element?.getBoundingClientRect();
    return (rect?.width && rect?.height) ? rect : null;
  };
  const box = selector => visible(document.querySelector(selector));
  const controls = box("#scene-controls");
  const sidebar = box("#sidebar");
  const hotbar = box("#hotbar");
  const chat = box("#chat-message");
  const strip = box(`#${MODULE_ID}-session-strip`);
  // The player list element is as narrow as the scene controls; its content reaches further.
  const playerParts = [...document.querySelectorAll("#players > *")].map(visible).filter(Boolean);
  const players = playerParts.length ? {top: Math.min(...playerParts.map(r => r.top)),
    right: Math.max(...playerParts.map(r => r.right))} : null;
  const entries = [...document.querySelectorAll("#scene-navigation-expand, #scene-navigation .scene-navigation-menu > *")]
    .map(visible).filter(Boolean);
  const navigationBottom = entries.length ? Math.max(...entries.map(r => r.bottom)) : 0;
  const sidebarLeft = sidebar?.left ?? window.innerWidth;
  const chatOutside = chat && (chat.left < sidebarLeft);
  const playersWider = players && (players.right > (controls?.right ?? 0));
  const values = {
    "--ui-left": controls?.right ?? 0,
    "--ui-top-left": navigationBottom,
    "--ui-right": window.innerWidth - sidebarLeft,
    "--ui-bottom": hotbar ? window.innerHeight - hotbar.top : 0,
    "--ui-bottom-left": playersWider ? window.innerHeight - players.top : 0,
    "--ui-bottom-right": chatOutside ? window.innerHeight - chat.top : 0,
    "--ui-strip": strip ? window.innerHeight - strip.top : 0
  };
  for ( const layer of layers ) {
    if ( !layer.isConnected ) {
      layers.delete(layer);
      continue;
    }
    for ( const [name, value] of Object.entries(values) ) layer.style.setProperty(name, `${Math.round(value)}px`);
  }
}

/** Measure once per frame at most. */
let measuring = false;
function scheduleMeasure() {
  if ( measuring ) return;
  measuring = true;
  requestAnimationFrame(() => {
    measuring = false;
    measureUi();
  });
}

/** @type {ResizeObserver|null} */
let uiObserver = null;

/** (Re-)observe the UI elements; they exist once rendered, and a re-render may replace them. */
function observeUi() {
  uiObserver ??= new ResizeObserver(scheduleMeasure);
  uiObserver.disconnect();
  for ( const element of document.querySelectorAll(UI_SELECTORS.join(", ")) ) uiObserver.observe(element);
  scheduleMeasure();
}

let registered = false;

/**
 * Keep a layer's custom properties in step with Foundry's UI. The first call starts the measuring.
 * @param {HTMLElement} layer
 */
export function watchUiInsets(layer) {
  layers.add(layer);
  if ( !registered ) {
    registered = true;
    window.addEventListener("resize", scheduleMeasure);
    for ( const hook of UI_HOOKS ) Hooks.on(hook, observeUi);
    observeUi();
  }
  else scheduleMeasure();
}
