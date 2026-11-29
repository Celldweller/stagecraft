/**
 * Anonymous cards: a card whose name the players do not know yet is shown with a name tag laid over the name plate
 * of its image (e.g. "Unknown"). Pure logic, no Foundry globals (testable with `node --test`).
 *
 * - Name tags (world setting "nameTags"): profiles, each with an image and its place on the card in percent, for the
 *   cards of one aspect ratio (with a tolerance). The first profile that fits a card is used, so cards of another
 *   format or with another plate get a profile of their own.
 * - Unknown names (GM data "unknown-names"): the location keys of the cards whose name the players do not know.
 *   Every other card counts as known, so the data stays small.
 * - When the GM stores the shown cards, every shown card with an unknown name gets the id of its name tag
 *   (`anonymous` in the shown cards); a card no name tag fits is not shown (it stays hidden in the cast), so its
 *   name never reaches the players.
 * - The players' clients reveal a name with the animation of the world setting "nameTagReveal".
 */

/** How a name is revealed (and, played backwards, hidden again). */
export const NAME_TAG_REVEALS = Object.freeze(["instant", "fade", "blur", "wipe", "flip", "turn"]);
export const DEFAULT_NAME_TAG_REVEAL = "instant";

/** At most this many name tag profiles. */
export const MAX_NAME_TAGS = 20;

/** Tolerance of the aspect ratio in percent: default and limits. */
export const ASPECT_TOLERANCE = Object.freeze({min: 0, max: 20, initial: 1});

/** A new profile: a 2:3 card with the plate near its bottom. */
export const DEFAULT_NAME_TAG = Object.freeze({
  name: "",
  image: "",
  aspect: Object.freeze({w: 2, h: 3}),
  tolerance: ASPECT_TOLERANCE.initial,
  rect: Object.freeze({x: 10, y: 85, w: 80, h: 6})
});

/** Longest accepted id, name, image path or key. */
const MAX_LENGTH = 1024;

const isPlainObject = value => (value !== null) && (typeof value === "object") && !Array.isArray(value);

/** @param {unknown} value */
const validString = value => (typeof value === "string") && (value.trim().length > 0) && (value.length <= MAX_LENGTH);

/**
 * A number within limits, rounded to two decimals; the fallback (within the limits too) if it is none.
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 */
function clampNumber(value, min, max, fallback) {
  let number = Number(value);
  if ( (value === null) || (value === "") || !Number.isFinite(number) ) number = fallback;
  return Math.round(Math.min(max, Math.max(min, number)) * 100) / 100;
}

/**
 * @typedef {object} NameTag
 * @property {string} id
 * @property {string} name   Shown in the settings only.
 * @property {string} image  Path of the name tag image.
 * @property {{w: number, h: number}} aspect  Aspect ratio of the cards it is for, e.g. 2:3.
 * @property {number} tolerance  Allowed difference of the ratio, in percent.
 * @property {{x: number, y: number, w: number, h: number}} rect  Place on the card, in percent of its width and
 *   height.
 */

/**
 * Clean one profile; null if it cannot be used (no id or no image).
 * @param {unknown} value
 * @returns {NameTag|null}
 */
export function sanitizeNameTag(value) {
  if ( !isPlainObject(value) || !validString(value.id) || !validString(value.image) ) return null;
  const aspect = isPlainObject(value.aspect) ? value.aspect : {};
  const rect = isPlainObject(value.rect) ? value.rect : {};
  const fallback = DEFAULT_NAME_TAG.rect;
  // Some room is left for the plate.
  const x = clampNumber(rect.x, 0, 99.9, fallback.x);
  const y = clampNumber(rect.y, 0, 99.9, fallback.y);
  return {
    id: value.id,
    name: (typeof value.name === "string") ? value.name.trim().slice(0, 200) : "",
    image: value.image.trim(),
    aspect: {w: clampNumber(aspect.w, 0.01, 1000, DEFAULT_NAME_TAG.aspect.w),
      h: clampNumber(aspect.h, 0.01, 1000, DEFAULT_NAME_TAG.aspect.h)},
    tolerance: clampNumber(value.tolerance, ASPECT_TOLERANCE.min, ASPECT_TOLERANCE.max, ASPECT_TOLERANCE.initial),
    rect: {x, y, w: clampNumber(rect.w, 0.1, 100 - x, Math.min(fallback.w, 100 - x)),
      h: clampNumber(rect.h, 0.1, 100 - y, Math.min(fallback.h, 100 - y))}
  };
}

/**
 * Clean the stored profiles: usable ones only, each id once (first wins), at most MAX_NAME_TAGS. Never throws.
 * @param {unknown} data
 * @returns {NameTag[]}
 */
export function sanitizeNameTags(data) {
  const result = [];
  const seen = new Set();
  for ( const value of Array.isArray(data) ? data : [] ) {
    if ( result.length >= MAX_NAME_TAGS ) break;
    const tag = sanitizeNameTag(value);
    if ( !tag || seen.has(tag.id) ) continue;
    seen.add(tag.id);
    result.push(tag);
  }
  return result;
}

/**
 * Whether a profile is for cards of this aspect ratio (width / height).
 * @param {NameTag} tag
 * @param {number} aspect
 */
