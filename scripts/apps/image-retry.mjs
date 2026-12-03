/**
 * Thumbnails that fail to load (browser tiles, session strip, quick search) are tried again after each pause of
 * IMAGE_RETRY_DELAYS_MS, each time with a query parameter of their own, so the browser asks the server again instead
 * of reusing a failed or broken answer from its cache (on The Forge a thumbnail stayed broken until the page was
 * reloaded, while its address worked in a new tab). After the last try the image shows the original. An original that
 * fails stays as it is. Images get a new address from elsewhere (a new thumbnail, a re-render): a try waiting for an
 * image whose address changed meanwhile is dropped, and an error of an address that is not this code's own last try
 * starts the count again.
 */
import { MODULE_ID } from "../constants.mjs";

/** Pauses before each new try; after the last, the original shows. */
const IMAGE_RETRY_DELAYS_MS = Object.freeze([1000, 5000, 10000, 20000]);

/**
 * Listen for images inside an element that fail to load (in the capture phase: error events do not bubble). Each
 * image must sit in an element with `data-original`, the path of its original.
 * @param {HTMLElement} element
 */
export function retryFailedImages(element) {
  element.addEventListener("error", retryImage, true);
}

/** @param {Event} event */
function retryImage(event) {
  const img = event.target;
  if ( !(img instanceof HTMLImageElement) ) return;
  const original = img.closest("[data-original]")?.dataset.original;
  if ( !original ) return;
  const failed = img.src;
  if ( !failed || (failed === new URL(original, document.baseURI).href) ) return;
  const ours = img.dataset.retryUrl === failed;
  const tries = ours ? Number(img.dataset.retries) : 0;
  const base = ours ? img.dataset.retryBase : failed;
  if ( tries >= IMAGE_RETRY_DELAYS_MS.length ) {
    console.warn(`${MODULE_ID} | Thumbnail ${base} could not be loaded; showing the original.`);
    img.src = original;
    return;
  }
  setTimeout(() => {
    if ( !img.isConnected || (img.src !== failed) ) return;
    const url = new URL(base);
    url.searchParams.set("retry", String(tries + 1));
    Object.assign(img.dataset, {retries: String(tries + 1), retryBase: base, retryUrl: url.href});
    img.src = url.href;
  }, IMAGE_RETRY_DELAYS_MS[tries]);
}
