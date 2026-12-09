/**
 * Stagecraft entry point, loaded by Foundry via `esmodules` in module.json.
 *
 * Console messages are developer logs and stay in English on purpose:
 * translations are not loaded yet when the `init` hook runs.
 */
import { HANDOUT_BROWSER_LAYOUT_HOOK, MODULE_ID } from "./constants.mjs";
import { getSetting, hideGMClientSettings, registerSettings } from "./settings.mjs";
import {
  MEDIA_INDEXES, cardIndex, getCardIndex, getHandoutIndex, getStageIndex, handoutIndex, invalidateStageIndex,
  rescanCards, rescanHandouts, rescanStages
} from "./media-index.mjs";
import {
  getRecording, onSessionLogSettingChanged, registerSessionLog, startRecording, stopRecording
} from "./session-log.mjs";
import { registerPlayerTiming } from "./player-timing.mjs";
import { onDismissedChanged } from "./tag-review.mjs";
import { onNameTagsSettingChanged, registerAnonymousCards, setNamesKnown } from "./anonymous-cards.mjs";
import { isNameUnknown, onUnknownNamesChanged } from "./name-tags.mjs";
import {
  STAGE_SCENE_HOOK, currentEntry, getStageScene, onStageColorsChanged, onStageNamesChanged, onStageSceneChanged,
  registerStageScene, switchStage
} from "./stage-scene.mjs";
import { isPlayerView, refreshView, registerViewLock, setPlayerView } from "./view-lock.mjs";
import { registerRecent } from "./recent.mjs";
import { registerStageHold } from "./stage-hold.mjs";
import { hasUnsavedPreset, onLightPresetsChanged, registerLightPresets, savePreset } from "./light-presets.mjs";
import {
  CARDS_HOOK, addHiddenToCast, getShownCards, hideAllCards, moveShownCard, onCardLayoutChanged, onShownCardsChanged,
  registerCardLayer, removeAllCards, removeCastCard, setShownCardHidden, toggleShownCard, toggleSpeakingCard
} from "./card-layer.mjs";
import {
  addHiddenToDraft, discardDraft, getDraft, isPlanning, moveDraftCard, onCardDraftChanged, removeDraftCard,
  setDraftCardHidden, showDraft, startDraft, toggleDraftCard, toggleDraftSpeaking
} from "./card-draft.mjs";
import { registerSidebarCollapse } from "./sidebar-collapse.mjs";
import { applyBarsMode, onMacroBarSettingChanged, registerBottomBars, toggleBars } from "./bottom-bars.mjs";
import {
  HANDOUT_HOOK, HANDOUT_NAMES_HOOK, closeHandout, getHandoutNames, getShownHandout, onCloseHandoutKey,
  onHandoutLayoutChanged, onShownHandoutChanged, registerHandoutLayer, setHandoutName, showHandout, toggleShownHandout
} from "./handout-layer.mjs";
import { groupSettings, showStageScene } from "./settings-layout.mjs";
import { getHistory, onCardHistoryChanged, restoreHistory } from "./card-history.mjs";
import {
  deleteDialog, editDialog, findDialog, getDialogs, onDialogsChanged, saveDialog, showDialog
} from "./dialogs.mjs";
import { getKnownTags, getTags, getTagMap, onTagsChanged, updateTags } from "./tag-store.mjs";
import {
  GM_DATA_HOOK, changeGMData, flushGMData, getGMData, getGMDataState, onGMDataLocationChanged, registerGMData,
  retryGMData
} from "./gm-data.mjs";
import {
  getThumbnailStatus, invalidateThumbnails, loadThumbnails, onThumbRevisionsChanged, refreshThumbnailPlan,
  requestThumbnails, thumbStore
} from "./thumbnails.mjs";
import { SESSION_ORDER_HOOK } from "./session-order.mjs";
import { isOpen } from "./apps/app-state.mjs";
import { notifyError } from "./notify.mjs";

/* -------------------------------------------- */
/*  The GM's windows, loaded only for GMs       */
/* -------------------------------------------- */

/** @type {Promise<typeof import("./apps/gm-apps.mjs")>|null} */
let gmApps = null;

/**
 * Load the GM's windows (apps/gm-apps.mjs) and their stylesheet, once. Players get null and load nothing: the
 * browsers, the session strip, the quick search and the settings windows are the GM's alone. Started in `setup`, the
 * first hook with `game.user`; everything that opens a window waits for it.
 * @returns {Promise<typeof import("./apps/gm-apps.mjs")|null>}
 */
