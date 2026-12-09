/**
 * Stagecraft settings.
 * World-scoped settings are shared and only GMs may change them by default.
 * The index cache is client-scoped (the GM's browser), so players never load it.
 */
import { MODULE_ID, NAME_SORT_HOOK } from "./constants.mjs";
import { compileVariantPattern, parseVariantSetting, DEFAULT_VARIANT_TEMPLATE } from "./lib/filenames.mjs";
import { DEFAULT_SCOPES } from "./lib/filter.mjs";
import { FIT_MODES } from "./lib/view-lock.mjs";
import { DEFAULT_STAGE_TRANSITION, STAGE_TRANSITIONS } from "./lib/stage-transitions.mjs";
import { DEFAULT_TAG_ORDER } from "./lib/tags.mjs";
import { DEFAULT_SORT, NAME_SORTS } from "./lib/sort.mjs";
import { BAR_MODES } from "./lib/bottom-bars.mjs";
import { DEFAULT_BROWSER_VIEW } from "./lib/browser-view.mjs";
import { GM_DATA_SOURCES } from "./lib/gm-data.mjs";
import {
  CARDS_ON_STAGE_SWITCH, CARD_POSITIONS, CARD_SIZE, CARD_TRANSITIONS, DEFAULT_CARDS_ON_STAGE_SWITCH,
  DEFAULT_CARD_POSITION, DEFAULT_CARD_TRANSITION
} from "./lib/cards.mjs";
import { DEFAULT_NAME_TAG_REVEAL, NAME_TAG_REVEALS } from "./lib/name-tags.mjs";
import {
  DEFAULT_HANDOUT_CARD_MODE, DEFAULT_HANDOUT_OPENING, DEFAULT_HANDOUT_SIZE, DEFAULT_HANDOUT_SWITCH,
  HANDOUT_CARD_MODES, HANDOUT_OPENINGS, HANDOUT_SIZES, HANDOUT_SWITCHES, HANDOUT_BROWSER_LAYOUTS,
  DEFAULT_HANDOUT_BROWSER_LAYOUT
} from "./lib/handouts.mjs";

/** Setting keys. */
export const SETTINGS = Object.freeze({
  stageSource: "stageSource",
  stageRoot: "stageRoot",
  variantPattern: "variantPattern",
  nameSort: "nameSort",
  stageScene: "stageScene",
  stageFit: "stageFit",
  stageTransition: "stageTransition",
  stageNames: "stageNames",
  stageColors: "stageColors",
  stageIndexCache: "stageIndexCache",
  cardSource: "cardSource",
  cardRoot: "cardRoot",
  cardIndexCache: "cardIndexCache",
  handoutSource: "handoutSource",
  handoutRoot: "handoutRoot",
  handoutIndexCache: "handoutIndexCache",
  shownHandout: "shownHandout",
  handoutSize: "handoutSize",
  handoutCards: "handoutCards",
  handoutOpening: "handoutOpening",
  handoutSwitch: "handoutSwitch",
  handoutFrame: "handoutFrame",
  handoutZoom: "handoutZoom",
  handoutZoomShift: "handoutZoomShift",
  handoutBrowserLayout: "handoutBrowserLayout",
  handoutTileRatios: "handoutTileRatios",
  shownCards: "shownCards",
  cardDraft: "cardDraft",
  cardHistory: "cardHistory",
  cardSize: "cardSize",
  cardTransition: "cardTransition",
  cardPosition: "cardPosition",
  cardPositions: "cardPositions",
  cardsOnStageSwitch: "cardsOnStageSwitch",
  anonymousCards: "anonymousCards",
  nameTagReveal: "nameTagReveal",
  nameTags: "nameTags",
  collapseSidebarOnStage: "collapseSidebarOnStage",
  collapseSidebarOnCards: "collapseSidebarOnCards",
  collapseSidebarOnHandouts: "collapseSidebarOnHandouts",
  lightPresets: "lightPresets",
  dialogs: "dialogs",
  thumbSource: "thumbSource",
  thumbRoot: "thumbRoot",
  thumbGeneration: "thumbGeneration",
  gmDataSource: "gmDataSource",
  gmDataRoot: "gmDataRoot",
  tags: "tags",
  tagOrder: "tagOrder",
  pinnedFilters: "pinnedFilters",
  dismissedSuggestions: "dismissedSuggestions",
  searchScopes: "searchScopes",
  stageBrowserSort: "stageBrowserSort",
  cardBrowserSort: "cardBrowserSort",
  handoutBrowserSort: "handoutBrowserSort",
  stageBrowserView: "stageBrowserView",
  cardBrowserView: "cardBrowserView",
  handoutBrowserView: "handoutBrowserView",
  stageBrowserWindow: "stageBrowserWindow",
  cardBrowserWindow: "cardBrowserWindow",
  handoutBrowserWindow: "handoutBrowserWindow",
  sessionStripOpen: "sessionStripOpen",
  sessionStripSession: "sessionStripSession",
  sessionStripNewest: "sessionStripNewest",
  sessionStripReplacesHotbar: "sessionStripReplacesHotbar",
  macroBar: "macroBar",
  macroBarToggled: "macroBarToggled",
  sessionLog: "sessionLog",
  sessionRecording: "sessionRecording",
  recentStages: "recentStages",
  recentCards: "recentCards"
});

