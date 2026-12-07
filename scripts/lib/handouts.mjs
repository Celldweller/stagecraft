/**
 * Pure helpers for the handout shown to everyone (world setting "shownHandout") and the handout settings.
 *
 * State: `{key, path, frame, label, view}` while a handout is shown, else null. `key` is the handout's location key (one tile
 * of the handout browser), `path` the image of the variant on show, `frame` whether it gets the handout frame (the
 * GM decides when showing it: tags, transparent edge), `label` its name for the players (may be empty), `view` the
 * section everyone sees (setting "handoutZoom"): its centre in shares of the image and its zoom, or null for the whole
 * handout. Validated on read, because a world setting can hold anything a GM or a macro wrote.
 *
 * Frame: one image with a transparent inside, laid around every handout as a nine-part border (CSS border-image):
 * the corners stay, the edges stretch (in length only, so its lines keep their thickness). Profile `{image, width,
 * height, slice, inset, strength}`: the image and its size in pixels, the fixed corners (`slice`, pixels of the image),
 * the inner edge per side (`inset`, pixels from the image's edge to its inner line) and the strength on screen
 * (`strength`, percent of the image's own size, the same around every handout); the handout lies up to the inner
 * edge, under the frame.
 * No Foundry globals, testable with `node --test`.
 */

import { serverMoment } from "./player-timing.mjs";

/** Size of a shown handout: the free area between Foundry's UI, or the whole window above the UI. */
export const HANDOUT_SIZES = Object.freeze(["free", "full"]);
export const DEFAULT_HANDOUT_SIZE = "free";

/** The shown cards while a handout is open: dimmed behind it, hidden, or above the dim beside the handout. */
export const HANDOUT_CARD_MODES = Object.freeze(["dim", "hide", "above"]);
export const DEFAULT_HANDOUT_CARD_MODE = "dim";

/** How a handout appears and leaves: fade, come a little closer, or be laid down. */
export const HANDOUT_OPENINGS = Object.freeze(["fade", "approach", "lay"]);
export const DEFAULT_HANDOUT_OPENING = "approach";

/** How one handout replaces another: cross-fade, one after the other, or the frame adapts to the new format. */
export const HANDOUT_SWITCHES = Object.freeze(["crossfade", "sequence", "adapt"]);
export const DEFAULT_HANDOUT_SWITCH = "adapt";

/**
 * How the handout browser lays out its tiles: square with the whole handout (fitted, cropped, loose on the window,
 * on a blurred copy of itself), or each in its format (rows of one height, columns of one width).
 */
export const HANDOUT_BROWSER_LAYOUTS = Object.freeze(["square", "cropped", "loose", "blurred", "rows", "columns"]);
export const DEFAULT_HANDOUT_BROWSER_LAYOUT = "rows";

/** Tile layouts that need the format of each handout. */
export const FORMAT_LAYOUTS = Object.freeze(["rows", "columns"]);

/** Formats outside these bounds are clamped, so one panorama or strip cannot take a whole row or column. */
export const TILE_RATIO = Object.freeze({min: 0.25, max: 4});

/** Longest key or path accepted. */
const MAX_LENGTH = 1024;

/** Largest zoom of the section everyone sees. */
export const MAX_HANDOUT_ZOOM = 4;

/** Longest name for the players. */
export const MAX_HANDOUT_LABEL = 100;

/** Largest frame image side accepted, in pixels. */
const MAX_FRAME_SIDE = 10000;

/** Strength of the frame on screen, percent of its image's own size. */
export const FRAME_STRENGTH = Object.freeze({min: 10, max: 200, initial: 40});

/** A pixel with less alpha than this (0–255) counts as transparent. */
export const TRANSPARENT_ALPHA = 16;

/** A handout whose edge is transparent at least this much (share of the edge pixels) gets no frame. */
export const TRANSPARENT_EDGE_SHARE = 0.25;

/** Width of the edge checked, in pixels of the (small) copy. */
const EDGE_BAND = 2;

/** Tags that decide the frame of one handout, whatever its edge (compared case-insensitively). */
export const FRAME_TAGS = Object.freeze({none: "Frame:None", on: "Frame:On"});

/** The sides of an inner edge, in CSS order. */
export const FRAME_SIDES = Object.freeze(["top", "right", "bottom", "left"]);

