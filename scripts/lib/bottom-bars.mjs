/**
 * The bars at the bottom of the screen (macro bar): how they show, and the strip along the bottom edge that reveals
 * them while they are collapsed. Free of Foundry globals; the DOM side is in ../bottom-bars.mjs.
 */

/** Values of the setting "Macro Bar", the first is the default: always shown, shown on hover at the bottom edge, hidden. */
export const BAR_MODES = Object.freeze(["shown", "hover", "hidden"]);

/** Height of the strip along the bottom edge that reveals collapsed bars, in CSS pixels. */
export const EDGE_ZONE_PX = 32;

/** How long the pointer has to stay in the strip before the bars glide up. */
export const REVEAL_DELAY_MS = 400;

/** How long after the pointer has left the bars and the strip they glide away again. */
export const HIDE_DELAY_MS = 600;

/** How long the bars glide up or down (the transition in the stylesheets). */
export const GLIDE_MS = 200;

/** How far the collapsed bars glide below the edge beyond their own height, for shadows. */
export const DROP_MARGIN_PX = 8;

/**
 * Classes on the body: collapsed (with revealed while shown on hover), or hidden; argon while Argon – Combat HUD
 * hides the macro bar; gliding while the bars move.
 */
export const BAR_CLASSES = Object.freeze({
  collapsed: "stagecraft-bars-collapsed",
  revealed: "stagecraft-bars-revealed",
  hidden: "stagecraft-bars-hidden",
  argon: "stagecraft-bars-argon",
  gliding: "stagecraft-bars-gliding"
});

/**
 * How the bars show: the setting, or "shown" while the key has toggled it so. The key has no effect on "shown".
 * @param {string} setting  The setting "Macro Bar".
 * @param {boolean} toggled  Whether the key has switched to "shown".
 * @returns {"shown"|"hover"|"hidden"}
 */
export function effectiveMode(setting, toggled) {
  if ( !BAR_MODES.includes(setting) ) return BAR_MODES[0];
  return toggled ? "shown" : setting;
}

/**
 * Whether a point lies in the strip along the bottom edge, as wide as the middle column of Foundry's interface.
 * @param {{x: number, y: number}|null} point  Viewport coordinates.
 * @param {{left: number, right: number}|null} column  The middle column (#ui-bottom).
 * @param {number} viewportHeight
 * @param {number} [size]  The strip's height.
 * @returns {boolean}
 */
export function inEdgeZone(point, column, viewportHeight, size=EDGE_ZONE_PX) {
  if ( !point || !column ) return false;
  return (point.y >= viewportHeight - size) && (point.y <= viewportHeight)
    && (point.x >= column.left) && (point.x <= column.right);
}

/**
 * Whether a point lies in a rectangle (edges included). An empty rectangle holds nothing.
 * @param {{x: number, y: number}|null} point
 * @param {{left: number, right: number, top: number, bottom: number}|null} rect
 * @returns {boolean}
 */
export function inRect(point, rect) {
  if ( !point || !rect || (rect.right <= rect.left) || (rect.bottom <= rect.top) ) return false;
  return (point.x >= rect.left) && (point.x <= rect.right) && (point.y >= rect.top) && (point.y <= rect.bottom);
}
