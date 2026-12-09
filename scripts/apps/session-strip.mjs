/**
 * Session strip (GM only): a bar above the macro bar with what one session needs, so the large browsers can stay
 * closed while playing. Everything in it comes from the tags "Session:…": the stage variants of the chosen session on
 * the left, and on the right its saved dialogs, its cards or its handouts, as three tabs. The "Dialogs" tab comes
 * first while the session has a dialog, else "Cards"; a tab the GM chooses holds until another session is chosen.
 *
 * A click does what it does in the browsers: a stage is shown (with the questions about unsaved lights and the end of
 * the dialog), a card is shown or hidden (in planning mode in the draft), a dialog is shown (in planning mode loaded
 * into the draft), a handout is shown to everyone or taken away. The rings are those of the browsers: green for what the
 * players see, faint for a card hidden in the cast, dashed for the draft.
 *
 * The rows do not scroll by gesture or wheel: a sideways swipe (e.g. on a Magic Mouse) could make the browser go back
 * in its history, so the strip swallows sideways scrolling. A row wider than its room fades out where more items are
 * and pages by whole items with a pair of buttons at its top end corner, shown while the pointer is over the row or
 * the keyboard focus in it; the keyboard focus brings an item into view as well.
 *
 * Tooltips of the strip stand above it, centred on their item: Foundry places a tooltip below an item whose top
 * leaves room for it, and then pushes it up against the screen edge onto the item. The strip asks for "up" and moves
 * the tooltip, once Foundry has placed it, to just above its own top edge, so it covers nothing of the strip.
 *
 * Below the session choice, the stage, the card and the handout browser (pressed while open), "End Dialog" (only while
 * the cast holds cards) and "Close handout" (only while one is shown), as in the Stagecraft controls, so the GM need
 * not switch to that group.
 *
 * Own order: an item dragged within its row moves there (a line shows where). It lands wherever it is dropped in the
 * row, in a gap or on the padding as well (the nearest place). Near or beyond either end of the row the row scrolls
 * while dragging, faster the deeper the pointer is (lib/row-drag.mjs); the page buttons are hidden meanwhile.
 * Alt+← / Alt+→ moves the focused item a place. "Sort by Name" in an
 * item's context menu takes its row back to the order by name. Kept per session and row as GM data (session-order.mjs).
 *
 * Open or closed and the chosen session are kept in the GM's browser (client settings); the strip opens again with
 * the next load. A chosen session holds until a newer one comes up, which then takes over. No frame: it sits in
 * Foundry's interface like the macro bar and scales with it. Its left edge stays where the middle column begins; its
 * right edge ends before the sidebar and before the chat input where that floats beside it (sidebar closed, or open
 * on another tab), and follows them as they move. With the setting "The session strip replaces the macro
 * bar", the macro bar is hidden while the strip is open (the macro keys 1–0 still work: Foundry reads the bar's
 * slots, not what it shows).
 */
import { MODULE_ID } from "../constants.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import {
  cardIndex, getCardIndex, getHandoutIndex, getStageIndex, handoutIndex, stageIndex
} from "../media-index.mjs";
import { TAGS_HOOK, getTags } from "../tag-store.mjs";
import { DIALOGS_HOOK, editDialog, getDialogs, showDialog } from "../dialogs.mjs";
import { resolveDialog } from "../lib/dialogs.mjs";
import { CARDS_HOOK, getShownCards, removeAllCards, toggleShownCard } from "../card-layer.mjs";
import { DRAFT_HOOK, getDraft, isPlanning, toggleDraftCard } from "../card-draft.mjs";
import {
  STAGE_NAMES_HOOK, STAGE_SCENE_HOOK, STAGE_SWITCH_HOOK, disableTokenVision, getCurrentStage, getStageNames,
  getSwitchingPath, hidesStage, switchStage
} from "../stage-scene.mjs";
import {
  THUMBNAILS_HOOK, getThumbnailStatus, getTileImage, loadThumbnails, requestThumbnails
} from "../thumbnails.mjs";
import { MAX_SHOWN_CARDS } from "../lib/cards.mjs";
import { SESSION_PREFIX } from "../lib/sort.mjs";
import {
  SESSION_TABS, fileStem, pickSession, sessionDialogs, sessionTab, sessionValues
} from "../lib/session.mjs";
import { askEndDialog, confirmLights } from "./stage-prompts.mjs";
import { StageBrowser } from "./stage-browser.mjs";
import { markRecordButton, toggleRecording } from "./session-logs.mjs";
import { RECORDING_HOOK, SESSION_LOG_SETTING_HOOK } from "../session-log.mjs";
import { CardBrowser } from "./card-browser.mjs";
import { HandoutBrowser } from "./handout-browser.mjs";
import {
  HANDOUT_HOOK, HANDOUT_NAMES_HOOK, closeHandout, getHandoutNames, getShownHandout, toggleShownHandout
} from "../handout-layer.mjs";
import { retryFailedImages } from "./image-retry.mjs";
import {
  SESSION_ORDER_HOOK, entryKey, getSessionOrder, orderEntries, orderedSessionEntries, setSessionOrder, stepSessionKey
} from "../session-order.mjs";
import { NAME_SORT_HOOK } from "../name-sort.mjs";
import { moveKeys } from "../lib/session-order.mjs";
import { edgeScrollSpeed, rowDropPlace } from "../lib/row-drag.mjs";
import { toV13ContextEntries } from "../lib/context-menu.mjs";
import { isOpen } from "./app-state.mjs";
import { notifyError } from "../notify.mjs";
import { showBarsForStrip } from "../bottom-bars.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Card images shown on a dialog; more are counted. */
const DIALOG_THUMBS = 3;

/** Class on the body while the open strip stands in place of the macro bar (styles/stagecraft.css hides the bar). */
const REPLACES_HOTBAR = `${MODULE_ID}-strip-replaces-hotbar`;

/** Room left between the strip and the sidebar or the floating chat input, in interface pixels. */
const RIGHT_GAP = 16;

/** Foundry's elements at the right whose left edge ends the strip; the chat ones only while they float. */
const FLOATING_CHAT = ["chat-message", "chat-controls"];