/**
 * @typedef {object} ShownHandout
 * @property {string} key     Location key of the handout.
 * @property {string} path    Image of the variant on show.
 * @property {boolean} frame  Whether it gets the handout frame.
 * @property {string} label   Its name for the players; empty for none.
 * @property {HandoutView|null} view  The section everyone sees; null for the whole handout.
 * @property {number} [at]  When the GM stored it, in Foundry's server time (players measure their load times).
 */

/**
 * @typedef {object} HandoutView
 * @property {number} x      Centre, share of the image width (0–1).
 * @property {number} y      Centre, share of the image height (0–1).
 * @property {number} scale  Zoom, 1 (whole) to MAX_HANDOUT_ZOOM.
 */

/** @param {unknown} value */
function validString(value) {
  return (typeof value === "string") && (value.trim().length > 0) && (value.length <= MAX_LENGTH);
}

/**
 * The stored state, checked: a shown handout, or null.
 * @param {unknown} value
 * @returns {ShownHandout|null}
 */
export function sanitizeShownHandout(value) {
  if ( (value === null) || (typeof value !== "object") || Array.isArray(value) ) return null;
  const {key, path, frame, label, view, at} = /** @type {Record<string, unknown>} */ (value);
  if ( !validString(key) || !validString(path) ) return null;
  const state = {key, path, frame: frame !== false, label: normalizeHandoutLabel(label), view: sanitizeHandoutView(view)};
  const moment = serverMoment(at);
  if ( moment ) state.at = moment;
  return state;
}

/**
 * A section, checked and kept inside the image; null for the whole handout (or anything unusable).
 * @param {unknown} value
 * @returns {HandoutView|null}
 */
export function sanitizeHandoutView(value) {
  if ( (value === null) || (typeof value !== "object") ) return null;
  const {x, y, scale} = /** @type {Record<string, unknown>} */ (value);
  if ( ![x, y, scale].every(n => (typeof n === "number") && Number.isFinite(n)) ) return null;
  return clampHandoutView({x, y, scale});
}

/**
 * Keep a section inside the image and its zoom between 1 and MAX_HANDOUT_ZOOM; the whole handout is null.
 * @param {HandoutView} view
 * @returns {HandoutView|null}
 */
export function clampHandoutView({x, y, scale}) {
  const s = Math.min(MAX_HANDOUT_ZOOM, Math.max(1, scale));
  if ( s < 1.001 ) return null;
  const half = 0.5 / s;
  const round = n => Math.round(n * 10000) / 10000;
  return {x: round(Math.min(1 - half, Math.max(half, x))), y: round(Math.min(1 - half, Math.max(half, y))),
    scale: round(s)};
}

/**
 * Zoom by a factor around a point, which stays where it is.
 * @param {HandoutView|null} view
 * @param {number} px  The point, share of the visible width from the middle (−0.5 to 0.5).
 * @param {number} py  The point, share of the visible height from the middle.
 * @param {number} factor
 * @returns {HandoutView|null}
 */
export function zoomHandoutView(view, px, py, factor) {
  const {x, y, scale} = view ?? {x: 0.5, y: 0.5, scale: 1};
  const next = Math.min(MAX_HANDOUT_ZOOM, Math.max(1, scale * factor));
  const ix = x + (px / scale);
  const iy = y + (py / scale);
  return clampHandoutView({x: ix - (px / next), y: iy - (py / next), scale: next});
}

/**
 * Move a section by a distance on screen (the image follows the pointer).
 * @param {HandoutView|null} view
 * @param {number} dx  Share of the visible width.
 * @param {number} dy  Share of the visible height.
 * @returns {HandoutView|null}
 */
export function panHandoutView(view, dx, dy) {
  if ( !view ) return null;
  return clampHandoutView({x: view.x - (dx / view.scale), y: view.y - (dy / view.scale), scale: view.scale});
}

/**
 * @param {HandoutView|null} a
 * @param {HandoutView|null} b
 */
export function sameHandoutView(a, b) {
  if ( !a || !b ) return a === b;
  return (a.x === b.x) && (a.y === b.y) && (a.scale === b.scale);
}

/**
 * A name for the players: trimmed, one line, at most MAX_HANDOUT_LABEL characters; empty for anything else.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeHandoutLabel(value) {
  if ( typeof value !== "string" ) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, MAX_HANDOUT_LABEL);
}

/**
 * Names for the players by location key, checked: one-line names, empty ones left out.
 * @param {unknown} data
 * @returns {Record<string, string>}  Without prototype.
 */