/** File sources offered for the stage folder. "forgevtt" is The Forge's Asset Library. */
const SOURCES = ["data", "forgevtt", "public", "s3"];

/** Sources the thumbnail cache can be written to. "public" (core data) is read-only; "auto" picks one at runtime. */
const THUMB_SOURCES = ["auto", "data", "forgevtt", "s3"];

/**
 * Keep the GM's own client settings out of the players' settings window. Foundry lists every client setting with
 * `config: true` for every user; `restricted` holds back only menus (world settings are held back by their scope).
 * Stagecraft marks the client settings that only serve the GM's windows `restricted`, and for a player they leave
 * the window here. Call once the user is known (`setup`).
 */
export function hideGMClientSettings() {
  if ( game.user.isGM ) return;
  for ( const setting of game.settings.settings.values() ) {
    if ( (setting.namespace === MODULE_ID) && (setting.scope === "client") && setting.restricted ) setting.config = false;
  }
}

/**
 * Register all settings. Call during the `init` hook.
 * @param {object} callbacks
 * @param {() => void} callbacks.onStageConfigChange  Called when the stage source or folder change.
 * @param {() => void} callbacks.onVariantPatternChange  Called when the variant pattern (stages and cards) changes.
 * @param {() => void} callbacks.onThumbConfigChange  Called when the thumbnail cache location or generation changes.
 * @param {() => void} callbacks.onTagsChange         Called when the stored tags or their display order change
 *   (on every client).
 * @param {() => void} callbacks.onPinnedChange       Called when the pinned filter chips change.
 * @param {() => void} callbacks.onDismissedChange    Called when the list of dismissed tag suggestions changes.
 * @param {() => void} callbacks.onStageSceneChange   Called when another scene is chosen as stage scene.
 * @param {() => void} callbacks.onStageNamesChange   Called when the stage names change.
 * @param {() => void} callbacks.onStageFitChange     Called when the fit of the stage image changes.
 * @param {() => void} callbacks.onStageColorsChange  Called when the bar colour overrides change.
 * @param {() => void} callbacks.onCardConfigChange   Called when the card source or folder change.
 * @param {() => void} callbacks.onHandoutConfigChange  Called when the handout source or folder change.
 * @param {() => void} callbacks.onShownCardsChange   Called when the cards shown to the players change (all clients).
 * @param {() => void} callbacks.onCardLayoutChange   Called when size, transition or position of the shown cards
 *   change (all clients).
 * @param {() => void} callbacks.onLightPresetsChange  Called when the light presets change.
 * @param {() => void} callbacks.onCardDraftChange   Called when the GM's draft of the planning mode changes.
 * @param {() => void} callbacks.onCollapseSidebarChange  Called when a "collapse the sidebar" checkbox changes.
 * @param {() => void} callbacks.onDialogsChange      Called when the saved dialogs change.
 * @param {() => void} callbacks.onCardHistoryChange  Called when the GM's history "Recently shown" changes.
 * @param {() => void} callbacks.onStageTransitionChange  Called when the stage transition changes.
 * @param {() => void} callbacks.onGMDataLocationChange  Called when the storage of the GM data changes.
 * @param {() => void} callbacks.onSessionStripLayoutChange  Called when "the session strip replaces the macro bar"
 *   changes.
 * @param {() => void} callbacks.onSessionLogChange  Called when the world setting "Session log" changes.
 * @param {() => void} callbacks.onShownHandoutChange  Called when the handout shown to everyone changes (all clients).
 * @param {() => void} callbacks.onHandoutLayoutChange  Called when size, card mode or transitions of the handouts
 *   change (all clients).
 * @param {() => void} callbacks.onMacroBarChange  Called when this user's setting "Macro Bar" changes.
 * @param {() => void} callbacks.onMacroBarToggledChange  Called when the key "Toggle Macro Bar" switches the macro bar.
 * @param {() => void} callbacks.onHandoutBrowserLayoutChange  Called when the tile layout of this GM's handout browser
 *   changes.
 */
