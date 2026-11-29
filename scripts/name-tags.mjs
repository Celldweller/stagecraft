/**
 * Anonymous cards in Foundry (lib/name-tags.mjs holds the logic): whether the feature is on (world setting
 * "anonymousCards"), the name tag profiles (world setting "nameTags", read by every client), the cards whose name the
 * players do not know (GM data "unknown-names", GM only) and the name tags of the shown cards, which the GM's store of
 * the shown cards sets (card-layer.mjs).
 */
import { MODULE_ID } from "./constants.mjs";
import { getSetting } from "./settings.mjs";
import { changeGMData, getGMData } from "./gm-data.mjs";
import { nameTagsFor, sanitizeNameTags } from "./lib/name-tags.mjs";

/** Hook fired when the unknown names change (this GM or another). */
export const UNKNOWN_NAMES_HOOK = `${MODULE_ID}.unknownNamesUpdated`;

/** Hook fired when the feature is switched or the name tags change: `()`. */
export const NAME_TAGS_HOOK = `${MODULE_ID}.nameTagsUpdated`;

/** @type {import("./lib/name-tags.mjs").NameTag[]|null} */
let tagsCache = null;

/** Aspect ratio (width / height) by image path; null for an image that could not be read. */
const aspects = new Map();

/** @returns {boolean}  Whether cards can be shown anonymously (world setting). */
export function anonymousCardsEnabled() {
  return Boolean(getSetting("anonymousCards"));
}

/** @returns {import("./lib/name-tags.mjs").NameTag[]}  The name tag profiles. Do not modify. */
export function getNameTags() {
  tagsCache ??= sanitizeNameTags(getSetting("nameTags"));
  return tagsCache;
}

/**
 * Whether the players do not know a card's name. GM only (players never load the GM data).
 * @param {string} key  Location key of the card.
 */
export function isNameUnknown(key) {
  return getGMData("unknown-names").unknown[key] === true;
}

/**
 * Mark the names of cards as unknown or known. GM only; the shown cards follow in anonymous-cards.mjs.
 * @param {string[]} keys
 * @param {boolean} unknown
 */
export async function setNamesUnknown(keys, unknown) {
  const changes = Object.create(null);
  for ( const key of keys ) if ( (typeof key === "string") && key ) changes[key] = unknown ? true : null;
  if ( Object.keys(changes).length ) await changeGMData("unknown-names", [{op: "unknown", changes}]);
}

/**
 * The aspect ratio of an image, loaded once.
 * @param {string} path
 * @returns {Promise<number|null>}
 */
async function loadAspect(path) {
  if ( aspects.has(path) ) return aspects.get(path);
  const img = new Image();
  img.src = path;
  let aspect = null;
  try {
    await img.decode();
    if ( img.naturalWidth && img.naturalHeight ) aspect = img.naturalWidth / img.naturalHeight;
  } catch {
    // Unreadable: no name tag fits, so the card is not shown.
  }
  aspects.set(path, aspect);
  return aspect;
}

/**
 * The name tags of shown cards (see lib/name-tags.mjs, `nameTagsFor`); none while the feature is off. Loads the
 * images of shown cards with an unknown name to know their aspect ratio. GM only.
 * @param {{key: string, path: string, hidden?: true}[]} cards
 * @returns {Promise<{anonymous: Record<string, string>, unfit: string[]}>}
 */
export async function nameTagsOfCards(cards) {
  if ( !anonymousCardsEnabled() ) return {anonymous: {}, unfit: []};
  const unknown = cards.filter(c => !c.hidden && isNameUnknown(c.key));
  await Promise.all(unknown.map(c => loadAspect(c.path)));
  return nameTagsFor(cards, {isUnknown: isNameUnknown, aspectOf: path => aspects.get(path) ?? null,
    tags: getNameTags()});
}

/** Setting onChange of "nameTags" or "anonymousCards" (every client): forget the cache, tell the UI. */
export function onNameTagSettingsChanged() {
  tagsCache = null;
  Hooks.callAll(NAME_TAGS_HOOK);
}

/** GM data "unknown-names" changed (this GM or another): tell the UI. */
export function onUnknownNamesChanged() {
  Hooks.callAll(UNKNOWN_NAMES_HOOK);
}
