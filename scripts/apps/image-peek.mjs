/**
 * Large preview of an image while a key or the mouse button is held (in the browsers: Shift+click on a variant
 * button, or holding the magnifier button of a tile).
 *
 * - One popover element (top layer, above every window), created on first use and reused.
 * - Shows the thumbnail at once, then the original once it is decoded. The original loads as a plain image
 *   (browser cache), not as a Foundry texture, so the texture cache of the running scene stays untouched.
 * - Closes when the key or the mouse button is released, and also when the window loses focus (the release would
 *   then never arrive).
 * - Purely visual: no pointer events, no focus change. A tooltip still showing is closed, so it does not cover the
 *   image.
 * - A handout is shown as the players see it: in its format, with the handout frame if it gets one (handout-frame.mjs).
 *   It appears once that is decided.
 */
import { MODULE_ID } from "../constants.mjs";
import { applyFrameProperties } from "../handout-frame.mjs";

const PEEK_ID = `${MODULE_ID}-image-peek`;

/** @type {AbortController|null}  Listeners of the open preview. */
let open = null;

/** Incremented per preview, so a late original never replaces a newer image. */
let generation = 0;

/** @returns {HTMLElement} */
function element() {
  let peek = document.getElementById(PEEK_ID);
  if ( peek ) return peek;
  peek = document.createElement("figure");
  peek.id = PEEK_ID;
  peek.className = `${MODULE_ID} image-peek`;
  peek.popover = "manual";
  peek.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.alt = "";
  const caption = document.createElement("figcaption");
  peek.append(img, caption);
  document.body.append(peek);
  return peek;
}

/**
 * Lay the image out as a handout (in a frame, inside an area that sizes it), or plainly.
 * @param {HTMLElement} peek
 * @param {HTMLImageElement} img
 * @param {{frame: import("../lib/handouts.mjs").HandoutFrame|null}|null} handout
 * @returns {HTMLElement|null}  The handout's frame element.
 */
function layOut(peek, img, handout) {
  peek.classList.toggle("handout", Boolean(handout));
  applyFrameProperties(peek, handout?.frame ?? null);
  let area = peek.querySelector(":scope > .image-peek-area");
  if ( !handout ) {
    if ( area ) {
      peek.prepend(img);
      area.remove();
    }
    img.classList.remove("handout-image");
    return null;
  }
  if ( !area ) {
    area = document.createElement("div");
    area.className = "image-peek-area";
    const frame = document.createElement("div");
    frame.className = "handout-frame";
    const view = document.createElement("div");
    view.className = "handout-view";
    frame.append(view);
    area.append(frame);
    peek.prepend(area);
  }
  img.classList.add("handout-image");
  area.querySelector(".handout-view").append(img);
  return area.querySelector(".handout-frame");
}

/** Close the preview, if open. */
export function hideImagePeek() {
  open?.abort();
  open = null;
  generation++;
  const peek = document.getElementById(PEEK_ID);
  if ( peek?.matches(":popover-open") ) peek.hidePopover();
}

/**
 * Show an image large until the key or the mouse button is released.
 * @param {object} image
 * @param {string} image.original         Path of the original file.
 * @param {string|null} image.thumb       Thumbnail URL shown until the original is decoded, if any.
 * @param {string} image.caption          Text below the image (name and variant).
 * @param {{framed: Promise<boolean>|boolean,
 *   frame: import("../lib/handouts.mjs").HandoutFrame|null}} [image.handout]  A handout: shown in its format, with the
 *                                        frame if `framed` says so (shown once that is known).
 * @param {object} [release]              What closes the preview.
 * @param {string} [release.key="Shift"]  The key whose release closes it (KeyboardEvent#key).
 * @param {boolean} [release.pointer=false]  Close it when the pointer is released instead (anywhere, also after
 *                                        the pointer left the button or the button was re-rendered).
 */
export function showImagePeek({original, thumb, caption, handout}, {key="Shift", pointer=false}={}) {
  hideImagePeek();
  const current = ++generation;
  const peek = element();
  const img = peek.querySelector("img");
  peek.querySelector("figcaption").textContent = caption;
  const frame = layOut(peek, img, handout ?? null);
  img.onload = null;
  img.src = thumb ?? original;
  if ( frame ) {
    // In the handout's own format, with the frame once it is known whether it gets one.
    peek.classList.add("pending");
    frame.classList.remove("framed");
    const ratio = () => {
      if ( img.naturalWidth ) frame.style.setProperty("--stagecraft-handout-ratio", String(img.naturalWidth
        / img.naturalHeight));
    };
    img.onload = ratio;
    Promise.all([Promise.resolve(handout.framed), img.decode().catch(() => {})]).then(([framed]) => {
      if ( current !== generation ) return;
      ratio();
      frame.classList.toggle("framed", Boolean(framed));
      peek.classList.remove("pending");
    });
  }
  else peek.classList.remove("pending");
  game.tooltip?.deactivate();
  peek.showPopover();

  if ( thumb && (thumb !== original) ) {
    const full = new Image();
    full.src = original;
    full.decode().then(() => {
      if ( current === generation ) img.src = original;
    }).catch(() => {});
  }

  open = new AbortController();
  const {signal} = open;
  if ( pointer ) {
    for ( const type of ["pointerup", "pointercancel"] ) document.addEventListener(type, hideImagePeek, {signal});
  }
  else document.addEventListener("keyup", event => {
    if ( event.key === key ) hideImagePeek();
  }, {signal});
  window.addEventListener("blur", hideImagePeek, {signal});
  document.addEventListener("visibilitychange", hideImagePeek, {signal});
}