function loadGMApps() {
  if ( !game.user?.isGM ) return Promise.resolve(null);
  gmApps ??= Promise.all([import("./apps/gm-apps.mjs"), loadGMStyles()]).then(([apps]) => apps);
  return gmApps;
}

/**
 * Run something with the GM's windows; null for players.
 * @template T
 * @param {(apps: typeof import("./apps/gm-apps.mjs")) => T} fn
 * @returns {Promise<Awaited<T>|null>}
 */
async function withGMApps(fn) {
  const apps = await loadGMApps();
  return apps ? fn(apps) : null;
}

/**
 * Load the stylesheet of the GM's windows (styles/stagecraft-gm.css) into the cascade layer "modules", the way
 * Foundry's main page imports the stylesheets of modules (`@import … layer(modules)`), so it ranks like
 * stagecraft.css. A style element fires "load" once its import is in.
 * @returns {Promise<void>}
 */
function loadGMStyles() {
  return new Promise((resolve, reject) => {
    const style = document.createElement("style");
    style.id = `${MODULE_ID}-gm-styles`;
    const href = foundry.utils.getRoute(`modules/${MODULE_ID}/styles/stagecraft-gm.css`);
    style.textContent = `@import url("${href}") layer(modules);`;
    style.addEventListener("load", () => resolve(), {once: true});
    style.addEventListener("error", () => reject(new Error(`${MODULE_ID} | The GM stylesheet could not be loaded.`)),
      {once: true});
    document.head.append(style);
  });
}

/**
 * A settings menu whose window is one of the GM's: Foundry needs an ApplicationV2 class when the menu is registered
 * and does `new menu.type()` and `render` on a click; this stand-in loads the windows and opens the real one.
 * @param {string} name  The window's class in apps/gm-apps.mjs.
 * @returns {typeof foundry.applications.api.ApplicationV2}
 */
function gmMenu(name) {
  return class GMMenu extends foundry.applications.api.ApplicationV2 {
    /** @override */
    async render() {
      return withGMApps(apps => new apps[name]().render({force: true}));
    }
  };
}

Hooks.once("setup", () => {
  hideGMClientSettings();
  loadGMApps()?.catch(err => console.error(`${MODULE_ID} | The GM windows could not be loaded.`, err));
});

