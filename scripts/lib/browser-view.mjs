/**
 * How a browser shows its entries: as tiles (the default), as a list with small preview images, or as a list without
 * them, which loads no preview image at all. Per GM browser, like the sort order.
 *
 * No Foundry globals in here, so everything is testable with `node --test`.
 */

/** Views, in the order the browser offers them. */
export const BROWSER_VIEWS = Object.freeze(["tiles", "list", "list-plain"]);

/** Default: tiles. */
export const DEFAULT_BROWSER_VIEW = "tiles";

/**
 * Read a stored view. Never throws; anything unknown becomes the default.
 * @param {unknown} value
 * @returns {"tiles"|"list"|"list-plain"}
 */
export function normalizeView(value) {
  return BROWSER_VIEWS.includes(value) ? value : DEFAULT_BROWSER_VIEW;
}

/**
 * Whether a view shows the entries as a list (one row each).
 * @param {string} view
 * @returns {boolean}
 */
export function isListView(view) {
  return (view === "list") || (view === "list-plain");
}

/**
 * Whether a view shows preview images.
 * @param {string} view
 * @returns {boolean}
 */
export function showsThumbnails(view) {
  return normalizeView(view) !== "list-plain";
}
