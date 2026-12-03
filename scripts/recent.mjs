/**
 * Lists "recently shown" for the sort of the same name in the browsers (lib/sort.mjs): the stages and the handouts
 * (location keys) and the cards (card keys) with the time they were last shown, newest first, in the GM data file
 * "recent" (gm-data.mjs).
 *
 * - Recorded when the image of the stage scene changes, when cards become visible to the players (shown, or a
 *   hidden card of the cast revealed), or when another handout is shown (not for another variant, section or name of
 *   the same one); so switches made by macros, dialogs and the API count as well.
 * - Only the active GM writes, so two GMs never write the same list at once. Every GM keeps track of the visible
 *   cards, so another GM taking over knows what was visible already.
 */
import { MODULE_ID } from "./constants.mjs";
import { CARDS_HOOK, getShownCards } from "./card-layer.mjs";
import { HANDOUT_HOOK, getShownHandout } from "./handout-layer.mjs";
import { locationKeyOf } from "./media-index.mjs";
import { changeGMData, getGMData } from "./gm-data.mjs";
import { STAGE_SCENE_HOOK, getStageSrc } from "./stage-scene.mjs";


/** Cards visible to the players at the last change (keys). */
let visibleCards = new Set();

/** @returns {boolean}  Whether this client records (the active GM). */
function isRecorder() {
  return Boolean(game.user.isGM && game.users.activeGM?.isSelf);
}

/**
 * The list "recently shown" of a browser.
 * @param {"stages"|"cards"|"handouts"} kind
 * @returns {import("./lib/sort.mjs").RecentEntry[]}
 */
export function getRecent(kind) {
  return getGMData("recent")[kind];
}

/**
 * Put keys at the front of a list (active GM only).
 * @param {"stages"|"cards"|"handouts"} kind
 * @param {string[]} keys
 */
async function record(kind, keys) {
  if ( !keys.length || !isRecorder() ) return;
  const list = getRecent(kind);
  // Already in front, in this order: nothing to write (the stage scene changes often without a new image).
  if ( keys.every((key, i) => list[i]?.key === key) ) return;
  try {
    await changeGMData("recent", [{op: "recent", list: kind, keys, at: Date.now()}]);
  } catch ( err ) {
    console.warn(`${MODULE_ID} | The list of recently shown images could not be saved.`, err);
  }
}

/** @returns {Set<string>}  Keys of the cards the players see now. */
function currentVisibleCards() {
  return new Set(getShownCards().cards.filter(card => !card.hidden).map(card => card.key));
}

/** The stage scene changed: record its image's location if it is a new one. */
function onStageScene() {
  const src = getStageSrc();
  if ( src ) record("stages", [locationKeyOf(src)]);
}

/** The shown cards changed: record the cards that became visible. */
function onCards() {
  const visible = currentVisibleCards();
  const added = [...visible].filter(key => !visibleCards.has(key));
  visibleCards = visible;
  record("cards", added);
}

/** The shown handout changed: record it if it is another one (the same one again is in front already). */
function onHandout() {
  const key = getShownHandout()?.key;
  if ( key ) record("handouts", [key]);
}

/** Start recording. Call once in the `ready` hook, after the stage scene and the card layer. */
export function registerRecent() {
  if ( !game.user.isGM ) return;
  visibleCards = currentVisibleCards();
  Hooks.on(STAGE_SCENE_HOOK, onStageScene);
  Hooks.on(CARDS_HOOK, onCards);
  Hooks.on(HANDOUT_HOOK, onHandout);
}
