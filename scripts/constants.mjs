/**
 * Shared constants for Stagecraft. Kept free of Foundry globals so that
 * modules importing it stay testable with `node --test`.
 */

/** The module ID, identical to the folder name and the `id` in module.json. */
export const MODULE_ID = "stagecraft";

/** The socket event name Foundry registers for this module (`"socket": true`). */
export const SOCKET_NAME = `module.${MODULE_ID}`;

/**
 * Hook called when the tile layout of the handout browser changes. Here and not in the browser, so the entry point
 * names it without loading the GM's windows.
 */
export const HANDOUT_BROWSER_LAYOUT_HOOK = `${MODULE_ID}.handoutBrowserLayoutUpdated`;

/** Hook called when the setting "Sort by Name" changes (name-sort.mjs). */
export const NAME_SORT_HOOK = `${MODULE_ID}.nameSortUpdated`;

/** Hook called when the macro bar changes how it shows: always, on hover at the bottom edge, or hidden (bottom-bars.mjs). */
export const BOTTOM_BARS_HOOK = `${MODULE_ID}.bottomBarsUpdated`;
