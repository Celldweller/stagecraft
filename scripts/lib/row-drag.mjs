/**
 * Dragging an item to another place in a row that scrolls sideways (the session strip): where it lands, and how fast
 * the row scrolls while the pointer is near or beyond one of its ends.
 */

/** Scroll speed (pixels per second) with the pointer at the row's edge; it grows beyond the edge up to the cap. */
export const EDGE_SCROLL_SPEED = 900;

/** The fastest the row scrolls, with the pointer far beyond its edge. */
export const EDGE_SCROLL_MAX = 1800;

/**
 * Where a dragged item lands in a row, from the pointer's position and the items' places (layout, not the element
 * under the pointer): before the first item whose middle the pointer has not reached, otherwise after the last one.
 * So a pointer in a gap, on the row's padding or beyond its ends lands too.
 * @param {{key: string, start: number, end: number}[]} items  In row order, with their left and right edges.
 * @param {number} x  The pointer's horizontal position, in the items' coordinates.
 * @param {{rtl?: boolean}} [options]  rtl: the row runs from right to left.
 * @returns {{key: string, after: boolean}|null}  Null for an empty row.
 */
export function rowDropPlace(items, x, {rtl=false} = {}) {
  if ( !items.length ) return null;
  const before = items.find(item => {
    const middle = (item.start + item.end) / 2;
    return rtl ? (x > middle) : (x < middle);
  });
  return before ? {key: before.key, after: false} : {key: items.at(-1).key, after: true};
}

/**
 * How fast a row scrolls while an item is dragged: in an edge zone at either end (as wide as the dragged item, at most
 * a third of the row) the speed grows with how deep the pointer is in it and keeps growing beyond the edge, up to a
 * cap. Only while the pointer is level with the row.
 * @param {{left: number, right: number, top: number, bottom: number}} box  The row's box.
 * @param {{x: number, y: number}} point  The pointer.
 * @param {number} size  Width of the dragged item.
 * @param {{speed?: number, max?: number}} [options]
 * @returns {number}  Pixels per second: negative to the left, positive to the right, 0 outside the zones.
 */
export function edgeScrollSpeed(box, point, size, {speed=EDGE_SCROLL_SPEED, max=EDGE_SCROLL_MAX} = {}) {
  if ( (point.y < box.top) || (point.y > box.bottom) ) return 0;
  const zone = Math.max(1, Math.min(size, (box.right - box.left) / 3));
  const left = box.left + zone - point.x;
  const right = point.x - (box.right - zone);
  if ( left > 0 ) return -Math.min(speed * (left / zone), max);
  if ( right > 0 ) return Math.min(speed * (right / zone), max);
  return 0;
}
