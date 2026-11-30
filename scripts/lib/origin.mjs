/**
 * Whether an image comes from another origin than the page. Pixels of such an image can only be read from a canvas
 * (`getImageData`) when it is loaded with CORS (`crossOrigin = "anonymous"`) and its host allows that, as the asset
 * host of The Forge does; loaded without, it taints the canvas. Pure logic, no Foundry globals (testable with
 * `node --test`).
 */

/**
 * @param {string} src      Address of the image, absolute or relative to the page.
 * @param {string} pageUrl  Address of the page (`window.location.href`).
 * @returns {boolean}
 */
export function isCrossOrigin(src, pageUrl) {
  return new URL(src, pageUrl).origin !== new URL(pageUrl).origin;
}
