/**
 * Monk's Common Display: on a client shown as common display it hides every child of the body that is not on its own
 * list (`body.hide-ui > *:not(#logo):not(#interface)…`, with `!important`). The card layer and the stage hold layer
 * are such children, so the players' display would show no cards. With the module active, both layers keep their
 * display as a declaration on the element with priority, which wins over any `!important` rule of a stylesheet,
 * whatever its selector. Without the module nothing changes.
 */

/** Id of Monk's Common Display. */
export const COMMON_DISPLAY_ID = "monks-common-display";

/**
 * Keep a layer visible on a common display, if Monk's Common Display is active.
 * @param {HTMLElement} element
 * @param {string} display  The layer's own display value (as in the stylesheet).
 */
export function keepOnCommonDisplay(element, display) {
  if ( !game.modules.get(COMMON_DISPLAY_ID)?.active ) return;
  element.style.setProperty("display", display, "important");
}