export function sanitizeHandoutNames(data) {
  const result = Object.create(null);
  if ( !data || (typeof data !== "object") || Array.isArray(data) ) return result;
  for ( const [key, value] of Object.entries(data) ) {
    if ( !key || (key.length > MAX_LENGTH) ) continue;
    const name = normalizeHandoutLabel(value);
    if ( name ) result[key] = name;
  }
  return result;
}

/**
 * The state after a click on a handout (or one of its variants): the one on show goes away, any other replaces it.
 * @param {ShownHandout|null} state
 * @param {ShownHandout} handout
 * @returns {ShownHandout|null}
 */
export function toggleHandout(state, handout) {
  if ( state && (state.key === handout.key) && (state.path === handout.path) ) return null;
  return {key: handout.key, path: handout.path, frame: handout.frame !== false,
    label: normalizeHandoutLabel(handout.label), view: null};
}

/**
 * What a change of the shown handout means for a client that shows `from` and is to show `to`.
 * @param {ShownHandout|null} from
 * @param {ShownHandout|null} to
 * @returns {"none"|"open"|"close"|"variant"|"switch"|"view"}  "view": the same image, another section.
 */
export function handoutChange(from, to) {
  if ( !from && !to ) return "none";
  if ( !from ) return "open";
  if ( !to ) return "close";
  if ( from.key !== to.key ) return "switch";
  if ( from.path !== to.path ) return "variant";
  return sameHandoutView(from.view ?? null, to.view ?? null) ? "none" : "view";
}

/**
 * A setting value, or the default if it is not one of the choices.
 * @template {string} T
 * @param {unknown} value
 * @param {readonly T[]} choices
 * @param {T} fallback
 * @returns {T}
 */
export function choiceOr(value, choices, fallback) {
  return choices.includes(/** @type {T} */ (value)) ? /** @type {T} */ (value) : fallback;
}

/* -------------------------------------------- */
/*  Formats in the browser                      */
/* -------------------------------------------- */

/**
 * The format (width / height) of an image, rounded and clamped; null for no usable size.
 * @param {number} width
 * @param {number} height
 * @returns {number|null}
 */
export function tileRatio(width, height) {
  if ( !(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height) ) return null;
  const ratio = Math.min(TILE_RATIO.max, Math.max(TILE_RATIO.min, width / height));
  return Math.round(ratio * 1000) / 1000;
}

/**
 * Stored formats by path, cleaned: only valid formats, clamped; with `paths`, only those paths (the others are gone
 * from the folder).
 * @param {unknown} value
 * @param {Iterable<string>} [paths]
 * @returns {Record<string, number>}
 */
export function sanitizeTileRatios(value, paths) {
  const keep = paths ? new Set(paths) : null;
  const out = {};
  if ( !value || (typeof value !== "object") || Array.isArray(value) ) return out;
  for ( const [path, ratio] of Object.entries(value) ) {
    if ( !path || (path.length > MAX_LENGTH) || (keep && !keep.has(path)) ) continue;
    if ( (typeof ratio !== "number") || !Number.isFinite(ratio) ) continue;
    const clean = tileRatio(ratio, 1);
    if ( clean !== null ) out[path] = clean;
  }
  return out;
}

/* -------------------------------------------- */
/*  Frame                                       */
/* -------------------------------------------- */

/**
 * @typedef {object} HandoutFrame
 * @property {string} image   The frame image.
 * @property {number} width   Its width in pixels.
 * @property {number} height  Its height in pixels.
 * @property {number} slice   The fixed corners, in pixels of the image.
 * @property {{top: number, right: number, bottom: number, left: number}} inset  The inner edge per side, in pixels.
 * @property {number} strength  Percent of the image's own size it is drawn at.
 */

/** @param {unknown} value  @param {number} min  @param {number} max */
function integerIn(value, min, max) {
  const number = Math.round(Number(value));
  return (Number.isFinite(number) && (number >= min) && (number <= max)) ? number : null;
}

/**
 * The stored frame profile, checked: a usable profile, or null (no frame).
 * @param {unknown} value
 * @returns {HandoutFrame|null}
 */
