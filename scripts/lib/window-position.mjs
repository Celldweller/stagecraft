/**
 * Place and size of a browser window, stored in the GM's browser for the next opening (client setting). Checked on
 * read: anything else than four finite numbers in a plausible range counts as "none stored". Foundry clamps the
 * window into the screen when it opens, so a place from a larger screen still opens visible.
 * No Foundry globals, testable with `node --test`.
 */

/** Smallest and largest width or height accepted, in pixels. */
const MIN_SIZE = 100;
const MAX_SIZE = 10000;

/**
 * @param {unknown} value  The stored setting.
 * @returns {{left: number, top: number, width: number, height: number}|null}
 */
export function readWindowPosition(value) {
  if ( (value === null) || (typeof value !== "object") || Array.isArray(value) ) return null;
  const position = {};
  for ( const key of ["left", "top", "width", "height"] ) {
    const number = value[key];
    if ( (typeof number !== "number") || !Number.isFinite(number) ) return null;
    position[key] = Math.round(number);
  }
  const sizeOk = size => (size >= MIN_SIZE) && (size <= MAX_SIZE);
  const placeOk = offset => (offset >= 0) && (offset <= MAX_SIZE);
  if ( !sizeOk(position.width) || !sizeOk(position.height) ) return null;
  if ( !placeOk(position.left) || !placeOk(position.top) ) return null;
  return position;
}