export function fitsAspect(tag, aspect) {
  if ( !Number.isFinite(aspect) || (aspect <= 0) ) return false;
  const wanted = tag.aspect.w / tag.aspect.h;
  return Math.abs(aspect - wanted) <= (wanted * tag.tolerance / 100) + 1e-9;
}

/**
 * The profile for a card: the first one that fits its aspect ratio.
 * @param {NameTag[]} tags
 * @param {number} aspect  Width / height of the card image.
 * @returns {NameTag|null}
 */
export function pickNameTag(tags, aspect) {
  return tags.find(tag => fitsAspect(tag, aspect)) ?? null;
}

/**
 * Clean the unknown names: location keys within the length limit, each mapped to true.
 * @param {unknown} data
 * @returns {Record<string, true>}  A fresh null-prototype object.
 */
export function sanitizeUnknownNames(data) {
  const result = Object.create(null);
  if ( !isPlainObject(data) ) return result;
  for ( const [key, value] of Object.entries(data) ) {
    if ( (value === true) && validString(key) ) result[key] = true;
  }
  return result;
}

/**
 * Which "Show Name" and "Hide Name" a context menu offers for some cards: "Show Name" while one of them is unknown,
 * "Hide Name" while one is known; both for a mixed selection.
 * @param {string[]} keys
 * @param {(key: string) => boolean} isUnknown
 * @returns {{show: boolean, hide: boolean}}
 */
export function nameActions(keys, isUnknown) {
  const unknown = keys.filter(key => isUnknown(key)).length;
  return {show: unknown > 0, hide: unknown < keys.length};
}

/**
 * The name tags of the shown cards: every shown card with an unknown name gets the id of the profile that fits its
 * image; one that none fits is "unfit" and must not be shown.
 * @param {{key: string, path: string, hidden?: true}[]} cards
 * @param {object} options
 * @param {(key: string) => boolean} options.isUnknown
 * @param {(path: string) => number|null} options.aspectOf  Aspect ratio of an image; null if it is not known.
 * @param {NameTag[]} options.tags
 * @returns {{anonymous: Record<string, string>, unfit: string[]}}
 */
export function nameTagsFor(cards, {isUnknown, aspectOf, tags}) {
  const anonymous = {};
  const unfit = [];
  for ( const card of cards ) {
    if ( card.hidden || !isUnknown(card.key) ) continue;
    const tag = pickNameTag(tags, aspectOf(card.path) ?? NaN);
    if ( tag ) anonymous[card.key] = tag.id;
    else unfit.push(card.key);
  }
  return {anonymous, unfit};
}

/* -------------------------------------------- */
/*  Finding the place of a name tag             */
/* -------------------------------------------- */

/**
 * Where a name tag sits best on a card image: the offset at which its opaque pixels differ least from the card.
 * Only the outer thirds of the tag count, since the middle holds a text that differs from card to card. A coarse
 * search over the whole card, then a fine one around the best offset.
 * @param {{width: number, height: number, data: Uint8ClampedArray}} card  RGBA pixels of the card.
 * @param {{width: number, height: number, data: Uint8ClampedArray}} tag   RGBA pixels of the tag, scaled to the card.
 * @param {{step?: number, samples?: number}} [options]
 * @returns {{x: number, y: number, error: number}|null}  Offset in card pixels and the mean difference (0–255);
 *   null if the tag is larger than the card or has no opaque pixels.
 */
export function findNameTag(card, tag, {step=4, samples=3000} = {}) {
  if ( (tag.width > card.width) || (tag.height > card.height) ) return null;
  const points = [];
  const third = tag.width / 3;
  for ( let y = 0; y < tag.height; y++ ) {
    for ( let x = 0; x < tag.width; x++ ) {
      if ( (x > third) && (x < tag.width - third) ) continue;
      const i = ((y * tag.width) + x) * 4;
      if ( tag.data[i + 3] > 240 ) points.push([x, y, tag.data[i], tag.data[i + 1], tag.data[i + 2]]);
    }
  }
  if ( !points.length ) return null;
  const every = Math.max(1, Math.floor(points.length / samples));
  const sample = points.filter((_, i) => (i % every) === 0);
  const error = (ox, oy) => {
    let sum = 0;
    for ( const [x, y, r, g, b] of sample ) {
      const i = (((oy + y) * card.width) + ox + x) * 4;
      sum += Math.abs(card.data[i] - r) + Math.abs(card.data[i + 1] - g) + Math.abs(card.data[i + 2] - b);
    }
    return sum / sample.length / 3;
  };
  const maxX = card.width - tag.width;
  const maxY = card.height - tag.height;
  let best = {x: 0, y: 0, error: Infinity};
  const search = (x0, x1, y0, y1, by) => {
    for ( let y = Math.max(0, y0); y <= Math.min(maxY, y1); y += by ) {
      for ( let x = Math.max(0, x0); x <= Math.min(maxX, x1); x += by ) {
        const e = error(x, y);
        if ( e < best.error ) best = {x, y, error: e};
      }
    }
  };
  search(0, maxX, 0, maxY, step);
  const {x, y} = best;
  search(x - step, x + step, y - step, y + step, 1);
  return {x: best.x, y: best.y, error: Math.round(best.error * 10) / 10};
}