export function registerSettings({onStageConfigChange, onVariantPatternChange, onThumbConfigChange, onTagsChange, onPinnedChange,
  onDismissedChange, onStageSceneChange, onStageNamesChange, onStageFitChange, onStageColorsChange,
  onCardConfigChange, onHandoutConfigChange, onShownCardsChange, onCardLayoutChange, onLightPresetsChange, onCardDraftChange,
  onCollapseSidebarChange, onDialogsChange, onCardHistoryChange, onStageTransitionChange, onGMDataLocationChange,
  onSessionStripLayoutChange, onSessionLogChange, onNameTagsChange, onShownHandoutChange, onHandoutLayoutChange,
  onMacroBarChange, onMacroBarToggledChange, onHandoutBrowserLayoutChange}) {
  const {fields} = foundry.data;

  game.settings.register(MODULE_ID, SETTINGS.stageSource, {
    name: "STAGECRAFT.Settings.StageSource.Name",
    hint: "STAGECRAFT.Settings.StageSource.Hint",
    scope: "world",
    config: true,
    type: String,
    // A function, so the labels are localized when the form renders (translations are not loaded at init).
    choices: () => Object.fromEntries(SOURCES.map(s => [s, game.i18n.localize(`STAGECRAFT.Settings.StageSource.${s}`)])),
    default: "data",
    onChange: onStageConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.stageRoot, {
    name: "STAGECRAFT.Settings.StageRoot.Name",
    hint: "STAGECRAFT.Settings.StageRoot.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: "",
    onChange: onStageConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.cardSource, {
    name: "STAGECRAFT.Settings.CardSource.Name",
    hint: "STAGECRAFT.Settings.CardSource.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(SOURCES.map(s => [s, game.i18n.localize(`STAGECRAFT.Settings.StageSource.${s}`)])),
    default: "data",
    onChange: onCardConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.cardRoot, {
    name: "STAGECRAFT.Settings.CardRoot.Name",
    hint: "STAGECRAFT.Settings.CardRoot.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: "",
    onChange: onCardConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.handoutSource, {
    name: "STAGECRAFT.Settings.HandoutSource.Name",
    hint: "STAGECRAFT.Settings.HandoutSource.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(SOURCES.map(s => [s, game.i18n.localize(`STAGECRAFT.Settings.StageSource.${s}`)])),
    default: "data",
    onChange: onHandoutConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.handoutRoot, {
    name: "STAGECRAFT.Settings.HandoutRoot.Name",
    hint: "STAGECRAFT.Settings.HandoutRoot.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: "",
    onChange: onHandoutConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.variantPattern, {
    name: "STAGECRAFT.Settings.VariantPattern.Name",
    hint: "STAGECRAFT.Settings.VariantPattern.Hint",
    scope: "world",
    config: true,
    type: new fields.StringField({
      required: true,
      blank: false,
      trim: true,
      initial: DEFAULT_VARIANT_TEMPLATE,
      validate: value => compileVariantPattern(parseVariantSetting(value)).ok,
      validationError: "is not a valid variant pattern"
    }),
    default: DEFAULT_VARIANT_TEMPLATE,
    onChange: onVariantPatternChange
  });

  // What "by name" means in the stage and handout browsers and the session strip (name-sort.mjs): the file name, or
  // the custom name where one is set, then the file name. Per GM browser, like the browsers' sort order.
  game.settings.register(MODULE_ID, SETTINGS.nameSort, {
    name: "STAGECRAFT.Settings.NameSort.Name",
    hint: "STAGECRAFT.Settings.NameSort.Hint",
    scope: "client",
    config: true,
    restricted: true,
    type: String,
    choices: () => Object.fromEntries(NAME_SORTS.map(c => [c, game.i18n.localize(`STAGECRAFT.Settings.NameSort.${c}`)])),
    default: NAME_SORTS[0],
    onChange: () => Hooks.callAll(NAME_SORT_HOOK)
  });

  // Id of the scene that shows the stages; chosen or created in the "Stage scene" window.
  game.settings.register(MODULE_ID, SETTINGS.stageScene, {
    scope: "world",
    config: false,
    type: String,
    default: "",
    onChange: onStageSceneChange
  });

  // How the stage image fits the players' screen (view lock): fill it, or show the whole image.
  game.settings.register(MODULE_ID, SETTINGS.stageFit, {
    name: "STAGECRAFT.Settings.StageFit.Name",
    hint: "STAGECRAFT.Settings.StageFit.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(FIT_MODES.map(m => [m, game.i18n.localize(`STAGECRAFT.Settings.StageFit.${m}`)])),
    default: "cover",
    onChange: onStageFitChange
  });

  // How the previous stage leaves on a switch, for players and the GM in the player view (stage-hold.mjs).
  game.settings.register(MODULE_ID, SETTINGS.stageTransition, {
    name: "STAGECRAFT.Settings.StageTransition.Name",
    hint: "STAGECRAFT.Settings.StageTransition.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(STAGE_TRANSITIONS.map(t => [t,
      game.i18n.localize(`STAGECRAFT.Settings.StageTransition.${t}`)])),
    default: DEFAULT_STAGE_TRANSITION,
    onChange: onStageTransitionChange
  });

  // Cards shown to the players: {cards: [{key, path}], speaking}. World scope, so every client (also a player who
  // connects later) gets it and only GMs write it; validated on read (see lib/cards.mjs).
  game.settings.register(MODULE_ID, SETTINGS.shownCards, {
    scope: "world",
    config: false,
    type: Object,
    default: {cards: [], speaking: null},
    onChange: onShownCardsChange
  });

  // Collapse the sidebar with a stage switch, before the first cards and before a handout is shown (checkboxes in the
  // browsers, see sidebar-collapse.mjs). World scope, so every player's client knows them.
  for ( const key of [SETTINGS.collapseSidebarOnStage, SETTINGS.collapseSidebarOnCards,
    SETTINGS.collapseSidebarOnHandouts] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "world",
      config: false,
      type: Boolean,
      default: false,
      onChange: onCollapseSidebarChange
    });
  }

  // The GM's draft in planning mode: {world, cards, speaking}, or {} outside it. Client scope, so the players never
  // receive it; validated on read (see card-draft.mjs).
  game.settings.register(MODULE_ID, SETTINGS.cardDraft, {
    scope: "client",
    config: false,
    type: Object,
    default: {},
    onChange: onCardDraftChange
  });

  // History "Recently shown" (card-history.mjs): only in the GM's browser, like the draft; carries its world's id.
  game.settings.register(MODULE_ID, SETTINGS.cardHistory, {
    scope: "client",
    config: false,
    type: Object,
    default: {},
    onChange: onCardHistoryChange
  });

  // Height of a shown card as a share of the window height, in percent.
  game.settings.register(MODULE_ID, SETTINGS.cardSize, {
    name: "STAGECRAFT.Settings.CardSize.Name",
    hint: "STAGECRAFT.Settings.CardSize.Hint",
    scope: "world",
    config: true,
    type: new fields.NumberField({required: true, nullable: false, integer: true, min: CARD_SIZE.min,
      max: CARD_SIZE.max, step: CARD_SIZE.step, initial: CARD_SIZE.initial}),
    default: CARD_SIZE.initial,
    onChange: onCardLayoutChange
  });

  // How a card appears and leaves (see lib/cards.mjs and the card layer in styles/stagecraft.css).
  game.settings.register(MODULE_ID, SETTINGS.cardTransition, {
    name: "STAGECRAFT.Settings.CardTransition.Name",
    hint: "STAGECRAFT.Settings.CardTransition.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(CARD_TRANSITIONS.map(t => [t,
      game.i18n.localize(`STAGECRAFT.Settings.CardTransition.${t}`)])),
    default: DEFAULT_CARD_TRANSITION,
    onChange: onCardLayoutChange
  });

  // Where the cards stand on stages without a position of their own.
  game.settings.register(MODULE_ID, SETTINGS.cardPosition, {
    name: "STAGECRAFT.Settings.CardPosition.Name",
    hint: "STAGECRAFT.Settings.CardPosition.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(CARD_POSITIONS.map(p => [p, game.i18n.localize(`STAGECRAFT.CardPosition.${p}`)])),
    default: DEFAULT_CARD_POSITION,
    onChange: onCardLayoutChange
  });

  // What happens to the shown cards on a stage switch: they stay, the dialog ends, or the stage browser asks.
  game.settings.register(MODULE_ID, SETTINGS.cardsOnStageSwitch, {
    name: "STAGECRAFT.Settings.CardsOnStageSwitch.Name",
    hint: "STAGECRAFT.Settings.CardsOnStageSwitch.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(CARDS_ON_STAGE_SWITCH.map(c => [c,
      game.i18n.localize(`STAGECRAFT.Settings.CardsOnStageSwitch.${c}`)])),
    default: DEFAULT_CARDS_ON_STAGE_SWITCH
  });

  // The handout shown to everyone: {key, path}, or {} while none is. World scope, so every client (also a player who
  // connects later) gets it and only GMs write it; validated on read (see lib/handouts.mjs).
  game.settings.register(MODULE_ID, SETTINGS.shownHandout, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onShownHandoutChange
  });

  // The frame around the handouts (window "Handout frame", lib/handouts.mjs): {image, width, height, slice, inset}, or
  // {} for none. World scope, so every client loads the frame image; validated on read.
  game.settings.register(MODULE_ID, SETTINGS.handoutFrame, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onHandoutLayoutChange
  });

  // "Section for everyone": the GM zooms and moves the shown handout, everyone sees the same section.
  game.settings.register(MODULE_ID, SETTINGS.handoutZoom, {
    name: "STAGECRAFT.Settings.HandoutZoom.Name",
    hint: "STAGECRAFT.Settings.HandoutZoom.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
    onChange: onHandoutLayoutChange
  });

  // Zoom the shown handout only with Shift held (handout-layer.mjs), so a stray turn of the wheel does not zoom. Per GM
  // browser, because it is about the GM's own operation; the players do not zoom.
  game.settings.register(MODULE_ID, SETTINGS.handoutZoomShift, {
    name: "STAGECRAFT.Settings.HandoutZoomShift.Name",
    hint: "STAGECRAFT.Settings.HandoutZoomShift.Hint",
    scope: "client",
    config: true,
    restricted: true,
    type: Boolean,
    default: false,
    onChange: onHandoutLayoutChange
  });

  // How a shown handout looks on every client (handout-layer.mjs): size, the cards meanwhile, entrance and switch.
  for ( const [key, choices, initial, prefix] of [
    [SETTINGS.handoutSize, HANDOUT_SIZES, DEFAULT_HANDOUT_SIZE, "HandoutSize"],
    [SETTINGS.handoutCards, HANDOUT_CARD_MODES, DEFAULT_HANDOUT_CARD_MODE, "HandoutCards"],
    [SETTINGS.handoutOpening, HANDOUT_OPENINGS, DEFAULT_HANDOUT_OPENING, "HandoutOpening"],
    [SETTINGS.handoutSwitch, HANDOUT_SWITCHES, DEFAULT_HANDOUT_SWITCH, "HandoutSwitch"]
  ] ) {
    game.settings.register(MODULE_ID, key, {
      name: `STAGECRAFT.Settings.${prefix}.Name`,
      hint: `STAGECRAFT.Settings.${prefix}.Hint`,
      scope: "world",
      config: true,
      type: String,
      choices: () => Object.fromEntries(choices.map(c => [c, game.i18n.localize(`STAGECRAFT.Settings.${prefix}.${c}`)])),
      default: initial,
      onChange: onHandoutLayoutChange
    });
  }

  // The tile layout of the handout browser (apps/handout-browser.mjs). Per GM browser, like the sort order; the players
  // have no browser.
  game.settings.register(MODULE_ID, SETTINGS.handoutBrowserLayout, {
    name: "STAGECRAFT.Settings.HandoutBrowserLayout.Name",
    hint: "STAGECRAFT.Settings.HandoutBrowserLayout.Hint",
    scope: "client",
    config: true,
    restricted: true,
    type: String,
    choices: () => Object.fromEntries(HANDOUT_BROWSER_LAYOUTS.map(c => [c,
      game.i18n.localize(`STAGECRAFT.Settings.HandoutBrowserLayout.${c}`)])),
    default: DEFAULT_HANDOUT_BROWSER_LAYOUT,
    onChange: onHandoutBrowserLayoutChange
  });

  // The format of each handout's thumbnail (path: width / height), for the layouts in each format: known before the
  // thumbnail loads, so the grid does not jump. Per GM browser, filled as thumbnails load.
  game.settings.register(MODULE_ID, SETTINGS.handoutTileRatios, {
    scope: "client",
    config: false,
    type: Object,
    default: {}
  });

  // Anonymous cards (lib/name-tags.mjs): whether a card with an unknown name gets a name tag, how a name is revealed,
  // and the name tags (menu "Name tags"). World scope, so every player's client lays them over the cards.
  game.settings.register(MODULE_ID, SETTINGS.anonymousCards, {
    name: "STAGECRAFT.Settings.AnonymousCards.Name",
    hint: "STAGECRAFT.Settings.AnonymousCards.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: Boolean,
    default: false,
    onChange: onNameTagsChange
  });
  game.settings.register(MODULE_ID, SETTINGS.nameTagReveal, {
    name: "STAGECRAFT.Settings.NameTagReveal.Name",
    hint: "STAGECRAFT.Settings.NameTagReveal.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: String,
    choices: () => Object.fromEntries(NAME_TAG_REVEALS.map(r => [r,
      game.i18n.localize(`STAGECRAFT.Settings.NameTagReveal.${r}`)])),
    default: DEFAULT_NAME_TAG_REVEAL
  });
  game.settings.register(MODULE_ID, SETTINGS.nameTags, {
    scope: "world",
    config: false,
    restricted: true,
    type: Array,
    default: [],
    onChange: onNameTagsChange
  });

  // Location key → card position, set per stage in its settings dialog. Validated on read (see lib/cards.mjs).
  game.settings.register(MODULE_ID, SETTINGS.cardPositions, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onCardLayoutChange
  });

  // Location key → stage name, shown to players as the scene's navigation name. Validated on read.
  game.settings.register(MODULE_ID, SETTINGS.stageNames, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onStageNamesChange
  });

  // Variant key → bar colour ("#rrggbb") overriding the automatic one. Validated on read.
  game.settings.register(MODULE_ID, SETTINGS.stageColors, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onStageColorsChange
  });

  // Variant key → the lights of that stage variant, relative to the image (scripts/lib/lights.mjs).
  // Validated on read. Players get it too (world setting), but only the GM uses it.
  game.settings.register(MODULE_ID, SETTINGS.lightPresets, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onLightPresetsChange
  });

  // Saved dialogs (lib/dialogs.mjs). A world setting like the rest: Foundry hands GM data such as secret
  // journals to every client too and only hides it.
  game.settings.register(MODULE_ID, SETTINGS.dialogs, {
    scope: "world",
    config: false,
    type: Array,
    default: [],
    onChange: onDialogsChange
  });

  game.settings.register(MODULE_ID, SETTINGS.thumbSource, {
    name: "STAGECRAFT.Settings.ThumbSource.Name",
    hint: "STAGECRAFT.Settings.ThumbSource.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(THUMB_SOURCES.map(s => [s, game.i18n.localize(`STAGECRAFT.Settings.ThumbSource.${s}`)])),
    default: "auto",
    onChange: onThumbConfigChange
  });

  game.settings.register(MODULE_ID, SETTINGS.thumbRoot, {
    name: "STAGECRAFT.Settings.ThumbRoot.Name",
    hint: "STAGECRAFT.Settings.ThumbRoot.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: "",
    onChange: onThumbConfigChange
  });

  // Where the GM data files lie (gm-data.mjs): like the thumbnail cache, a source and a folder, with a subfolder
  // per world.
  game.settings.register(MODULE_ID, SETTINGS.gmDataSource, {
    name: "STAGECRAFT.Settings.GMDataSource.Name",
    hint: "STAGECRAFT.Settings.GMDataSource.Hint",
    scope: "world",
    config: true,
    type: String,
    choices: () => Object.fromEntries(GM_DATA_SOURCES.map(s => [s, game.i18n.localize(`STAGECRAFT.Settings.ThumbSource.${s}`)])),
    default: "auto",
    onChange: onGMDataLocationChange
  });

  game.settings.register(MODULE_ID, SETTINGS.gmDataRoot, {
    name: "STAGECRAFT.Settings.GMDataRoot.Name",
    hint: "STAGECRAFT.Settings.GMDataRoot.Hint",
    scope: "world",
    config: true,
    type: String,
    filePicker: "folder",
    default: "",
    onChange: onGMDataLocationChange
  });

  // Subfolder number of the thumbnail cache; "regenerate all" moves to the next one (files cannot be deleted).
  game.settings.register(MODULE_ID, SETTINGS.thumbGeneration, {
    scope: "world",
    config: false,
    type: Number,
    default: 1,
    onChange: onThumbConfigChange
  });

  // Path → tags for stages and cards. World scope, so only GMs write it; validated on read (see tag-store.mjs).
  game.settings.register(MODULE_ID, SETTINGS.tags, {
    scope: "world",
    config: false,
    type: Object,
    default: {},
    onChange: onTagsChange
  });

  // Display order of the tag prefixes on tiles and in the tag editor, comma-separated (see lib/tags.mjs).
  game.settings.register(MODULE_ID, SETTINGS.tagOrder, {
    name: "STAGECRAFT.Settings.TagOrder.Name",
    hint: "STAGECRAFT.Settings.TagOrder.Hint",
    scope: "world",
    config: true,
    type: new fields.StringField({required: true, blank: true, trim: true, initial: DEFAULT_TAG_ORDER}),
    default: DEFAULT_TAG_ORDER,
    onChange: onTagsChange
  });

  // Filter chips set whenever a browser opens, per browser: {stages: Chip[], cards: Chip[], handouts: Chip[]} (see
  // lib/filter.mjs).
  game.settings.register(MODULE_ID, SETTINGS.pinnedFilters, {
    scope: "world",
    config: false,
    type: Object,
    default: {stages: [], cards: [], handouts: []},
    onChange: onPinnedChange
  });

  // Tag suggestions the GM dismissed; never suggested again. Tag names only (see lib/tag-review.mjs).
  game.settings.register(MODULE_ID, SETTINGS.dismissedSuggestions, {
    scope: "world",
    config: false,
    type: Array,
    default: [],
    onChange: onDismissedChange
  });

  // Where the free text searches; per GM browser, like a view preference.
  game.settings.register(MODULE_ID, SETTINGS.searchScopes, {
    scope: "client",
    config: false,
    type: Object,
    default: {...DEFAULT_SCOPES}
  });

  // Sort order of each browser (lib/sort.mjs); per GM browser, like the search scopes.
  for ( const key of [SETTINGS.stageBrowserSort, SETTINGS.cardBrowserSort, SETTINGS.handoutBrowserSort] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "client",
      config: false,
      type: Object,
      default: {...DEFAULT_SORT}
    });
  }

  // View of each browser (lib/browser-view.mjs): tiles, list, list without preview images; per GM browser, like the
  // sort order.
  for ( const key of [SETTINGS.stageBrowserView, SETTINGS.cardBrowserView, SETTINGS.handoutBrowserView] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "client",
      config: false,
      type: String,
      default: DEFAULT_BROWSER_VIEW
    });
  }

  // Place and size of each browser window for the next opening (lib/window-position.mjs); per GM browser, because
  // it depends on the screen. Null: Foundry's default, centered.
  for ( const key of [SETTINGS.stageBrowserWindow, SETTINGS.cardBrowserWindow, SETTINGS.handoutBrowserWindow] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "client",
      config: false,
      type: Object,
      default: null
    });
  }

  // The session strip (apps/session-strip.mjs): whether it is open, the session the GM chose (the value of a tag
  // "Session:…"; empty: the newest) and the newest session at that time (a newer one takes over, lib/session.mjs).
  // Per GM browser, like the windows.
  game.settings.register(MODULE_ID, SETTINGS.sessionStripOpen, {
    scope: "client",
    config: false,
    type: Boolean,
    default: false
  });
  for ( const key of [SETTINGS.sessionStripSession, SETTINGS.sessionStripNewest] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "client",
      config: false,
      type: String,
      default: ""
    });
  }
  // While the session strip is open, the macro bar is hidden and the strip takes its place. Per GM browser, like
  // whether the strip is open; the players have no strip.
  game.settings.register(MODULE_ID, SETTINGS.sessionStripReplacesHotbar, {
    name: "STAGECRAFT.Settings.SessionStripReplacesHotbar.Name",
    hint: "STAGECRAFT.Settings.SessionStripReplacesHotbar.Hint",
    scope: "client",
    config: true,
    restricted: true,
    type: Boolean,
    default: false,
    onChange: onSessionStripLayoutChange
  });
  // How the macro bar shows for this user, players included (bottom-bars.mjs): always, on hover at the bottom edge,
  // or not at all. The key "Toggle Macro Bar" switches between it and "always" (macroBarToggled), kept until the next
  // press or until this setting changes.
  game.settings.register(MODULE_ID, SETTINGS.macroBar, {
    name: "STAGECRAFT.Settings.MacroBar.Name",
    hint: "STAGECRAFT.Settings.MacroBar.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: () => Object.fromEntries(BAR_MODES.map(m => [m, game.i18n.localize(`STAGECRAFT.Settings.MacroBar.${m}`)])),
    default: BAR_MODES[0],
    onChange: onMacroBarChange
  });
  game.settings.register(MODULE_ID, SETTINGS.macroBarToggled, {
    scope: "client",
    config: false,
    type: Boolean,
    default: false,
    onChange: onMacroBarToggledChange
  });
  // The session log (session-log.mjs): whether the GMs can record, and the recording of this browser (which one,
  // running or not, the last sign of life, when it stopped; lib/session-log.mjs).
  game.settings.register(MODULE_ID, SETTINGS.sessionLog, {
    name: "STAGECRAFT.Settings.SessionLog.Name",
    hint: "STAGECRAFT.Settings.SessionLog.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: Boolean,
    default: false,
    onChange: onSessionLogChange
  });
  game.settings.register(MODULE_ID, SETTINGS.sessionRecording, {
    scope: "client",
    config: false,
    type: Object,
    default: null
  });

  // Lists "recently shown" for the sort of the same name (recent.mjs): location and card keys with the time they
  // were last shown, newest first. Written by the active GM only.
  for ( const key of [SETTINGS.recentStages, SETTINGS.recentCards] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "world",
      config: false,
      type: Array,
      default: []
    });
  }

  // Cached lists of stage, card and handout paths, stored in this browser only. Validated on load (see
  // lib/index-cache.mjs).
  for ( const key of [SETTINGS.stageIndexCache, SETTINGS.cardIndexCache, SETTINGS.handoutIndexCache] ) {
    game.settings.register(MODULE_ID, key, {
      scope: "client",
      config: false,
      type: Object,
      default: null
    });
  }
}

/**
 * Read a Stagecraft setting.
 * @param {keyof typeof SETTINGS} key
 * @returns {unknown}
 */
export function getSetting(key) {
  return game.settings.get(MODULE_ID, SETTINGS[key]);
}

/**
 * Write a Stagecraft setting.
 * @param {keyof typeof SETTINGS} key
 * @param {unknown} value
 * @returns {Promise<unknown>}
 */
export function setSetting(key, value) {
  return game.settings.set(MODULE_ID, SETTINGS[key], value);
}