export function sanitizeHandoutFrame(value) {
  if ( (value === null) || (typeof value !== "object") || Array.isArray(value) ) return null;
  const data = /** @type {Record<string, unknown>} */ (value);
  if ( !validString(data.image) ) return null;
  const width = integerIn(data.width, 3, MAX_FRAME_SIDE);
  const height = integerIn(data.height, 3, MAX_FRAME_SIDE);
  if ( !width || !height ) return null;
  const slice = integerIn(data.slice, 1, Math.floor((Math.min(width, height) - 1) / 2));
  if ( !slice ) return null;
  const given = (data.inset && (typeof data.inset === "object")) ? data.inset : {};
  const inset = {};
  for ( const side of FRAME_SIDES ) {
    const number = integerIn(given[side], 0, slice);
    if ( number === null ) return null;
    inset[side] = number;
  }
  const strength = integerIn(data.strength, FRAME_STRENGTH.min, FRAME_STRENGTH.max) ?? FRAME_STRENGTH.initial;
  return {image: data.image.trim(), width, height, slice, inset, strength};
}

/**
 * @typedef {object} Pixels
 * @property {number} width
 * @property {number} height
 * @property {Uint8ClampedArray|number[]} data  RGBA, row by row.
 */

/** @param {Pixels} pixels  @param {number} x  @param {number} y */
const alphaAt = (pixels, x, y) => pixels.data[((y * pixels.width) + x) * 4 + 3];

/**
 * Measure a frame image: the inner edge (from the middle outwards, the first pixel that is not transparent, per side)
 * and a suggestion for the fixed corners (large enough for the inner line and for what stands inside it at the
 * corners, such as ornaments).
 * @param {Pixels} pixels
 * @returns {{slice: number, inset: {top: number, right: number, bottom: number, left: number}}|null}  Null when the
 *   middle of the image is not transparent or no inner edge is found on a side.
 */
export function measureHandoutFrame(pixels) {
  const {width, height} = pixels;
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const opaque = (x, y) => alphaAt(pixels, x, y) >= TRANSPARENT_ALPHA;
  if ( opaque(cx, cy) ) return null;
  const find = (from, to, step, at) => {
    for ( let i = from; i !== to; i += step ) if ( at(i) ) return i;
    return null;
  };
  const left = find(cx, -1, -1, x => opaque(x, cy));
  const right = find(cx, width, 1, x => opaque(x, cy));
  const top = find(cy, -1, -1, y => opaque(cx, y));
  const bottom = find(cy, height, 1, y => opaque(cx, y));
  if ( [left, right, top, bottom].includes(null) ) return null;
  const inset = {top, right: width - 1 - right, bottom: height - 1 - bottom, left};

  // What stands inside the inner edge near the corners (two pixels in, clearly visible): the corners must hold it.
  const limit = Math.floor((Math.min(width, height) - 1) / 2);
  let reach = Math.max(...Object.values(inset)) + 1;
  for ( let y = top + 2; y <= bottom - 2; y++ ) {
    const dy = Math.min(y, height - 1 - y);
    if ( dy >= limit ) continue;
    for ( let x = left + 2; x <= right - 2; x++ ) {
      const dx = Math.min(x, width - 1 - x);
      if ( dx >= limit ) continue;
      if ( alphaAt(pixels, x, y) >= 128 ) reach = Math.max(reach, Math.max(dx, dy) + 1);
    }
  }
  return {slice: Math.min(limit, reach + 1), inset};
}

/**
 * The share of a handout's edge that is transparent (a band of EDGE_BAND pixels along all four sides).
 * @param {Pixels} pixels  A small copy of the handout.
 * @returns {number}  0–1.
 */
export function transparentEdgeShare(pixels) {
  const {width, height} = pixels;
  const band = Math.max(1, Math.min(EDGE_BAND, Math.floor(Math.min(width, height) / 2)));
  let total = 0;
  let clear = 0;
  for ( let y = 0; y < height; y++ ) {
    const edgeRow = (y < band) || (y >= height - band);
    for ( let x = 0; x < width; x++ ) {
      if ( !edgeRow && (x >= band) && (x < width - band) ) continue;
      total++;
      if ( alphaAt(pixels, x, y) < TRANSPARENT_ALPHA ) clear++;
    }
  }
  return total ? (clear / total) : 0;
}

/**
 * What a handout's tags say about its frame.
 * @param {string[]} tags
 * @returns {boolean|null}  False for "Frame:None", true for "Frame:On" (None wins if both), null when neither.
 */
export function frameFromTags(tags) {
  const keys = new Set((tags ?? []).map(t => String(t).toLocaleLowerCase("en")));
  if ( keys.has(FRAME_TAGS.none.toLocaleLowerCase("en")) ) return false;
  if ( keys.has(FRAME_TAGS.on.toLocaleLowerCase("en")) ) return true;
  return null;
}
