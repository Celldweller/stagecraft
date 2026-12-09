/**
 * Groups Stagecraft's entries in Foundry's settings window into sections, each a fieldset with a legend.
 * Foundry lists a module's menus first and then its settings in registration order, without headings; this moves
 * every entry (menus included) into its section. Moving the elements keeps the DOM and the tab order the same as
 * the visual order, and Foundry's search keeps working because it hides the entries themselves.
 */
import { MODULE_ID } from "./constants.mjs";

/**
 * Sections in display order, each with its setting and menu keys in display order.
 * @type {ReadonlyArray<{id: string, label: string, keys: string[]}>}
 */
export const SETTINGS_GROUPS = Object.freeze([
  {id: "files", label: "STAGECRAFT.Settings.Groups.Files",
    keys: ["stageSource", "stageRoot", "cardSource", "cardRoot", "handoutSource", "handoutRoot", "variantPattern",
      "nameSort"]},
  {id: "previews", label: "STAGECRAFT.Settings.Groups.Previews", keys: ["thumbSource", "thumbRoot", "thumbnailCache"]},
  {id: "gmData", label: "STAGECRAFT.Settings.Groups.GMData", keys: ["gmDataSource", "gmDataRoot", "gmDataBackups"]},
  {id: "stage", label: "STAGECRAFT.Settings.Groups.Stage", keys: ["stageScene", "stageFit", "stageTransition"]},
  {id: "cards", label: "STAGECRAFT.Settings.Groups.Cards",
    keys: ["cardSize", "cardPosition", "cardTransition", "cardsOnStageSwitch", "anonymousCards", "nameTagReveal",
      "nameTagConfig"]},
  {id: "handouts", label: "STAGECRAFT.Settings.Groups.Handouts",
    keys: ["handoutFrameConfig", "handoutSize", "handoutZoom", "handoutZoomShift", "handoutCards", "handoutOpening",
      "handoutSwitch", "handoutBrowserLayout"]},
  {id: "interface", label: "STAGECRAFT.Settings.Groups.Interface", keys: ["macroBar", "sessionStripReplacesHotbar"]},
  {id: "session", label: "STAGECRAFT.Settings.Groups.Session", keys: ["sessionLog", "sessionLogs"]},
  {id: "tags", label: "STAGECRAFT.Settings.Groups.Tags", keys: ["tagOrder", "tagReview", "tagTransfer"]}
].map(group => Object.freeze(group)));

/**
 * Sort Stagecraft's entries into their sections. Called on every render of the settings window; does nothing when
 * the module's tab is missing or already grouped. Entries without a section stay below the sections.
 * @param {foundry.applications.api.ApplicationV2} _app
 * @param {HTMLElement} element  The settings window.
 */
export function groupSettings(_app, element) {
  const section = element.querySelector(`[data-category="${MODULE_ID}"]`);
  if ( !section || section.querySelector(":scope > .stagecraft-settings-group") ) return;
  const fieldsets = [];
  for ( const {id, label, keys} of SETTINGS_GROUPS ) {
    const entries = keys.map(key => {
      const name = `${MODULE_ID}.${key}`;
      const control = section.querySelector(`[name="${name}"], button[data-key="${name}"]`);
      return control?.closest(".form-group");
    }).filter(Boolean);
    if ( !entries.length ) continue;
    const fieldset = document.createElement("fieldset");
    fieldset.className = "stagecraft-settings-group";
    fieldset.dataset.group = id;
    const legend = document.createElement("legend");
    legend.textContent = game.i18n.localize(label);
    fieldset.append(legend, ...entries);
    fieldsets.push(fieldset);
  }
  section.prepend(...fieldsets);
}

/**
 * Show the stage scene beside the button of the menu "Stage scene", or that none is set. Foundry shows only the
 * button for a menu. Called on every render of the settings window and whenever the stage scene changes.
 * @param {HTMLElement|null} element  The settings window; nothing happens while it is closed.
 * @param {{name: string}|null} scene  The stage scene; null when none is set or it no longer exists.
 */
export function showStageScene(element, scene) {
  const button = element?.querySelector(`button[data-key="${MODULE_ID}.stageScene"]`);
  if ( !button ) return;
  let value = button.parentElement.querySelector(":scope > .stagecraft-settings-value");
  if ( !value ) {
    value = document.createElement("span");
    value.className = "stagecraft-settings-value";
    button.before(value);
  }
  value.textContent = scene ? scene.name : game.i18n.localize("STAGECRAFT.StageScene.NotSet");
  value.classList.toggle("not-set", !scene);
}