Hooks.once("init", () => {
  console.log(`${MODULE_ID} | Initializing`);
  registerSettings({
    onStageConfigChange: invalidateStageIndex,
    // The variant pattern applies to every index.
    onVariantPatternChange: () => {
      for ( const index of MEDIA_INDEXES ) index.invalidate();
    },
    onThumbConfigChange: invalidateThumbnails, onTagsChange: onTagsChanged,
    onPinnedChange: () => Hooks.callAll(`${MODULE_ID}.pinnedFiltersUpdated`),
    onDismissedChange: onDismissedChanged,
    onStageSceneChange: () => {
      onStageSceneChanged();
      refreshView();
    },
    onStageNamesChange: onStageNamesChanged,
    onStageFitChange: refreshView,
    onStageColorsChange: onStageColorsChanged,
    onCardConfigChange: () => cardIndex.invalidate(),
    onHandoutConfigChange: () => handoutIndex.invalidate(),
    onShownCardsChange: onShownCardsChanged,
    onCardLayoutChange: onCardLayoutChanged,
    onLightPresetsChange: onLightPresetsChanged,
    onCardDraftChange: onCardDraftChanged,
    onCollapseSidebarChange: () => Hooks.callAll(`${MODULE_ID}.collapseSidebarUpdated`),
    onDialogsChange: onDialogsChanged,
    onCardHistoryChange: onCardHistoryChanged,
    onStageTransitionChange: () => Hooks.callAll(`${MODULE_ID}.stageTransitionUpdated`),
    onGMDataLocationChange: () => onGMDataLocationChanged()
      .catch(err => console.error(`${MODULE_ID} | GM data could not be loaded from the new place.`, err)),
    onSessionStripLayoutChange: () => withGMApps(apps => apps.SessionStrip.markHotbar()),
    // Switched off: a running recording stops, and the download is offered as after any stop.
    onSessionLogChange: () => onSessionLogSettingChanged()
      .then(name => name && withGMApps(apps => apps.offerDownload(name)))
      .catch(err => console.error(`${MODULE_ID} | The session log could not be stopped.`, err)),
    onNameTagsChange: onNameTagsSettingChanged,
    onShownHandoutChange: onShownHandoutChanged,
    onHandoutLayoutChange: onHandoutLayoutChanged,
    onHandoutBrowserLayoutChange: () => Hooks.callAll(HANDOUT_BROWSER_LAYOUT_HOOK),
    onMacroBarChange: onMacroBarSettingChanged,
    onMacroBarToggledChange: applyBarsMode
  });
  registerViewLock();
  applyBarsMode();
  // Every user, players included (unbound by default): switch the macro bar between the setting and "Always Shown".
  game.keybindings.register(MODULE_ID, "toggleMacroBar", {
    name: "STAGECRAFT.Keybindings.toggleMacroBar.Name",
    hint: "STAGECRAFT.Keybindings.toggleMacroBar.Hint",
    editable: [],
    onDown: toggleBars
  });
  // Keys for the GM, unbound by default (Configure Controls): end the dialog (empty the cast), end the speaker.
  game.keybindings.register(MODULE_ID, "endDialog", {
    name: "STAGECRAFT.Keybindings.EndDialog.Name",
    hint: "STAGECRAFT.Keybindings.EndDialog.Hint",
    editable: [],
    restricted: true,
    onDown: () => {
      if ( !getShownCards().cards.length ) return false;
      removeAllCards().catch(err => notifyError(err));
      return true;
    }
  });
  game.keybindings.register(MODULE_ID, "endSpeaker", {
    name: "STAGECRAFT.Keybindings.EndSpeaker.Name",
    hint: "STAGECRAFT.Keybindings.EndSpeaker.Hint",
    editable: [],
    restricted: true,
    onDown: () => {
      if ( !getShownCards().speaking ) return false;
      toggleSpeakingCard(null).catch(err => notifyError(err));
      return true;
    }
  });
  // Take the shown handout away (GM): a key of the GM's choice (unbound by default), and Escape while no window has
  // the focus. Before Foundry's own Escape (close windows, main menu), which runs only when this one is not used.
  game.keybindings.register(MODULE_ID, "closeHandout", {
    name: "STAGECRAFT.Keybindings.CloseHandout.Name",
    hint: "STAGECRAFT.Keybindings.CloseHandout.Hint",
    uneditable: [{key: "Escape"}],
    editable: [],
    restricted: true,
    precedence: CONST.KEYBINDING_PRECEDENCE.NORMAL,
    onDown: onCloseHandoutKey
  });
  // In planning mode: show the draft (unbound by default, like the keys above).
  game.keybindings.register(MODULE_ID, "showDraft", {
    name: "STAGECRAFT.Keybindings.ShowDraft.Name",
    hint: "STAGECRAFT.Keybindings.ShowDraft.Hint",
    editable: [],
    restricted: true,
    onDown: () => {
      if ( !getDraft()?.cards.length ) return false;
      showDraft().catch(err => notifyError(err));
      return true;
    }
  });
  // Open or close the stage, card and handout browsers and the session strip, like their buttons (unbound by default).
  for ( const {key, app: appName, id} of BROWSER_TOOLS ) {
    game.keybindings.register(MODULE_ID, key, {
      name: `STAGECRAFT.Keybindings.${key}.Name`,
      hint: `STAGECRAFT.Keybindings.${key}.Hint`,
      editable: [],
      restricted: true,
      onDown: () => {
        const app = openBrowser(id);
        if ( app ) app.close();
        else withGMApps(apps => apps[appName].open()).catch(err => notifyError(err));
        return true;
      }
    });
  }
  // Open the quick search, like its button (unbound by default). While it is open, its field has the focus and Esc
  // closes it.
  game.keybindings.register(MODULE_ID, "quickSearch", {
    name: "STAGECRAFT.Keybindings.quickSearch.Name",
    hint: "STAGECRAFT.Keybindings.quickSearch.Hint",
    editable: [],
    restricted: true,
    onDown: () => {
      withGMApps(apps => apps.QuickSearch.open()).catch(err => notifyError(err));
      return true;
    }
  });
  game.settings.registerMenu(MODULE_ID, "stageScene", {
    name: "STAGECRAFT.StageScene.Menu.Name",
    label: "STAGECRAFT.StageScene.Menu.Label",
    hint: "STAGECRAFT.StageScene.Menu.Hint",
    icon: "fa-solid fa-panorama",
    type: gmMenu("StageSceneConfig"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "thumbnailCache", {
    name: "STAGECRAFT.ThumbCache.Menu.Name",
    label: "STAGECRAFT.ThumbCache.Menu.Label",
    hint: "STAGECRAFT.ThumbCache.Menu.Hint",
    icon: "fa-solid fa-images",
    type: gmMenu("ThumbnailCacheConfig"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "gmDataBackups", {
    name: "STAGECRAFT.GMData.Backups.Menu.Name",
    label: "STAGECRAFT.GMData.Backups.Menu.Label",
    hint: "STAGECRAFT.GMData.Backups.Menu.Hint",
    icon: "fa-solid fa-clock-rotate-left",
    type: gmMenu("GMDataBackups"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "sessionLogs", {
    name: "STAGECRAFT.SessionLog.Menu.Name",
    label: "STAGECRAFT.SessionLog.Menu.Label",
    hint: "STAGECRAFT.SessionLog.Menu.Hint",
    icon: "fa-solid fa-list",
    type: gmMenu("SessionLogList"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "nameTagConfig", {
    name: "STAGECRAFT.NameTags.Menu.Name",
    label: "STAGECRAFT.NameTags.Menu.Label",
    hint: "STAGECRAFT.NameTags.Menu.Hint",
    icon: "fa-solid fa-mask",
    type: gmMenu("NameTagConfig"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "handoutFrameConfig", {
    name: "STAGECRAFT.HandoutFrame.Menu.Name",
    label: "STAGECRAFT.HandoutFrame.Menu.Label",
    hint: "STAGECRAFT.HandoutFrame.Menu.Hint",
    icon: "fa-solid fa-border-all",
    type: gmMenu("HandoutFrameConfig"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "tagReview", {
    name: "STAGECRAFT.TagReview.Menu.Name",
    label: "STAGECRAFT.TagReview.Menu.Label",
    hint: "STAGECRAFT.TagReview.Menu.Hint",
    icon: "fa-solid fa-list-check",
    type: gmMenu("TagReview"),
    restricted: true
  });
  game.settings.registerMenu(MODULE_ID, "tagTransfer", {
    name: "STAGECRAFT.TagTransfer.Menu.Name",
    label: "STAGECRAFT.TagTransfer.Menu.Label",
    hint: "STAGECRAFT.TagTransfer.Menu.Hint",
    icon: "fa-solid fa-file-export",
    type: gmMenu("TagTransferConfig"),
    restricted: true
  });

  // Public API, e.g. `await game.modules.get("stagecraft").api.rescanStages()` in the console.
  game.modules.get(MODULE_ID).api = Object.freeze({
    rescanStages,
    getStageIndex,
    // The GM's windows load on first use: these return a promise, and null for players.
    openStageBrowser: () => withGMApps(apps => apps.StageBrowser.open()),
    openCardBrowser: () => withGMApps(apps => apps.CardBrowser.open()),
    openHandoutBrowser: () => withGMApps(apps => apps.HandoutBrowser.open()),
    openSessionStrip: () => withGMApps(apps => apps.SessionStrip.open()),
    openQuickSearch: () => withGMApps(apps => apps.QuickSearch.open()),
    // The session log of this browser: start, stop (without the download offer), the record button's toggle (with
    // it), the state, a recording's data by its name, the list window.
    sessionLog: Object.freeze({
      start: startRecording,
      stop: stopRecording,
      toggle: () => withGMApps(apps => apps.toggleRecording()),
      state: getRecording,
      read: name => withGMApps(apps => apps.readLog(name)),
      openList: () => withGMApps(apps => new apps.SessionLogList().render({force: true}))
    }),
    rescanCards,
    getCardIndex,
    rescanHandouts,
    getHandoutIndex,
    // The handout shown to everyone: `handout` is {key, path} (a tile of the handout browser and the image on show).
    // Names for the players by location key; setName(keys, "") removes one.
    handouts: Object.freeze({
      shown: getShownHandout,
      show: showHandout,
      toggle: toggleShownHandout,
      close: closeHandout,
      names: getHandoutNames,
      setName: setHandoutName,
      openFrameConfig: () => withGMApps(apps => new apps.HandoutFrameConfig().render({force: true}))
    }),
    stageScene: getStageScene,
    switchStage,
    // The cast: cards shown or hidden; the players see the shown ones in the order of the cast.
    cards: Object.freeze({
      shown: getShownCards,
      toggle: toggleShownCard,
      addHidden: addHiddenToCast,
      setHidden: setShownCardHidden,
      remove: removeCastCard,
      speaking: toggleSpeakingCard,
      move: moveShownCard,
      hideAll: hideAllCards,
      removeAll: removeAllCards
    }),
    // Anonymous cards: whether the players know a card's name (by its location key), "Show Name" / "Hide Name".
    names: Object.freeze({
      unknown: isNameUnknown,
      show: keys => setNamesKnown([keys].flat(), true),
      hide: keys => setNamesKnown([keys].flat(), false),
      openConfig: () => withGMApps(apps => new apps.NameTagConfig().render({force: true}))
    }),
    // Planning mode: a draft only the GM sees, shown in one step as a dialog switch.
    draft: Object.freeze({
      start: startDraft,
      get: getDraft,
      active: isPlanning,
      toggle: toggleDraftCard,
      addHidden: addHiddenToDraft,
      setHidden: setDraftCardHidden,
      remove: removeDraftCard,
      speaking: toggleDraftSpeaking,
      move: moveDraftCard,
      show: showDraft,
      discard: discardDraft
    }),
    // History "Recently shown": the last states that left the stage, newest first; restore(0) shows the latest again.
    history: Object.freeze({
      list: getHistory,
      restore: restoreHistory
    }),
    // Saved dialogs: `ref` is a dialog's id or name, e.g. `api.dialogs.show("Pilger am Brunnen")` in a macro.
    dialogs: Object.freeze({
      list: getDialogs,
      get: findDialog,
      show: ref => showDialog(ref),
      edit: editDialog,
      save: saveDialog,
      delete: deleteDialog
    }),
    presets: Object.freeze({
      // Save the lights and walls on the stage as the preset of the variant on show (none: remove its preset).
      save: () => savePreset(getStageScene(), currentEntry()),
      unsaved: () => hasUnsavedPreset(getStageScene(), currentEntry())
    }),
    tags: Object.freeze({
      get: getTags,
      all: getTagMap,
      known: getKnownTags,
      set: (path, tags) => updateTags({[path]: tags}),
      update: updateTags
    }),
    // GM data files (tags, recently shown, light presets, dialogs, stage and handout names, unknown names, revisions
    // of recreated preview images, own order of the session strip): the data of a kind ("tags", "recent", "lights",
    // "dialogs", "stage-names", "unknown-names", "handout-names", "thumb-revisions", "session-order"), replacing it
    // whole, save state, save now, try again.
    gmData: Object.freeze({
      get: getGMData,
      replace: (kind, data) => changeGMData(kind, [{op: "replace", data}]),
      state: getGMDataState,
      flush: flushGMData,
      retry: retryGMData
    }),
    thumbnails: Object.freeze({
      status: getThumbnailStatus,
      store: thumbStore,
      create: () => loadThumbnails().then(requestThumbnails)
    })
  });
});

// Keep thumbnails in step with the index: re-match after every change, create missing ones after a scan.
for ( const hook of MEDIA_INDEXES.map(index => index.hook) ) Hooks.on(hook, index => {
  refreshThumbnailPlan();
  if ( index?.origin === "scan" ) requestThumbnails();
});

/** The Stagecraft group in the scene controls. */
const CONTROL = MODULE_ID;

/** Branch v13: the hidden active tool of the Stagecraft group (see getSceneControlButtons below). */
const NO_TOOL = `${MODULE_ID}-no-tool`;

/**
 * The browsers and the session strip behind the toggles in the Stagecraft controls: a click opens one, another one
 * closes it; the toggle shows whether it is open, also when it was opened or closed another way (API, key, window
 * close button).
 */
const BROWSER_TOOLS = Object.freeze([
  {name: `${MODULE_ID}-stages`, key: "toggleStageBrowser", app: "StageBrowser", id: `${MODULE_ID}-stage-browser`,
    title: "STAGECRAFT.Browser.Control", icon: "fa-solid fa-masks-theater"},
  {name: `${MODULE_ID}-cards`, key: "toggleCardBrowser", app: "CardBrowser", id: `${MODULE_ID}-card-browser`,
    title: "STAGECRAFT.CardBrowser.Control", icon: "fa-solid fa-address-card"},
  {name: `${MODULE_ID}-handouts`, key: "toggleHandoutBrowser", app: "HandoutBrowser",
    id: `${MODULE_ID}-handout-browser`, title: "STAGECRAFT.HandoutBrowser.Control", icon: "fa-solid fa-scroll"},
  {name: `${MODULE_ID}-session-strip`, key: "toggleSessionStrip", app: "SessionStrip", id: `${MODULE_ID}-session-strip`,
    title: "STAGECRAFT.SessionStrip.Control", icon: "fa-solid fa-film"}
]);

/**
 * The open browser or strip with this window id (by id, so the GM's windows need not be loaded to ask).
 * @param {string} id
 * @returns {foundry.applications.api.ApplicationV2|null}
 */
function openBrowser(id) {
  const app = foundry.applications.instances.get(id);
  return isOpen(app) ? app : null;
}

/**
 * Set a browser toggle to the browser's state; re-render the controls only on a change.
 * @param {string} name
 * @param {boolean} open
 */
function syncBrowserTool(name, open) {
  const tool = ui.controls?.controls?.[CONTROL]?.tools?.[name];
  if ( !tool || (tool.active === open) ) return;
  tool.active = open;
  ui.controls.render();
}

for ( const {name, app} of BROWSER_TOOLS ) {
  Hooks.on(`render${app}`, () => syncBrowserTool(name, true));
  Hooks.on(`close${app}`, () => syncBrowserTool(name, false));
}

/** The "End Dialog" button in the Stagecraft controls. */
const END_DIALOG_TOOL = `${MODULE_ID}-end-dialog`;

/**
 * Enable "End Dialog" only while the cast holds cards (shown or hidden). Scene control tools have no disabled state of their own, so the
 * rendered button is set directly, after each render of the controls and each change of the shown cards.
 */
function markEndDialog() {
  const button = document.querySelector(`#scene-controls button.tool[data-tool="${END_DIALOG_TOOL}"]`);
  if ( button ) button.disabled = !getShownCards().cards.length;
}
Hooks.on("renderSceneControls", markEndDialog);
Hooks.on(CARDS_HOOK, markEndDialog);

/** The "Close handout" button in the Stagecraft controls. */
const CLOSE_HANDOUT_TOOL = `${MODULE_ID}-close-handout`;

/** Enable "Close handout" only while a handout is shown (like "End Dialog"). */
function markCloseHandout() {
  const button = document.querySelector(`#scene-controls button.tool[data-tool="${CLOSE_HANDOUT_TOOL}"]`);
  if ( button ) button.disabled = !getShownHandout();
}
Hooks.on("renderSceneControls", markCloseHandout);
Hooks.on(HANDOUT_HOOK, markCloseHandout);

// Sections in Foundry's settings window and the stage scene beside its button (scripts/settings-layout.mjs).
Hooks.on("renderSettingsConfig", (app, element) => {
  groupSettings(app, element);
  showStageScene(element, getStageScene());
});
Hooks.on(STAGE_SCENE_HOOK, () => showStageScene(document.getElementById("settings-config"), getStageScene()));

// A redraw of the canvas (every stage switch) activates the last canvas layer again, and with it its group. The
// Stagecraft group has no layer of its own, so it would jump back to Tokens; it is chosen again once the canvas is ready.
let controlChosen = false;
Hooks.on("canvasTearDown", () => { controlChosen = ui.controls?.control?.name === CONTROL; });
Hooks.on("canvasReady", () => {
  if ( controlChosen && (CONTROL in (ui.controls?.controls ?? {})) ) ui.controls.activate({control: CONTROL});
  controlChosen = false;
});

// An own group in the scene controls, below Foundry's, for the GM only: the toggles for the stage, card and handout
// browsers and the session strip, the quick search, "End Dialog", "Close handout" and the player view. It has no
// canvas layer; the layer of the previous group stays active.
Hooks.on("getSceneControlButtons", controls => {
  const tools = {};
  controls[CONTROL] = {
    name: CONTROL,
    title: "STAGECRAFT.Controls.Title",
    icon: "fa-solid fa-masks-theater",
    order: Math.max(0, ...Object.values(controls).map(c => c.order ?? 0)) + 1,
    visible: game.user.isGM,
    tools
  };
  for ( const {name, app, id, title, icon} of BROWSER_TOOLS ) {
    tools[name] = {
      name, title, icon,
      order: Object.keys(tools).length,
      toggle: true,
      active: Boolean(openBrowser(id)),
      onChange: (event, active) => {
        if ( active ) withGMApps(apps => apps[app].open()).catch(err => notifyError(err));
        else openBrowser(id)?.close();
      }
    };
  }
  // The quick search: a button, not a toggle, because the page behind it is inert while it is open.
  tools[`${MODULE_ID}-quick-search`] = {
    name: `${MODULE_ID}-quick-search`,
    title: "STAGECRAFT.QuickSearch.Control",
    icon: "fa-solid fa-magnifying-glass",
    order: Object.keys(tools).length,
    button: true,
    onChange: () => withGMApps(apps => apps.QuickSearch.open()).catch(err => notifyError(err))
  };
  // "End Dialog": empty the cast. Disabled while it is empty (see markEndDialog).
  tools[END_DIALOG_TOOL] = {
    name: END_DIALOG_TOOL,
    title: "STAGECRAFT.CardBrowser.EndDialog",
    icon: "fa-solid fa-comment-slash",
    order: Object.keys(tools).length,
    button: true,
    onChange: () => {
      if ( getShownCards().cards.length ) removeAllCards().catch(err => notifyError(err));
    }
  };
  // "Close handout": take the shown handout away. Disabled while none is shown (see markCloseHandout).
  tools[CLOSE_HANDOUT_TOOL] = {
    name: CLOSE_HANDOUT_TOOL,
    title: "STAGECRAFT.HandoutLayer.Close",
    icon: "fa-solid fa-file-circle-xmark",
    order: Object.keys(tools).length,
    button: true,
    onChange: () => closeHandout().catch(err => notifyError(err))
  };
  // The GM sees the stage scene like the players: fitted and locked. Only on the stage scene; off by default.
  tools[`${MODULE_ID}-player-view`] = {
    name: `${MODULE_ID}-player-view`,
    title: "STAGECRAFT.ViewLock.PlayerView",
    icon: "fa-solid fa-display",
    order: Object.keys(tools).length,
    toggle: true,
    active: isPlayerView(),
    onChange: (event, active) => setPlayerView(active)
  };
  // Branch v13: SceneControls needs an active tool in every group; leaving a group whose tools are all toggles and
  // buttons fails there (v14 allows none). A tool of its own that does nothing, hidden in the styles.
  tools[NO_TOOL] = {
    name: NO_TOOL,
    title: "STAGECRAFT.Controls.Title",
    icon: "fa-solid fa-masks-theater",
    order: Object.keys(tools).length
  };
  controls[CONTROL].activeTool = NO_TOOL;
});

// A GM data file changed (this GM or another): tell the parts that show it.
Hooks.on(GM_DATA_HOOK, kind => {
  if ( kind === "tags" ) {
    onTagsChanged();
    onDismissedChanged();
  }
  else if ( kind === "lights" ) onLightPresetsChanged();
  else if ( kind === "dialogs" ) onDialogsChanged();
  else if ( kind === "stage-names" ) onStageNamesChanged();
  else if ( kind === "unknown-names" ) onUnknownNamesChanged();
  else if ( kind === "handout-names" ) Hooks.callAll(HANDOUT_NAMES_HOOK);
  else if ( kind === "thumb-revisions" ) onThumbRevisionsChanged();
  else if ( kind === "session-order" ) Hooks.callAll(SESSION_ORDER_HOOK);
});

Hooks.once("ready", () => {
  // First, so the GM data files load while the rest starts (players load nothing).
  registerGMData();
  registerStageScene();
  registerStageHold();
  registerLightPresets(getStageScene);
  registerCardLayer();
  registerHandoutLayer();
  registerRecent();
  registerSidebarCollapse();
  registerBottomBars();
  registerAnonymousCards();
  registerSessionLog().catch(err => console.error(`${MODULE_ID} | The session log could not be picked up.`, err));
  registerPlayerTiming();
  // The session strip opens again if it was open at the last load in this browser; as it was, so a strip hidden with
  // the macro bar stays hidden.
  if ( game.user.isGM && getSetting("sessionStripOpen") ) {
    withGMApps(apps => apps.SessionStrip.open({restore: true}))
      .catch(err => console.error(`${MODULE_ID} | The session strip could not open.`, err));
  }
  console.log(`${MODULE_ID} | Ready`);
});
