/**
 * The handout frame (lib/handouts.mjs, world setting "handoutFrame"): its profile, the custom properties that draw it
 * (styles/stagecraft.css, .handout-frame.framed), and whether a handout gets it.
 *
 * Whether a handout gets the frame is decided by the GM when showing it (the players get the answer in
 * "shownHandout" and check nothing themselves): the tags "Frame:None" and "Frame:On" decide first; otherwise a
 * handout whose edge is transparent for at least a quarter (a torn note, a cut-out map) gets none, since the frame
 * would stand around an empty area. The edge is read from the thumbnail (usually in the browser cache already), or
 * from a small copy of the original without one; the answer is kept for the session.
 */
import { MODULE_ID } from "./constants.mjs";
import { getSetting } from "./settings.mjs";
import { getTags } from "./tag-store.mjs";
import { getTileImage } from "./thumbnails.mjs";
import { isCrossOrigin } from "./lib/origin.mjs";
import {
  FRAME_SIDES, TRANSPARENT_EDGE_SHARE, frameFromTags, measureHandoutFrame, sanitizeHandoutFrame,
  transparentEdgeShare
} from "./lib/handouts.mjs";

/** Width of the copy whose edge is checked. */
const EDGE_COPY_WIDTH = 256;

/** @returns {import("./lib/handouts.mjs").HandoutFrame|null}  The frame profile; null for none. */
export function getHandoutFrame() {
  return sanitizeHandoutFrame(getSetting("handoutFrame"));
}

/**
 * Set the custom properties of a frame profile on an element (the layer, a preview, the magnifier); none removes them,
 * and frames inside then show without a frame.
 * @param {HTMLElement} element
 * @param {import("./lib/handouts.mjs").HandoutFrame|null} frame
 */
export function applyFrameProperties(element, frame) {
  const style = element.style;
  element.classList.toggle("has-handout-frame", Boolean(frame));
  if ( !frame ) {
    for ( const name of ["source", "width", "height", "slice", "strength", ...FRAME_SIDES] ) {
      style.removeProperty(`--handout-frame-${name}`);
    }
    return;
  }
  // Absolute: a relative url() in a custom property resolves against the stylesheet that uses it.
  style.setProperty("--handout-frame-source", `url(${JSON.stringify(new URL(frame.image, document.baseURI).href)})`);
  style.setProperty("--handout-frame-width", String(frame.width));
  style.setProperty("--handout-frame-height", String(frame.height));
  style.setProperty("--handout-frame-slice", String(frame.slice));
  style.setProperty("--handout-frame-strength", String(frame.strength));
  for ( const side of FRAME_SIDES ) style.setProperty(`--handout-frame-${side}`, String(frame.inset[side]));
}

/**
 * Load an image so that its pixels can be read: from another origin (e.g. the asset host of The Forge) with CORS,
 * since an image loaded without taints the canvas.
 * @param {string} src
 * @returns {Promise<HTMLImageElement>}
 */
export async function loadReadableImage(src) {
  const image = new Image();
  if ( isCrossOrigin(src, window.location.href) ) image.crossOrigin = "anonymous";
  image.src = src;
  await image.decode();
  return image;
}

/**
 * The RGBA pixels of an image, scaled to a width at most.
 * @param {HTMLImageElement} image
 * @param {number} [maxWidth]  Default: its own width.
 * @returns {import("./lib/handouts.mjs").Pixels}
 */
export function readPixels(image, maxWidth=image.naturalWidth) {
  const scale = Math.min(1, maxWidth / image.naturalWidth);
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", {willReadFrequently: true});
  context.drawImage(image, 0, 0, width, height);
  return {width, height, data: context.getImageData(0, 0, width, height).data};
}

/**
 * Measure a frame image: its size, the inner edge per side and a suggestion for the fixed corners.
 * @param {string} src
 * @returns {Promise<{width: number, height: number, slice: number,
 *   inset: {top: number, right: number, bottom: number, left: number}}|{width: number, height: number}>}  Without
 *   slice and inset when the image has no transparent inside.
 */
export async function measureFrameImage(src) {
  const image = await loadReadableImage(src);
  const size = {width: image.naturalWidth, height: image.naturalHeight};
  return {...size, ...(measureHandoutFrame(readPixels(image)) ?? {})};
}

/** @type {Map<string, Promise<boolean>>}  Per image: whether its edge is transparent (this session). */
const edges = new Map();

/**
 * Whether a handout image has a transparent edge (at least TRANSPARENT_EDGE_SHARE of it).
 * @param {string} path
 * @returns {Promise<boolean>}  False when it cannot be read.
 */
function hasTransparentEdge(path) {
  let known = edges.get(path);
  if ( !known ) {
    const thumb = getTileImage(path);
    known = loadReadableImage(thumb ?? path)
      .then(image => transparentEdgeShare(readPixels(image, EDGE_COPY_WIDTH)) >= TRANSPARENT_EDGE_SHARE)
      .catch(err => {
        console.warn(`${MODULE_ID} | The edge of a handout could not be read: ${path}`, err);
        edges.delete(path);
        return false;
      });
    edges.set(path, known);
  }
  return known;
}

/**
 * Whether a handout gets the frame: its tags decide, else its edge. GM only (the tags are GM data).
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function handoutGetsFrame(path) {
  const tagged = frameFromTags(getTags(path));
  if ( tagged !== null ) return tagged;
  return !(await hasTransparentEdge(path));
}

/** @type {Map<string, Promise<void>>}  Frame images being loaded or loaded, per URL. */
const frameImages = new Map();

/**
 * Wait until the frame image is decoded, so a handout never appears without the frame it is meant to have. A frame
 * image that fails is reported once and the handout shows without it.
 * @param {import("./lib/handouts.mjs").HandoutFrame|null} frame
 * @returns {Promise<boolean>}  Whether the frame can be drawn.
 */
export async function frameImageReady(frame) {
  if ( !frame ) return false;
  let ready = frameImages.get(frame.image);
  if ( !ready ) {
    const image = new Image();
    image.src = frame.image;
    ready = image.decode();
    frameImages.set(frame.image, ready);
  }
  try {
    await ready;
    return true;
  } catch ( err ) {
    console.warn(`${MODULE_ID} | The handout frame could not be loaded: ${frame.image}`, err);
    return false;
  }
}