/** Hooks after which the sidebar or the chat input may stand elsewhere. */
const RIGHT_HOOKS = ["collapseSidebar", "changeSidebarTab", "renderChatInput"];

/** Hooks that change what the strip lists: rendered again, a burst of them once. */
const CONTENT_HOOKS = [stageIndex.hook, cardIndex.hook, handoutIndex.hook, TAGS_HOOK, DIALOGS_HOOK, STAGE_NAMES_HOOK,
  HANDOUT_NAMES_HOOK, SESSION_ORDER_HOOK, NAME_SORT_HOOK];

/** The browsers behind the buttons below the session choice, by their action. */
const BROWSERS = Object.freeze({toggleStageBrowser: StageBrowser, toggleCardBrowser: CardBrowser,
  toggleHandoutBrowser: HandoutBrowser});

/**
 * The browser if it is open.
 * @param {typeof StageBrowser|typeof CardBrowser} cls
 */
function openBrowser(cls) {
  const app = foundry.applications.instances.get(cls.DEFAULT_OPTIONS.id);
  return isOpen(app) ? app : null;
}

/** @param {{loaded: boolean, unavailable: boolean}} status */
function thumbState(status) {
  return `${status.loaded}|${status.unavailable}`;
}

/**
 * Display name of a stage or card variant.
 * @param {{name: string, variant: string|null}} entry
 */
function entryLabel(entry) {
  return entry.variant ? `${entry.name} (${entry.variant})` : entry.name;
}

