/**
 * Sorting by name with custom names (setting "Sort by Name", per GM browser): the stage and the handout browser and
 * the session strip sort by the name from the file, or by the custom name where one is set (a stage name, a handout's
 * name for the players), then by the name from the file. Cards have no custom names.
 */
import { NAME_SORT_HOOK } from "./constants.mjs";
import { getSetting } from "./settings.mjs";
import { getStageNames } from "./stage-scene.mjs";
import { getHandoutNames } from "./handout-layer.mjs";

export { NAME_SORT_HOOK };

/** @returns {boolean}  Whether "by name" means the custom name first. */
export function sortsByCustomName() {
  return getSetting("nameSort") === "custom";
}

/**
 * The custom names of a kind, by location key. GM only.
 * @param {string} kind  "stages", "cards" or "handouts" (as the browsers and the strip's rows name them).
 * @returns {Record<string, string>}
 */
export function customNames(kind) {
  if ( kind === "stages" ) return getStageNames();
  if ( kind === "handouts" ) return getHandoutNames();
  return {};
}

/**
 * What `sessionEntries` sorts by besides the file name: null while sorting by the file name.
 * @param {string} kind
 * @returns {((location: {key: string}) => string|undefined)|null}
 */
export function customNameSorter(kind) {
  if ( !sortsByCustomName() ) return null;
  const names = customNames(kind);
  return location => names[location.key];
}
