/**
 * Anonymous cards in use (GM): "Show Name" and "Hide Name" change whether the players know a card's name; the shown
 * cards follow at once (the name tag goes or comes with the reveal animation), in planning mode only when the draft
 * is shown. Changed name tags or the feature switched: the active GM brings the shown cards in line, every client
 * draws the name tags anew.
 */
import { getShownCards, refreshNameTags, renderCards } from "./card-layer.mjs";
import { DRAFT_HOOK, isPlanning } from "./card-draft.mjs";
import { onNameTagSettingsChanged, setNamesUnknown } from "./name-tags.mjs";

/**
 * Mark the names of cards as known ("Show Name") or unknown ("Hide Name"). GM only.
 * @param {string[]} keys  Location keys of the cards.
 * @param {boolean} known
 */
export async function setNamesKnown(keys, known) {
  await setNamesUnknown(keys, !known);
  if ( !isPlanning() ) await refreshNameTags();
}

/** Setting onChange of "anonymousCards" or "nameTags" (every client). */
export function onNameTagsSettingChanged() {
  onNameTagSettingsChanged();
  renderCards();
  if ( (game.users.activeGM === game.user) && !isPlanning() ) {
    refreshNameTags().catch(err => console.error(err));
  }
}

/** Call once in the `ready` hook: a planning mode that ends without showing the draft catches up. */
export function registerAnonymousCards() {
  if ( !game.user.isGM ) return;
  Hooks.on(DRAFT_HOOK, draft => {
    if ( !draft && getShownCards().cards.length ) refreshNameTags().catch(err => console.error(err));
  });
}