export class SessionStrip extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-session-strip`,
    classes: [MODULE_ID, "session-strip"],
    tag: "aside",
    window: {
      frame: false,
      positioned: false
    },
    actions: {
      showStage: SessionStrip.#onShowStage,
      toggleCard: SessionStrip.#onToggleCard,
      showDialog: SessionStrip.#onShowDialog,
      chooseTab: SessionStrip.#onChooseTab,
      toggleStageBrowser: SessionStrip.#onToggleBrowser,
      toggleCardBrowser: SessionStrip.#onToggleBrowser,
      toggleHandoutBrowser: SessionStrip.#onToggleBrowser,
      endDialog: SessionStrip.#onEndDialog,
      toggleHandout: SessionStrip.#onToggleHandout,
      closeHandout: SessionStrip.#onCloseHandout,
      toggleRecording: () => toggleRecording(),
      pageRow: SessionStrip.#onPageRow,
      disableTokenVision: SessionStrip.#onDisableTokenVision
    }
  };

  /** @override */
  static PARTS = {
    session: {template: `modules/${MODULE_ID}/templates/session-strip/session.hbs`},
    stages: {template: `modules/${MODULE_ID}/templates/session-strip/stages.hbs`, scrollable: [".session-strip-row"]},
    tabs: {template: `modules/${MODULE_ID}/templates/session-strip/tabs.hbs`},
    panel: {template: `modules/${MODULE_ID}/templates/session-strip/panel.hbs`, scrollable: [".session-strip-row"]}
  };

  /**
   * Open the strip (GM only) and remember that it is open. Opened by the GM while the macro bar setting hides the
   * bars, it switches them to "Always Shown" (bottom-bars.mjs); reopened after a reload it stays as it was.
   * @param {{restore?: boolean}} [options]  `restore`: reopened after a reload.
   */
  static async open({restore=false}={}) {
    if ( !game.user.isGM ) return null;
    if ( !restore ) showBarsForStrip();
    if ( !getSetting("sessionStripOpen") ) await setSetting("sessionStripOpen", true);
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    return (existing ?? new this()).render({force: true});
  }

  /**
   * Close at once. Foundry folds a closing window to `max-height: 0` and waits up to a second for the transition; the
   * strip has no frame and no transition, so its background would shrink while its content stood over the canvas.
   * @inheritDoc
   */
  close(options={}) {
    return super.close({animate: false, ...options});
  }

  /** The newest session at the last render: kept with a choice, so a newer one can take over later. */
  #newest = "";

  /** The session shown at the last render; another one resets the chosen tab. */
  #session = null;

  /** The tab the GM chose for this session; null: the default. */
  #tab = null;

  /** Whether planning mode was on at the last render (hints of the right side). */
  #planning = false;

  /** Watches the strip's width for the page buttons. */
  #resizeObserver = null;

  /** Hook registrations, removed on close. */
  #hookIds = [];

  /** Watches the sidebar and the right column, whose width changes as the sidebar opens and closes. */
  #rightObserver = null;

  /** Moves Foundry's tooltip above the strip while it belongs to an item of the strip. */
  #tooltipObserver = null;

  /** A pending fit to the room on the right (animation frame). */
  #fitFrame = null;

  /** Fit again when the window changes its size. */
  #onWindowResize = () => this.#fitSoon();

  /** Thumbnail state at the last render: a change renders again. */
  #renderedThumbState = null;

  /** @type {{row: string, key: string, size: number}|null}  The item being dragged to another place, and its width. */
  #orderDrag = null;

  /** @type {{x: number, y: number}|null}  Where the pointer was at the last dragover anywhere on the page. */
  #dragPoint = null;

  /** The frame of the scroll loop while dragging, its last time, and the part of a pixel not scrolled yet. */
  #dragFrame = null;
  #dragFrameAt = null;
  #dragCarry = 0;

  /** @type {{row: string, key: string}|null}  The item to focus after the next render (moved with the keyboard). */
  #focusOrder = null;

  /** A burst of content changes renders once. */
  #renderSoon = foundry.utils.debounce(() => {
    if ( isOpen(this) ) this.render();
  }, 50);

  /** @override */
  _insertElement(element) {
    const existing = document.getElementById(element.id);
    if ( existing ) return existing.replaceWith(element);
    // Above the macro bar, in the middle column of the interface.
    const bottom = document.getElementById("ui-bottom");
    if ( bottom ) bottom.insertBefore(element, document.getElementById("hotbar"));
    else document.body.append(element);
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const stages = getStageIndex();
    const cards = getCardIndex();
    const handouts = getHandoutIndex();
    const dialogs = getDialogs();
    const values = sessionValues(this.#tagLists(stages, cards, handouts, dialogs));
    const session = pickSession(getSetting("sessionStripSession"), values, getSetting("sessionStripNewest"));
    this.#newest = values[0] ?? "";
    if ( session !== this.#session ) this.#tab = null;
    this.#session = session;
    const names = getStageNames();
    // Each row in the session's own order; what it does not name yet follows by name, as in the browsers: by the name
    // from the file, or with the setting "Sort by Name" by the stage name or the handout's name for the players.
    const stageEntries = orderedSessionEntries(stages, session, "stages");
    const cardEntries = orderedSessionEntries(cards, session, "cards");
    const handoutNames = getHandoutNames();
    const handoutEntries = orderedSessionEntries(handouts, session, "handouts");
    const dialogList = orderEntries(sessionDialogs(dialogs, session), session, "dialogs", d => d.id);
    const tab = sessionTab({chosen: this.#tab, dialogCount: dialogList.length});
    const tag = session ? `${SESSION_PREFIX}:${session}` : "";
    const empty = key => game.i18n.format(`STAGECRAFT.SessionStrip.${key}`, {tag});
    this.#renderedThumbState = thumbState(getThumbnailStatus());
    this.#planning = isPlanning();
    return Object.assign(context, {
      idPrefix: this.id,
      label: game.i18n.localize("STAGECRAFT.SessionStrip.Label"),
      recordLabel: game.i18n.localize("STAGECRAFT.SessionLog.Button"),
      prevLabel: game.i18n.localize("STAGECRAFT.SessionStrip.Previous"),
      nextLabel: game.i18n.localize("STAGECRAFT.SessionStrip.Next"),
      tools: [
        {action: "toggleStageBrowser", icon: "fa-masks-theater",
          label: game.i18n.localize("STAGECRAFT.Browser.Control"), toggle: true},
        {action: "toggleCardBrowser", icon: "fa-address-card",
          label: game.i18n.localize("STAGECRAFT.CardBrowser.Control"), toggle: true},
        {action: "toggleHandoutBrowser", icon: "fa-scroll",
          label: game.i18n.localize("STAGECRAFT.HandoutBrowser.Control"), toggle: true},
        {action: "endDialog", icon: "fa-comment-slash", label: game.i18n.localize("STAGECRAFT.CardBrowser.EndDialog")},
        {action: "closeHandout", icon: "fa-file-circle-xmark", label: game.i18n.localize("STAGECRAFT.HandoutLayer.Close")}
      ],
      session,
      sessions: values.map(value => ({value, selected: value === session})),
      stages: this.#stageItems(stageEntries, stages, names),
      stagesEmpty: !stages ? game.i18n.localize("STAGECRAFT.SessionStrip.NoStageIndex") : empty("NoStages"),
      tabs: SESSION_TABS.map(id => ({
        id,
        selected: id === tab,
        label: game.i18n.format(`STAGECRAFT.SessionStrip.Tab.${id}`,
          {count: {dialogs: dialogList.length, cards: cardEntries.length, handouts: handoutEntries.length}[id]})
      })),
      tab,
      tabsLabel: game.i18n.format("STAGECRAFT.SessionStrip.TabsLabel", {tag}),
      dialogsTab: tab === "dialogs",
      dialogs: (tab === "dialogs") ? this.#dialogItems(dialogList) : [],
      cards: (tab === "cards") ? cardEntries.map(entry => ({...entry, label: entryLabel(entry),
        src: getTileImage(entry.path), orderKey: entryKey(entry)})) : [],
      moveHint: game.i18n.localize("STAGECRAFT.SessionStrip.MoveHint"),
      handoutsTab: tab === "handouts",
      handouts: (tab === "handouts") ? this.#handoutItems(handoutEntries, handouts, handoutNames) : [],
      sideEmpty: this.#sideEmpty(tab, {cards, handouts}, empty),
    });
  }

  /**
   * What the right side says without items: no index read yet, or nothing tagged with the session.
   * @param {string} tab
   * @param {{cards: object|null, handouts: object|null}} indexes
   * @param {(key: string) => string} empty
   */
  #sideEmpty(tab, {cards, handouts}, empty) {
    if ( (tab === "cards") && !cards ) return game.i18n.localize("STAGECRAFT.SessionStrip.NoCardIndex");
    if ( (tab === "handouts") && !handouts ) return game.i18n.localize("STAGECRAFT.SessionStrip.NoHandoutIndex");
    return empty({dialogs: "NoDialogs", cards: "NoCards", handouts: "NoHandouts"}[tab]);
  }

  /**
   * Tags of the indexed stage, card and handout files and of the saved dialogs.
   * @param {import("../media-index.mjs").MediaIndexData|null} stages
   * @param {import("../media-index.mjs").MediaIndexData|null} cards
   * @param {import("../media-index.mjs").MediaIndexData|null} handouts
   * @param {{tags: string[]}[]} dialogs
   */
  *#tagLists(stages, cards, handouts, dialogs) {
    for ( const index of [stages, cards, handouts] ) {
      for ( const entry of index?.entries ?? [] ) yield getTags(entry.path);
    }
    for ( const dialog of dialogs ) yield dialog.tags;
  }

  /**
   * The stage variants of the session. The tooltip says what a click does and names the file: "Show Harbor (Night)",
   * or with a stage name set "Show The Old Harbor (Harbor (Night))"; the label is the same without "Show".
   * @param {import("../lib/session.mjs").SessionEntry[]} entries
   * @param {import("../media-index.mjs").MediaIndexData|null} index
   * @param {Record<string, string>} names  Stage names by location key.
   */
  #stageItems(entries, index, names) {
    const files = new Map((index?.entries ?? []).map(e => [e.path, e]));
    return entries.map(entry => {
      const indexed = files.get(entry.path);
      const file = indexed ? fileStem(indexed.file, indexed.ext) : entry.name;
      const name = names[entry.key];
      return {
        ...entry,
        label: name ? `${name} (${file})` : file,
        tip: name ? game.i18n.format("STAGECRAFT.SessionStrip.StageShowNamed", {name, file})
          : game.i18n.format("STAGECRAFT.SessionStrip.StageShow", {file}),
        src: getTileImage(entry.path),
        orderKey: entryKey(entry)
      };
    });
  }

  /**
   * The handouts of the session, named like the stages: "Name (file)" with a name for the players, else the file
   * without its extension. The tooltip (show or close, with this label) follows the shown handout.
   * @param {ReturnType<typeof orderedSessionEntries>} entries
   * @param {{entries?: {path: string, file: string, ext: string}[]}|null} index
   * @param {Record<string, string>} names
   */
  #handoutItems(entries, index, names) {
    const files = new Map((index?.entries ?? []).map(e => [e.path, e]));
    return entries.map(entry => {
      const indexed = files.get(entry.path);
      const file = indexed ? fileStem(indexed.file, indexed.ext) : entryLabel(entry);
      const name = names[entry.key];
      return {...entry, label: name ? `${name} (${file})` : file, src: getTileImage(entry.path),
        orderKey: entryKey(entry)};
    });
  }

  /**
   * The dialogs of the session with up to DIALOG_THUMBS card images. The tooltip says what a click does and names the
   * persons: "Show Pilgrims at the well (Lyssa Coldrin, Aldo Brand)"; in planning mode "Load … into the draft".
   * @param {import("../lib/dialogs.mjs").SavedDialog[]} dialogs
   */
  #dialogItems(dialogs) {
    const locations = new Map((getCardIndex()?.locations ?? []).map(l => [l.key, l]));
    const key = isPlanning() ? "STAGECRAFT.SessionStrip.DialogLoad" : "STAGECRAFT.SessionStrip.DialogShow";
    return dialogs.map(dialog => {
      const {cards} = resolveDialog(dialog, locations);
      const persons = dialog.cards.map(c => locations.get(c.location)?.name ?? c.location).join(", ");
      return {
        id: dialog.id,
        orderKey: dialog.id,
        name: dialog.name,
        thumbs: cards.slice(0, DIALOG_THUMBS).map(c => ({path: c.path, src: getTileImage(c.path), hidden: c.hidden})),
        more: Math.max(0, dialog.cards.length - DIALOG_THUMBS),
        hint: game.i18n.format(key, {name: dialog.name, cards: persons})
      };
    });
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.element.setAttribute("aria-label", context.label);
    SessionStrip.markHotbar(true);
    const hooks = [
      ...CONTENT_HOOKS.map(hook => [hook, () => this.#renderSoon()]),
      [THUMBNAILS_HOOK, (status, change) => this.#onThumbnailsUpdated(status, change)],
      [CARDS_HOOK, () => this.#mark()],
      [HANDOUT_HOOK, () => this.#mark()],
      // Planning mode on or off changes the hints of the right side; a change of the draft only its rings.
      [DRAFT_HOOK, () => {
        if ( isPlanning() !== this.#planning ) this.render({parts: ["panel"]});
        else this.#mark();
      }],
      [STAGE_SCENE_HOOK, () => this.#mark()],
      [STAGE_SWITCH_HOOK, () => this.#mark()],
      ...Object.values(BROWSERS).flatMap(cls => [[`render${cls.name}`, () => this.#mark()],
        [`close${cls.name}`, () => this.#mark()]]),
      [RECORDING_HOOK, () => this.#mark()],
      [SESSION_LOG_SETTING_HOOK, () => this.#mark()],
      ...RIGHT_HOOKS.map(hook => [hook, () => this.#fitSoon()]),
      // The interface scale (a transform, which no observer sees).
      ["clientSettingChanged", key => {
        if ( key === "core.uiConfig" ) this.#fitSoon();
      }]
    ];
    this.#hookIds = hooks.map(([hook, fn]) => [hook, Hooks.on(hook, fn)]);
    // A thumbnail that fails to load is tried again, then replaced by the original.
    retryFailedImages(this.element);
    // Tooltips above the strip: "up" from Foundry, then moved to the strip's top edge after each placement.
    this.element.dataset.tooltipDirection = "UP";
    const tooltip = game.tooltip?.tooltip;
    if ( tooltip ) {
      this.#tooltipObserver = new MutationObserver(() => this.#placeTooltip());
      this.#tooltipObserver.observe(tooltip, {attributes: true, attributeFilter: ["class", "style"]});
    }
    // Sideways scrolling on the strip would reach the page and could make the browser go back in its history.
    this.element.addEventListener("wheel", event => {
      if ( Math.abs(event.deltaX) > Math.abs(event.deltaY) ) event.preventDefault();
    }, {passive: false});
    // A row moved (paging, keyboard focus) or the strip changed its width: the page buttons follow.
    this.element.addEventListener("scroll", event => {
      if ( event.target.matches?.(".session-strip-row") ) this.#markPager(event.target.closest(".session-strip-pager"));
    }, {capture: true});
    this.#resizeObserver = new ResizeObserver(() => this.#markPagers());
    this.#resizeObserver.observe(this.element);
    // The sidebar opens and closes by its width, over an animation: the strip follows it frame by frame.
    this.#rightObserver = new ResizeObserver(() => this.#fitSoon());
    for ( const id of ["sidebar", "ui-right"] ) {
      const element = document.getElementById(id);
      if ( element ) this.#rightObserver.observe(element);
    }
    window.addEventListener("resize", this.#onWindowResize);
    this.#fit();
    this.element.addEventListener("change", event => {
      if ( event.target.matches?.("select[data-role=session]") ) this.#chooseSession(event.target.value);
    });
    // The tabs: arrow keys, Home and End move the selection, which follows the focus.
    this.element.addEventListener("keydown", event => {
      const tab = event.target.closest?.("[role=tab]");
      if ( !tab ) return;
      const ids = SESSION_TABS;
      const at = ids.indexOf(tab.dataset.tab);
      const step = {ArrowRight: 1, ArrowLeft: -1, Home: -at, End: ids.length - 1 - at}[event.key];
      if ( step === undefined ) return;
      event.preventDefault();
      const rtl = getComputedStyle(this.element).direction === "rtl";
      const move = ["ArrowRight", "ArrowLeft"].includes(event.key) && rtl ? -step : step;
      this.#chooseTab(ids[(at + move + ids.length) % ids.length], {focus: true});
    });
    this.#bindOrder();
    // Entries in the v14 form; v13's ContextMenu gets them converted (lib/context-menu.mjs).
    this._createContextMenu(() => toV13ContextEntries(this.#itemContextOptions()),
      ".session-strip-item[data-order-key]", {fixed: true});
    loadThumbnails().then(() => requestThumbnails()).catch(err => {
      console.error(`${MODULE_ID} | Thumbnail cache could not be read:`, err);
    });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    this.#mark();
    this.#markPagers();
    // An item moved with the keyboard keeps the focus in its new place.
    if ( this.#focusOrder ) {
      const {row, key} = this.#focusOrder;
      const item = this.#orderItems(row).find(li => li.dataset.orderKey === key);
      if ( item ) {
        this.#focusOrder = null;
        const button = item.querySelector("button");
        button?.focus();
        this.#announceMove(item, button?.getAttribute("aria-label") ?? "");
      }
    }
  }

  /* -------------------------------------------- */
  /*  Own order                                   */
  /* -------------------------------------------- */

  /**
   * The items of a row in the order shown.
   * @param {string} row
   * @returns {HTMLElement[]}
   */
  #orderItems(row) {
    const list = this.element?.querySelector(`[data-order-row="${row}"]`);
    return list ? [...list.querySelectorAll(":scope > .session-strip-item[data-order-key]")] : [];
  }

  /** A pending announcement of a keyboard move. */
  #announceTimer = null;

  /**
   * Say where an item moved with the keyboard now stands ("Harbor (Night): place 3 of 7"). A moment later, so the
   * focus moving to the item is not read over it.
   * @param {HTMLElement} item
   * @param {string} name
   */
  #announceMove(item, name) {
    const items = [...item.parentElement.children];
    const text = game.i18n.format("STAGECRAFT.SessionStrip.Moved",
      {name, place: items.indexOf(item) + 1, count: items.length});
    clearTimeout(this.#announceTimer);
    this.#announceTimer = setTimeout(() => {
      const status = this.element?.querySelector("[data-role=order-status]");
      if ( !status ) return;
      status.textContent = "";
      requestAnimationFrame(() => status.textContent = text);
    }, 500);
  }

  /** "Sort by Name" for an item whose row has an order of its own in this session. */
  #itemContextOptions() {
    const rowOf = li => li.closest("[data-order-row]")?.dataset.orderRow;
    return [{
      label: "STAGECRAFT.SessionStrip.SortByName",
      icon: "fa-solid fa-arrow-down-a-z",
      visible: li => Boolean(this.#session && getSessionOrder(this.#session, rowOf(li)).length),
      onClick: (event, li) => this.#saveOrder(rowOf(li), null)
    }];
  }

  /**
   * Store a row's order for the shown session (the strip renders again through the GM data hook).
   * @param {string} row
   * @param {string[]|null} keys  null: back to the order by name.
   */
  async #saveOrder(row, keys) {
    if ( !this.#session || !row ) return;
    try {
      await setSessionOrder(this.#session, row, keys);
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * Where the dragged item would land in its row with the pointer at x: before the first item whose middle the pointer
   * has not reached (lib/row-drag.mjs), so anywhere in the row counts, gaps and padding included.
   * @param {string} row
   * @param {number} x
   * @returns {{key: string, after: boolean}|null}  Null where the item would stay where it is.
   */
  #placeAt(row, x) {
    const drag = this.#orderDrag;
    const items = this.#orderItems(row);
    if ( !drag || !items.length ) return null;
    const rtl = getComputedStyle(items[0]).direction === "rtl";
    const place = rowDropPlace(items.map(li => {
      const box = li.getBoundingClientRect();
      return {key: li.dataset.orderKey, start: box.left, end: box.right};
    }), x, {rtl});
    if ( !place ) return null;
    const keys = items.map(li => li.dataset.orderKey);
    const next = moveKeys(keys, [drag.key], place.key, {after: place.after});
    return (next.join("\n") === keys.join("\n")) ? null : place;
  }

  /**
   * The row of the dragged item under an event's target: the row itself, its items, gaps and padding (its pager), but
   * not another row.
   * @param {EventTarget} target
   * @returns {HTMLElement|null}
   */
  #dragRowAt(target) {
    const list = target.closest?.(".session-strip-pager")?.querySelector("[data-order-row]");
    return (list && (list.dataset.orderRow === this.#orderDrag?.row)) ? list : null;
  }

  /** Remember the pointer during a drag, wherever it is (the row also scrolls with the pointer beyond its ends). */
  #trackDrag = event => {
    this.#dragPoint = {x: event.clientX, y: event.clientY};
  };

  /**
   * One frame of the scroll while dragging: the row scrolls as fast as the pointer's place in an edge zone says, by
   * frame time; the line moves with the items under the pointer, which has not moved.
   * @param {number} time
   */
  #dragStep = time => {
    const drag = this.#orderDrag;
    if ( !drag || !this.element?.isConnected ) return this.#stopDragScroll();
    const elapsed = Math.min((time - (this.#dragFrameAt ?? time)) / 1000, 0.1);
    this.#dragFrameAt = time;
    const list = this.element?.querySelector(`[data-order-row="${drag.row}"]`);
    const point = this.#dragPoint;
    if ( list && point && (elapsed > 0) ) {
      const box = list.getBoundingClientRect();
      const distance = (edgeScrollSpeed(box, point, drag.size) * elapsed) + this.#dragCarry;
      const whole = Math.trunc(distance);
      this.#dragCarry = distance - whole;
      if ( whole ) {
        const before = list.scrollLeft;
        list.scrollLeft += whole;
        if ( list.scrollLeft === before ) this.#dragCarry = 0;
        else if ( (point.x >= box.left) && (point.x <= box.right) ) this.#markDrop(this.#placeAt(drag.row, point.x));
      }
    }
    this.#dragFrame = requestAnimationFrame(this.#dragStep);
  };

  /** End the scroll loop of a drag. */
  #stopDragScroll() {
    if ( this.#dragFrame ) cancelAnimationFrame(this.#dragFrame);
    this.#dragFrame = this.#dragFrameAt = this.#dragPoint = null;
    this.#dragCarry = 0;
    document.removeEventListener("dragover", this.#trackDrag, true);
  }

  /**
   * Show where a dragged item would land: a line before or after an item.
   * @param {{key: string, after: boolean}|null} place
   */
  #markDrop(place) {
    const marked = this.element.querySelectorAll(".session-strip-item:is(.drop-before, .drop-after)");
    for ( const item of marked ) {
      item.classList.remove("drop-before", "drop-after");
    }
    if ( !place || !this.#orderDrag ) return;
    const item = this.#orderItems(this.#orderDrag.row).find(li => li.dataset.orderKey === place.key);
    item?.classList.add(place.after ? "drop-after" : "drop-before");
  }

  /**
   * Drag and drop and Alt+arrow keys of the rows, bound once (the rows are rendered again, the strip stays).
   * Only within a row; an own data type, so Foundry's drop handlers (canvas, macro bar) take nothing of it.
   */
  #bindOrder() {
    const root = this.element;
    const itemOf = target => target.closest?.(".session-strip-item[data-order-key]") ?? null;
    root.addEventListener("dragstart", event => {
      const item = itemOf(event.target);
      const row = item?.closest("[data-order-row]")?.dataset.orderRow;
      if ( !item || !row ) return;
      this.#orderDrag = {row, key: item.dataset.orderKey, size: item.getBoundingClientRect().width};
      this.#stopDragScroll();
      document.addEventListener("dragover", this.#trackDrag, true);
      this.#dragFrame = requestAnimationFrame(this.#dragStep);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-stagecraft-order", item.dataset.orderKey);
      item.classList.add("dragging");
      root.classList.add("ordering");
      game.tooltip?.deactivate();
    });
    root.addEventListener("dragover", event => {
      const drag = this.#orderDrag;
      if ( !drag ) return;
      if ( !this.#dragRowAt(event.target) ) return this.#markDrop(null);
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      this.#markDrop(this.#placeAt(drag.row, event.clientX));
    });
    root.addEventListener("drop", event => {
      const drag = this.#orderDrag;
      if ( !drag || !this.#dragRowAt(event.target) ) return;
      event.preventDefault();
      event.stopPropagation();
      const place = this.#placeAt(drag.row, event.clientX);
      this.#markDrop(null);
      if ( !place ) return;
      const keys = this.#orderItems(drag.row).map(li => li.dataset.orderKey);
      const next = moveKeys(keys, [drag.key], place.key, {after: place.after});
      if ( next.join("\n") !== keys.join("\n") ) this.#saveOrder(drag.row, next);
    });
    root.addEventListener("dragend", () => {
      this.#orderDrag = null;
      this.#stopDragScroll();
      root.classList.remove("ordering");
      for ( const item of root.querySelectorAll(".session-strip-item.dragging") ) item.classList.remove("dragging");
      this.#markDrop(null);
    });
    // Alt+← / Alt+→ on an item: one place back or forward. Not passed on, so Foundry does not pan the canvas.
    root.addEventListener("keydown", async event => {
      if ( !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key) ) return;
      const item = itemOf(event.target);
      const row = item?.closest("[data-order-row]")?.dataset.orderRow;
      if ( !item || !row || !this.#session ) return;
      event.preventDefault();
      event.stopPropagation();
      const rtl = getComputedStyle(item).direction === "rtl";
      const step = ((event.key === "ArrowRight") !== rtl) ? 1 : -1;
      const keys = this.#orderItems(row).map(li => li.dataset.orderKey);
      this.#focusOrder = {row, key: item.dataset.orderKey};
      try {
        if ( !await stepSessionKey(this.#session, row, keys, item.dataset.orderKey, step) ) this.#focusOrder = null;
      } catch ( err ) {
        this.#focusOrder = null;
        notifyError(err);
      }
    });
  }

  /**
   * Foundry placed its tooltip: for an item of the strip, its bottom edge goes to just above the strip's top edge (the
   * same gap Foundry keeps to an item), centred on the item as Foundry put it.
   */
  #placeTooltip() {
    const tooltip = game.tooltip.tooltip;
    if ( !tooltip.classList.contains("active") || !this.element?.contains(game.tooltip.element) ) return;
    const gap = game.tooltip.constructor.TOOLTIP_MARGIN_PX ?? 5;
    const bottom = `${Math.round(window.innerHeight - this.element.getBoundingClientRect().top + gap)}px`;
    // Our own change is observed as well: only write when it differs.
    if ( (tooltip.style.bottom === bottom) && !tooltip.style.top ) return;
    tooltip.style.top = "";
    tooltip.style.bottom = bottom;
  }

  /**
   * Hide the macro bar while the strip is open, if the GM chose so (client setting); show it again otherwise.
   * @param {boolean} [open]  Whether the strip is open; by default whether it is open now.
   */
  static markHotbar(open) {
    const app = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    const replaces = (open ?? isOpen(app)) && game.user.isGM && Boolean(getSetting("sessionStripReplacesHotbar"));
    document.body.classList.toggle(REPLACES_HOTBAR, replaces);
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    SessionStrip.markHotbar(false);
    this.#orderDrag = null;
    this.#stopDragScroll();
    for ( const [hook, id] of this.#hookIds ) Hooks.off(hook, id);
    this.#hookIds = [];
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
    this.#rightObserver?.disconnect();
    this.#rightObserver = null;
    this.#tooltipObserver?.disconnect();
    this.#tooltipObserver = null;
    window.removeEventListener("resize", this.#onWindowResize);
    cancelAnimationFrame(this.#fitFrame);
    this.#fitFrame = null;
    this.#tab = null;
    this.#session = null;
    if ( getSetting("sessionStripOpen") ) setSetting("sessionStripOpen", false).catch(err => console.error(err));
  }

  /** Fit to the room on the right in the next frame; changes until then are fitted once. */
  #fitSoon() {
    if ( this.#fitFrame !== null ) return;
    this.#fitFrame = requestAnimationFrame(() => {
      this.#fitFrame = null;
      this.#fit();
    });
  }

  /**
   * End the strip before the sidebar and before the chat input where it floats beside the sidebar. The strip lies in
   * the middle column, which Foundry scales with the interface; the width is set in its own pixels.
   */
  #fit() {
    const element = this.element;
    const column = element?.isConnected ? element.parentElement : null;
    if ( !column?.offsetWidth ) return;
    const box = column.getBoundingClientRect();
    const scale = box.width / column.offsetWidth;
    const notifications = document.getElementById("chat-notifications");
    const right = [document.getElementById("sidebar"),
      ...FLOATING_CHAT.map(id => document.getElementById(id)).filter(e => e && notifications?.contains(e))]
      .filter(e => e?.checkVisibility())
      .map(e => e.getBoundingClientRect())
      .filter(r => r.width && (r.left < box.right))
      .map(r => r.left);
    if ( !right.length ) {
      element.style.removeProperty("--session-strip-max-inline-size");
      return;
    }
    const room = ((Math.min(...right) - box.left) / scale) - RIGHT_GAP;
    element.style.setProperty("--session-strip-max-inline-size", `${Math.max(0, Math.floor(room))}px`);
  }

  /**
   * A thumbnail was made: put it into its items; a new listing or cache place renders the strip again.
   * @param {{loaded: boolean, unavailable: boolean}} status
   * @param {{path: string, url: string}|null} change
   */
  #onThumbnailsUpdated(status, change) {
    if ( !this.element?.isConnected ) return;
    if ( thumbState(status) !== this.#renderedThumbState ) return this.#renderSoon();
    if ( !change ) return;
    for ( const media of this.element.querySelectorAll(".session-strip-media[data-original]") ) {
      if ( media.dataset.original !== change.path ) continue;
      let img = media.querySelector("img");
      if ( !img ) {
        img = document.createElement("img");
        Object.assign(img, {alt: "", decoding: "async"});
        media.replaceChildren(img);
      }
      img.src = change.url;
    }
  }

  /**
   * Mark what the players see and what the draft holds, without rendering: the stage on show and the one being
   * switched to, the cards of the cast (shown or hidden) and of the draft, the dialog shown or loaded into the draft.
   */
  #mark() {
    // Not `this.rendered`: that is false while any part re-renders, and these DOM updates must still run.
    if ( !this.element?.isConnected ) return;
    const current = getCurrentStage()?.variantPath ?? null;
    const switching = getSwitchingPath();
    for ( const button of this.element.querySelectorAll("[data-action=showStage]") ) {
      const on = button.dataset.path === current;
      button.closest(".session-strip-item")?.classList.toggle("current", on);
      if ( on ) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      if ( switching && (button.dataset.path === switching) ) button.setAttribute("aria-busy", "true");
      else button.removeAttribute("aria-busy");
    }
    const live = getShownCards();
    const draft = getDraft();
    const find = (state, button) => state?.cards.find(c => (c.key === button.dataset.key)
      && (c.path === button.dataset.path));
    for ( const button of this.element.querySelectorAll("[data-action=toggleCard]") ) {
      const shown = find(live, button);
      const drafted = find(draft, button);
      const item = button.closest(".session-strip-item");
      item?.classList.toggle("current", Boolean(shown) && !shown.hidden);
      item?.classList.toggle("cast", Boolean(shown?.hidden));
      item?.classList.toggle("drafted", Boolean(drafted));
      const working = draft ? drafted : shown;
      const on = Boolean(working) && !working.hidden;
      button.setAttribute("aria-pressed", String(on));
      // The tooltip says what a click does: "Show Mafer Greatjaw" or "Hide Mafer Greatjaw" (in planning mode: in the
      // draft). An open tooltip of this card shows the new text at once.
      const key = `STAGECRAFT.SessionStrip.Card${draft ? "Draft" : ""}${on ? "Hide" : "Show"}`;
      const text = game.i18n.format(key, {name: button.dataset.name ?? ""});
      if ( button.dataset.tooltipText !== text ) {
        button.dataset.tooltipText = text;
        if ( game.tooltip.element === button ) game.tooltip.activate(button);
      }
    }
    for ( const button of this.element.querySelectorAll("[data-action=showDialog]") ) {
      const item = button.closest(".session-strip-item");
      const on = live.dialog === button.dataset.id;
      item?.classList.toggle("current", on);
      item?.classList.toggle("drafted", Boolean(draft) && (draft.dialog === button.dataset.id));
      if ( on ) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
    this.element.classList.toggle("planning", Boolean(draft));
    for ( const [action, cls] of Object.entries(BROWSERS) ) {
      const button = this.element.querySelector(`[data-action=${action}]`);
      button?.setAttribute("aria-pressed", String(Boolean(openBrowser(cls))));
    }
    const handout = getShownHandout();
    for ( const button of this.element.querySelectorAll("[data-action=toggleHandout]") ) {
      const on = (handout?.key === button.dataset.key) && (handout.path === button.dataset.path);
      button.closest(".session-strip-item")?.classList.toggle("current", on);
      button.setAttribute("aria-pressed", String(on));
      // The tooltip says what a click does: "Show Letter" or "Close Letter".
      const text = game.i18n.format(`STAGECRAFT.SessionStrip.Handout${on ? "Close" : "Show"}`,
        {name: button.dataset.name ?? ""});
      if ( button.dataset.tooltipText !== text ) {
        button.dataset.tooltipText = text;
        if ( game.tooltip.element === button ) game.tooltip.activate(button);
      }
    }
    const endDialog = this.element.querySelector("[data-action=endDialog]");
    if ( endDialog ) endDialog.disabled = !live.cards.length;
    const close = this.element.querySelector("[data-action=closeHandout]");
    if ( close ) close.disabled = !handout;
    const vision = this.element.querySelector(".session-strip-vision");
    if ( vision ) vision.hidden = !hidesStage();
    markRecordButton(this.element.querySelector("[data-action=toggleRecording]"));
  }

  /** Show or dim the page buttons of every row. */
  #markPagers() {
    if ( !this.element?.isConnected ) return;
    for ( const pager of this.element.querySelectorAll(".session-strip-pager") ) this.#markPager(pager);
  }

  /**
   * The page buttons of a row: there only while the row is wider than its room, dimmed at its start or end. The row
   * fades out at the side where more items are (classes "more-start", "more-end").
   * @param {HTMLElement|null} pager
   */
  #markPager(pager) {
    const row = pager?.querySelector(".session-strip-row");
    if ( !row ) return;
    const overflows = row.scrollWidth > row.clientWidth + 1;
    const atStart = row.scrollLeft <= 1;
    const atEnd = row.scrollLeft + row.clientWidth >= row.scrollWidth - 1;
    row.classList.toggle("more-start", overflows && !atStart);
    row.classList.toggle("more-end", overflows && !atEnd);
    for ( const button of pager.querySelectorAll("[data-action=pageRow]") ) {
      button.hidden = !overflows;
      const back = Number(button.dataset.direction) < 0;
      button.setAttribute("aria-disabled", String(back ? atStart : atEnd));
    }
  }

  /**
   * Page a row by whole items: forward, the first item cut off at the end becomes the first one shown; back, the
   * first item cut off at the start becomes the last one shown.
   * @param {HTMLElement} row
   * @param {number} direction  1 forward, -1 back.
   */
  #pageRow(row, direction) {
    const box = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    const padStart = parseFloat(style.paddingInlineStart) || 0;
    const padEnd = parseFloat(style.paddingInlineEnd) || 0;
    // Item edges in the row's scroll coordinates.
    const items = [...row.children].map(item => {
      const r = item.getBoundingClientRect();
      return {start: r.left - box.left + row.scrollLeft, end: r.right - box.left + row.scrollLeft};
    });
    // What is shown reaches to the clip edges, the padding included.
    const shownStart = row.scrollLeft;
    const shownEnd = row.scrollLeft + row.clientWidth;
    let left;
    if ( direction > 0 ) {
      const next = items.find(i => i.end > shownEnd + 1);
      left = next ? next.start - padStart : row.scrollWidth;
    }
    else {
      const previous = items.findLast(i => i.start < shownStart - 1);
      left = previous ? previous.end + padEnd - row.clientWidth : 0;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollTo({left: Math.max(0, left), behavior: reduce ? "instant" : "smooth"});
  }

  /**
   * Show another session; its tab starts at the default again.
   * @param {string} value
   */
  async #chooseSession(value) {
    this.#tab = null;
    await setSetting("sessionStripSession", value);
    await setSetting("sessionStripNewest", this.#newest);
    await this.render();
  }

  /**
   * Show a tab of the right side: the tabs change in place (so the focus stays where it is or moves to the tab),
   * only the panel is built again.
   * @param {string} tab
   * @param {{focus?: boolean}} [options]  Move the focus to the tab (keyboard).
   */
  async #chooseTab(tab, {focus=false} = {}) {
    if ( !SESSION_TABS.includes(tab) ) return;
    this.#tab = tab;
    for ( const button of this.element.querySelectorAll("[role=tab]") ) {
      const selected = button.dataset.tab === tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      if ( selected && focus ) button.focus();
    }
    await this.render({parts: ["panel"]});
  }

  /** Turn token vision of the stage scene off. @this {SessionStrip} */
  static async #onDisableTokenVision() {
    try {
      await disableTokenVision();
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A stage of the session: show it, after the questions about unsaved lights and the end of the dialog.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onShowStage(event, target) {
    const path = target.dataset.path;
    if ( !path ) return;
    try {
      if ( !(await confirmLights(path)) ) return;
      const endDialog = await askEndDialog(path);
      if ( endDialog === null ) return;
      await switchStage(path, {endDialog}); // Accepts only paths from the index.
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A card of the session: show it or hide it in the cast, or switch to this variant; in planning mode in the draft.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onToggleCard(event, target) {
    const {key, path} = target.dataset;
    if ( !key || !path ) return;
    try {
      const done = isPlanning() ? await toggleDraftCard({key, path}) : await toggleShownCard({key, path});
      if ( !done ) ui.notifications.warn("STAGECRAFT.CardBrowser.TooMany", {format: {max: MAX_SHOWN_CARDS}});
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A handout of the session: show it to everyone, or take it away if it is the one on show.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onToggleHandout(event, target) {
    const {key, path} = target.dataset;
    if ( !key || !path ) return;
    try {
      await toggleShownHandout({key, path});
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * "Close handout", like the button in the Stagecraft controls.
   * @this {SessionStrip}
   */
  static async #onCloseHandout() {
    try {
      await closeHandout();
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A dialog of the session: show it (with its stage); in planning mode load it into the draft.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onShowDialog(event, target) {
    const id = target.dataset.id;
    if ( !id ) return;
    try {
      if ( isPlanning() ) await editDialog(id);
      else await showDialog(id, {beforeStageSwitch: confirmLights});
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * The stage, the card or the handout browser below the session choice: open it, or close it if it is open.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onToggleBrowser(event, target) {
    const cls = BROWSERS[target.dataset.action];
    if ( !cls ) return;
    const app = openBrowser(cls);
    if ( app ) await app.close();
    else await cls.open();
  }

  /**
   * A page button beside a row.
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onPageRow(event, target) {
    const row = target.closest(".session-strip-pager")?.querySelector(".session-strip-row");
    if ( !row || (target.getAttribute("aria-disabled") === "true") ) return;
    this.#pageRow(row, Number(target.dataset.direction) || 1);
  }

  /**
   * "End Dialog": empty the cast, like the button in the Stagecraft controls.
   * @this {SessionStrip}
   */
  static async #onEndDialog() {
    if ( !getShownCards().cards.length ) return;
    try {
      await removeAllCards();
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * @this {SessionStrip}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onChooseTab(event, target) {
    if ( target.getAttribute("aria-selected") === "true" ) return;
    await this.#chooseTab(target.dataset.tab);
  }
}
