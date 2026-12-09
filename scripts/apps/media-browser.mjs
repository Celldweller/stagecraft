/**
 * Shared base of the stage browser, the card browser and the handout browser (GM only): image tiles with tag labels,
 * filter bar with suggestions and chips, selection for tagging, rescan, thumbnails.
 *
 * Rendering notes:
 * - Tiles show thumbnails from the cache folder only (see thumbnails.mjs). A tile without thumbnail shows a
 *   placeholder until its thumbnail is created in the background; originals are loaded only if that fails.
 * - Tiles beyond the first screenful get `content-visibility: auto` (see styles/stagecraft.css).
 * - Filtering only toggles `hidden` on existing tiles (the stage browser also swaps the shown variant);
 *   it never re-renders the grid. The logic lives in lib/filter.mjs.
 * - The sort order (lib/sort.mjs) is applied when the grid renders; a new choice moves the existing tiles instead
 *   of re-rendering them. Grouped, a heading item stands before each group's first tile in the same list, so
 *   selection, deferral and tag fitting work on the tiles as before.
 * - All file and folder names reach the DOM through escaped Handlebars output `{{ }}` only.
 * - DOM updates outside `_onRender` check `this.element?.isConnected`, not `this.rendered`: the latter is false
 *   while any part re-renders.
 *
 * Subclasses set `static KIND`, the parts, their own actions, and implement `_prepareTiles`.
 */
import { MODULE_ID } from "../constants.mjs";
import { indexOf } from "../media-index.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import {
  DEFAULT_SCOPES, chipId, collectFilterValues, exactFilter, filterTerms, matchesFilter, normalizeChips, normalizeScopes,
  parseFilterInput, shownVariant, suggestFilters, withChip
} from "../lib/filter.mjs";
import {
  SESSION_PREFIX, SORT_MODES, groupPrefixes, isDefaultSort, normalizeSort, sortRecords
} from "../lib/sort.mjs";
import { toV13ContextEntries } from "../lib/context-menu.mjs";
import { readWindowPosition } from "../lib/window-position.mjs";
import { BROWSER_VIEWS, DEFAULT_BROWSER_VIEW, isListView, normalizeView, showsThumbnails } from "../lib/browser-view.mjs";
import { splitTag, tagKind } from "../lib/tags.mjs";
import { TAGS_HOOK, getTagOrder } from "../tag-store.mjs";
import { getRecent } from "../recent.mjs";
import { GM_DATA_STATE_HOOK, getGMDataState, retryGMData } from "../gm-data.mjs";
import { TagEditor } from "./tag-editor.mjs";
import { markRecordButton, toggleRecording } from "./session-logs.mjs";
import { RECORDING_HOOK, SESSION_LOG_SETTING_HOOK } from "../session-log.mjs";
import { TileTagFitter } from "./tile-tag-fit.mjs";
import { hideImagePeek, showImagePeek } from "./image-peek.mjs";
import {
  THUMBNAILS_HOOK, getThumbnailStatus, getTileImage, loadThumbnails, recreateThumbnails, requestThumbnails
} from "../thumbnails.mjs";
import { retryFailedImages } from "./image-retry.mjs";
import { notifyError } from "../notify.mjs";
import { PLAYER_VIEW_HOOK, isPlayerView } from "../view-lock.mjs";
import { SESSION_ORDER_HOOK, moveSessionLocation, sessionLocationRanks } from "../session-order.mjs";
import { NAME_SORT_HOOK, sortsByCustomName } from "../name-sort.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Per kind of browser: its client settings (window, sort, view) and the prefix of its element ids. */
const KIND_CONFIG = Object.freeze({
  stages: Object.freeze({window: "stageBrowserWindow", sort: "stageBrowserSort", view: "stageBrowserView",
    idPrefix: "stage"}),
  cards: Object.freeze({window: "cardBrowserWindow", sort: "cardBrowserSort", view: "cardBrowserView",
    idPrefix: "card"}),
  handouts: Object.freeze({window: "handoutBrowserWindow", sort: "handoutBrowserSort", view: "handoutBrowserView",
    idPrefix: "handout"})
});

/** Tiles rendered without deferral; roughly the first screenful at default window size. */
export const EAGER_TILES = 24;

/** How long the pointer rests on a name in the list without preview images before its image shows (ms). */
const ROW_PREVIEW_DELAY = 400;

/** @param {import("../thumbnails.mjs").ThumbnailStatus} status */
function thumbState(status) {
  return `${status.loaded}|${status.unavailable}`;
}

/**
 * Display data of a tag label: the value as text, the full tag as tooltip, the prefix for the colour.
 * @param {string} tag
 */
export function tagLabel(tag) {
  return {tag, text: splitTag(tag).value, kind: tagKind(tag)};
}

/**
 * Variants of a location (stage) or person (card): buttons for the tile and entries for the filter record.
 * @param {import("../lib/filenames.mjs").StageLocation} location
 * @returns {{buttons: {label: string, path: string, isBase: boolean}[],
 *   records: {key: string, label: string, path: string}[]}}
 */
export function tileVariants(location) {
  const baseLabel = game.i18n.localize("STAGECRAFT.Browser.BaseVariant");
  const buttons = location.variants.map(v => ({
    label: v.variant ?? baseLabel,
    path: v.preferred.path,
    isBase: v.variant === null
  }));
  const records = location.variants.map((v, i) => ({
    key: v.variant === null ? "" : v.variant.toLocaleLowerCase("en"), label: buttons[i].label, path: buttons[i].path
  }));
  return {buttons, records};
}

/** Icons of the chip types, the same as the tile badges. */
const CHIP_ICONS = Object.freeze({tag: "fa-tags", variant: "fa-layer-group"});

/** Hook fired when the pinned chips changed (world setting, any GM). */
const PINNED_HOOK = `${MODULE_ID}.pinnedFiltersUpdated`;

/**
 * Remove a tile's image, so the dummy shows (the thumbnail is not there yet).
 * @param {HTMLElement} media
 */
export function clearImage(media) {
  media.querySelector("img")?.remove();
}

/**
 * The save state of the GM data in words: the state, the kinds that are not saved, and what a click does.
 * @param {"loading"|"error"|"pending"|"saved"} state
 * @param {Record<string, {phase: string, lockReason: string|null, pending: number, saving: boolean,
 *   failures: number}>} kinds
 * @returns {{label: string, details: string[], click: string|null}}
 */
function saveStateText(state, kinds) {
  const name = kind => game.i18n.localize(`STAGECRAFT.GMData.Kind.${kind}`);
  const details = [];
  for ( const [kind, k] of Object.entries(kinds) ) {
    if ( k.phase === "locked" ) details.push(game.i18n.format("STAGECRAFT.GMData.Detail.locked", {kind: name(kind),
      reason: k.lockReason ?? ""}));
    else if ( k.failures ) details.push(game.i18n.format("STAGECRAFT.GMData.Detail.failed", {kind: name(kind),
      count: k.failures}));
    else if ( k.phase === "loading" ) details.push(game.i18n.format("STAGECRAFT.GMData.Detail.loading", {kind: name(kind)}));
    else if ( k.pending || k.saving ) details.push(game.i18n.format("STAGECRAFT.GMData.Detail.pending", {kind: name(kind),
      count: k.pending}));
  }
  return {
    label: game.i18n.localize(`STAGECRAFT.GMData.State.${state}`),
    details,
    click: (state === "error") ? game.i18n.localize("STAGECRAFT.GMData.Click.error") : null
  };
}

/**
 * Put an image into a tile's media box, or replace an earlier one. The image goes right after the dummy icon,
 * so it covers the icon once loaded and stays below the badge. Built with DOM properties, never HTML strings.
 * @param {HTMLElement} media
 * @param {string} url
 */
export function showImage(media, url) {
  let img = media.querySelector("img");
  if ( !img ) {
    img = document.createElement("img");
    Object.assign(img, {alt: "", width: 320, height: 180, loading: "lazy", decoding: "async"});
    const dummy = media.querySelector(".stage-tile-dummy");
    if ( dummy ) dummy.after(img);
    else media.prepend(img);
  }
  img.src = url;
}

export class MediaBrowser extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    classes: [MODULE_ID, "media-browser"],
    tag: "section",
    window: {resizable: true},
    position: {width: 960, height: 720},
    actions: {
      rescan: MediaBrowser.#onRescan,
      resetWindow: MediaBrowser.#onResetWindow,
      toggleTile: MediaBrowser.#onToggleTile,
      pinChip: MediaBrowser.#onPinChip,
      removeChip: MediaBrowser.#onRemoveChip,
      toggleChip: MediaBrowser.#onToggleChip,
      toggleSelecting: MediaBrowser.#onToggleSelecting,
      clearSelection: MediaBrowser.#onClearSelection,
      selectAll: MediaBrowser.#onSelectAll,
      editTags: MediaBrowser.#onEditTags,
      toggleHeaderSetting: MediaBrowser.#onToggleHeaderSetting,
      saveGMData: MediaBrowser.#onSaveGMData,
      toggleRecording: () => toggleRecording()
    }
  };

  /** Which index the browser shows. @type {"stages"|"cards"|"handouts"} */
  static KIND = "stages";

  /** Localization section with this browser's own texts; missing keys fall back to "Browser". */
  static I18N = "Browser";

  /** Search scopes offered in the scope popover. */
  static SCOPES = ["name", "variants", "tags", "folders"];

  /** Open the single instance of this browser, or bring it to the front. A new one opens where it was last left. */
  static open() {
    const existing = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if ( existing ) return existing.render({force: true});
    const position = readWindowPosition(getSetting(this.WINDOW_SETTING));
    return new this(position ? {position} : {}).render({force: true});
  }

  /** Client setting with the place and size of this browser's window. */
  static get WINDOW_SETTING() {
    return KIND_CONFIG[this.KIND].window;
  }

  /** Current search query; kept across re-renders. */
  #query = "";

  /** Whether a rescan is running. */
  #scanning = false;

  /** Hook ids, removed on close. */
  #hookIds = [];

  /** Thumbnail state the grid was rendered with; a change re-renders the grid once. */
  #renderedThumbState = "";

  /** Selected tile keys (for tagging); kept across re-renders, cleared on close. */
  #selected = new Set();

  /** Key of the last single selection; the start of a Shift+click range. */
  #anchor = null;

  /** Selection mode: a plain click selects instead of the browser's main action. */
  #selecting = false;

  /** @type {import("../lib/filter.mjs").Chip[]|null}  Active chips; the pinned ones on first render. */
  #chips = null;

  /** @type {Map<string, import("../lib/filter.mjs").FilterRecord>}  Filter data by tile key. */
  #records = new Map();

  /** Fits the tag labels of each tile into one line. */
  #tagFitter = new TileTagFitter();

  /**
   * The list "recently shown" the order is based on: taken when the browser opens and when a sort is chosen, so a
   * switch while the browser is open does not move the tile under the pointer.
   * @type {import("../lib/sort.mjs").RecentEntry[]|null}
   */
  #recent = null;

  /** @type {{value: string|null, keys: string[]}[]}  Groups of the grid (empty unless grouped). */
  #groups = [];

  /**
   * The session the tiles were last put into its own order for (sort "Manual"); null without a session chip,
   * undefined in the other sorts. Another one sorts again.
   * @type {string|null|undefined}
   */
  #manualSession = undefined;

  /** @type {string|null}  Key of the tile being dragged to another place (sort "Manual"). */
  #orderDrag = null;

  /** @type {HTMLElement|null}  The image shown while the pointer rests on a name (list without preview images). */
  #rowPreview = null;

  /** @type {ReturnType<typeof collectFilterValues>}  Tags (and variants) with counts, for suggestions. */
  #filterValues = [];

  /** Current suggestions and the highlighted one (-1 = none). */
  #suggestions = [];
  #active = -1;

  /** @returns {"stages"|"cards"|"handouts"} */
  get kind() {
    return this.constructor.KIND;
  }

  /** The index behind this browser. */
  get mediaIndex() {
    return indexOf(this.kind);
  }

  /** Prefix of element ids, so the browsers can be open at once. */
  get idPrefix() {
    return `${MODULE_ID}-${KIND_CONFIG[this.kind].idPrefix}`;
  }

  /**
   * Localize a browser text: this browser's own section first, then the shared "Browser" section.
   * @param {string} key
   * @param {object} [data]
   * @returns {string}
   */
  _t(key, data) {
    const own = `STAGECRAFT.${this.constructor.I18N}.${key}`;
    const id = game.i18n.has(own) ? own : `STAGECRAFT.Browser.${key}`;
    return data ? game.i18n.format(id, data) : game.i18n.localize(id);
  }

  /** Pinned chips of this browser. */
  #pinnedChips() {
    return normalizeChips(getSetting("pinnedFilters")?.[this.kind]);
  }

  /**
   * Tiles and filter records of the index. Implemented by the subclasses.
   * @abstract
   * @param {import("../media-index.mjs").MediaIndexData|null} index
   * @param {{selected: Set<string>}} state
   * @returns {{tiles: object[], records: Map<string, import("../lib/filter.mjs").FilterRecord>}}
   */
  _prepareTiles(index, state) {
    throw new Error("A subclass must implement _prepareTiles");
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const index = this.mediaIndex.get();
    const {root} = this.mediaIndex.location();
    const keys = new Set((index?.locations ?? []).map(l => l.key));
    for ( const key of this.#selected ) if ( !keys.has(key) ) this.#selected.delete(key);
    this.#chips ??= this.#pinnedChips();
    const prepared = this._prepareTiles(index, {selected: this.#selected});
    this.#records = prepared.records;
    const gridSession = this.#manualSession;
    const tiles = this.#orderTiles(prepared.tiles);
    // Sort "Manual": only a rendered grid stands in the order just worked out. A render of other parts (a new chip)
    // keeps the session the grid shows, so #applyFilter sees a changed session chip and sorts again.
    if ( !options.parts?.includes("grid") ) this.#manualSession = gridSession;
    this.#renderedThumbState = thumbState(getThumbnailStatus());
    this.#filterValues = collectFilterValues([...this.#records.values()]);
    const scopes = normalizeScopes(getSetting("searchScopes"));
    const pinned = new Set(this.#pinnedChips().map(chipId));
    return Object.assign(context, {
      idPrefix: this.idPrefix,
      searchPlaceholder: this._t("SearchPlaceholder"),
      filterHint: this._t("FilterHint"),
      infoTooltip: this.#infoWithSaveState(this.#infoHelp = this.#infoTooltip(index), getGMDataState()),
      selectModeHint: this._t("SelectModeHint"),
      view: this.#viewState(),
      views: this.#viewContext(),
      list: isListView(this._view),
      listThumbs: isListView(this._view) && showsThumbnails(this._view),
      sort: this.#sortContext(),
      peekLabel: game.i18n.localize("STAGECRAFT.Browser.Peek"),
      scopes: this.constructor.SCOPES.map(key => ({
        key, checked: scopes[key], label: game.i18n.localize(`STAGECRAFT.Filter.Scope.${key}`)
      })),
      chips: this.#chips.map(chip => {
        const isPinned = pinned.has(chipId(chip));
        const type = game.i18n.localize(`STAGECRAFT.Filter.Type.${chip.type}`);
        return {
          ...chip,
          kind: (chip.type === "tag") ? tagLabel(chip.value).kind : "variant",
          icon: CHIP_ICONS[chip.type],
          typeLabel: chip.exclude ? game.i18n.format("STAGECRAFT.Filter.Excluded", {type}) : type,
          toggleLabel: game.i18n.format(chip.exclude ? "STAGECRAFT.Filter.Include" : "STAGECRAFT.Filter.Exclude",
            {value: chip.value}),
          pinned: isPinned,
          pinLabel: game.i18n.format(isPinned ? "STAGECRAFT.Filter.Unpin" : "STAGECRAFT.Filter.Pin", {value: chip.value}),
          removeLabel: game.i18n.format("STAGECRAFT.Filter.Remove", {value: chip.value})
        };
      }),
      tiles,
      total: tiles.length,
      hasRoot: Boolean(root),
      hasIndex: Boolean(index),
      noRoot: this._t("NoRoot"),
      noIndex: this._t("NoIndex"),
      noImages: this._t("NoImages"),
      scanning: this.#scanning,
      selecting: this.#selecting,
      selectedCount: this.#selected.size,
      selectionActions: this._selectionActions(),
      headerActions: this._headerActions(),
      viewFilters: this._viewFilters(),
      headerToggles: this._headerToggles().map(t => ({...t, checked: Boolean(getSetting(t.setting)),
        playersOnly: this.#togglePlayersOnly(t), tooltip: this.#toggleTooltip(t)})),
      showSelection: this.#selecting || (this.#selected.size > 0),
      query: this.#query,
      truncated: index?.truncated ?? false,
      errorCount: index?.errors?.length ?? 0
    });
  }

  /**
   * Hooks of the subclass, registered on first render and removed on close.
   * @returns {Array<[string, Function]>}
   */
  _browserHooks() {
    return [];
  }

  /** Parts re-rendered when the stored tags change. */
  _tagParts() {
    return ["grid"];
  }

  /**
   * The index changed (scan, cache restore, settings). Re-renders by default.
   * @param {import("../media-index.mjs").MediaIndexData|null} index
   */
  _onIndexUpdated(index) {
    this.render();
  }

  /**
   * The entries are written in the v14 form; v13's ContextMenu gets them converted (lib/context-menu.mjs). Entries
   * other modules add through the hooks see the v13 form.
   * @inheritDoc
   */
  _createContextMenu(handler, selector, options) {
    return super._createContextMenu(() => toV13ContextEntries(handler()), selector, options);
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this._createContextMenu(() => this.#tileContextOptions(), ".stage-tile", {fixed: true});
    // A tile's thumbnail that fails to load is tried again, then replaced by the original.
    retryFailedImages(this.element);
    // A click on a tag label of a tile adds that tag to the filter, instead of what a click on the tile does (show,
    // select). Caught before Foundry's actions; the labels sit inside the tile button, so they are not buttons.
    this.element.addEventListener("click", event => {
      const label = event.target.closest?.(".stage-tile-tag[data-tag]");
      if ( !label || !this.element.contains(label) ) return;
      event.preventDefault();
      event.stopPropagation();
      this.#addTagFilter(label.dataset.tag);
    }, {capture: true});
    // Moved or resized by the GM: remember place and size for the next opening. Only the GM's own drag on the title
    // bar or the resize handle counts, not the positioning when the window opens.
    let framing = false;
    this.element.addEventListener("pointerdown", event => {
      const target = event.target;
      framing = Boolean(target.closest?.(".window-resize-handle")
        || (target.closest?.(".window-header") && !target.closest(".header-control")));
    }, {capture: true});
    this.element.addEventListener("pointerup", () => {
      if ( !framing ) return;
      framing = false;
      this.#saveWindowPosition();
    }, {capture: true});
    // Escape with a menu of the window open (search scopes, card position) closes only that menu: Foundry would
    // otherwise close the whole window, menu and all.
    this.element.addEventListener("keydown", event => {
      if ( event.key !== "Escape" ) return;
      const open = this.element.querySelector("[popover]:popover-open");
      if ( !open ) return;
      event.preventDefault();
      event.stopPropagation();
      this._closePopover(open);
    });
    const hooks = [
      [this.mediaIndex.hook, index => this._onIndexUpdated(index)],
      [THUMBNAILS_HOOK, (status, change) => this.#onThumbnailsUpdated(status, change)],
      [TAGS_HOOK, () => this.render({parts: this._tagParts()})],
      [PINNED_HOOK, () => this.render({parts: ["filters"]})],
      [`${MODULE_ID}.collapseSidebarUpdated`, () => this.#markHeaderToggles()],
      [PLAYER_VIEW_HOOK, () => this.#markHeaderToggles()],
      [GM_DATA_STATE_HOOK, state => this.#markSaveState(state)],
      [RECORDING_HOOK, () => this.#markRecording()],
      [SESSION_LOG_SETTING_HOOK, () => this.#markRecording()],
      [SESSION_ORDER_HOOK, () => {
        if ( this.#manualSession ) this.#reorder();
      }],
      [NAME_SORT_HOOK, () => {
        if ( this.element?.isConnected ) this.#reorder();
      }],
      ...this._browserHooks()
    ];
    this.#hookIds = hooks.map(([hook, fn]) => [hook, Hooks.on(hook, fn)]);
    this.#markRecording();
    this.#bindOrder();
    // The thumbnail listing may have finished while the window rendered, before its hooks were registered (e.g. right
    // after a rescan, which starts the listing): render the grid once with the thumbnails it missed.
    if ( thumbState(getThumbnailStatus()) !== this.#renderedThumbState ) this.render({parts: ["grid"]});
    this.#loadThumbnails();
  }

  /**
   * Sort "Manual" with a session chip: a tile dragged onto another one moves there with all its variants of the
   * session (before it in the tile's first half, after it in the second); Alt+← / Alt+→ moves the focused tile past
   * its visible neighbour. Changes the own order of the session strip. Bound once to the window (the grid is new on
   * every render); the card browser's drag onto the cast stays its own (another drop target).
   */
  #bindOrder() {
    const root = this.element;
    const tileOf = target => target.closest?.(".stage-browser-grid .stage-tile[data-key]") ?? null;
    const place = (tile, event) => {
      if ( tile.dataset.key === this.#orderDrag ) return null;
      const box = tile.getBoundingClientRect();
      // A list runs downwards: the upper or the lower half of a row.
      if ( isListView(this._view) ) return {key: tile.dataset.key, after: event.clientY > box.top + (box.height / 2)};
      const rtl = getComputedStyle(tile).direction === "rtl";
      const second = event.clientX > box.left + (box.width / 2);
      return {key: tile.dataset.key, after: rtl ? !second : second};
    };
    const mark = target => {
      for ( const tile of root.querySelectorAll(".stage-tile:is(.drop-before, .drop-after)") ) {
        tile.classList.remove("drop-before", "drop-after");
      }
      if ( !target ) return;
      const tile = root.querySelector(`.stage-browser-grid .stage-tile[data-key="${CSS.escape(target.key)}"]`);
      tile?.classList.add(target.after ? "drop-after" : "drop-before");
    };
    const run = async fn => {
      try {
        await fn();
      } catch ( err ) {
        notifyError(err);
      }
    };
    root.addEventListener("dragstart", event => {
      const tile = tileOf(event.target);
      if ( !tile || !this.#canOrder() ) return;
      this.#orderDrag = tile.dataset.key;
      tile.classList.add("dragging");
      // Also a move within the grid; the card browser adds its own data for the cast.
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("application/x-stagecraft-order", tile.dataset.key);
    });
    root.addEventListener("dragover", event => {
      if ( !this.#orderDrag ) return;
      const tile = tileOf(event.target);
      if ( !tile ) return mark(null);
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      mark(place(tile, event));
    });
    root.addEventListener("drop", event => {
      const key = this.#orderDrag;
      const tile = tileOf(event.target);
      if ( !key || !tile ) return;
      event.preventDefault();
      event.stopPropagation();
      const target = place(tile, event);
      mark(null);
      const session = this.#chipSession();
      if ( !target || !session ) return;
      run(() => moveSessionLocation(this.mediaIndex.get(), session, this.kind, key, target.key,
        {after: target.after}));
    });
    root.addEventListener("dragend", () => {
      this.#orderDrag = null;
      for ( const tile of root.querySelectorAll(".stage-tile.dragging") ) tile.classList.remove("dragging");
      mark(null);
    });
    root.addEventListener("keydown", event => {
      // In the list also Alt+↑ / Alt+↓, as it runs downwards.
      const vertical = ["ArrowUp", "ArrowDown"].includes(event.key) && isListView(this._view);
      if ( !event.altKey || !(vertical || ["ArrowLeft", "ArrowRight"].includes(event.key)) ) return;
      const tile = tileOf(event.target);
      const session = this.#chipSession();
      if ( !tile || !session || !this.#canOrder() ) return;
      event.preventDefault();
      event.stopPropagation();
      const rtl = getComputedStyle(tile).direction === "rtl";
      const step = vertical ? ((event.key === "ArrowDown") ? 1 : -1)
        : (((event.key === "ArrowRight") !== rtl) ? 1 : -1);
      const shown = [...tile.parentElement.querySelectorAll(":scope > .stage-tile[data-key]:not([hidden])")];
      const neighbour = shown[shown.indexOf(tile) + step];
      if ( !neighbour ) return;
      const focused = event.target;
      run(async () => {
        await moveSessionLocation(this.mediaIndex.get(), session, this.kind, tile.dataset.key,
          neighbour.dataset.key, {after: step > 0});
        // Moved in place by the order hook; append (without moveBefore) loses the focus.
        if ( focused.isConnected && (document.activeElement !== focused) ) focused.focus({preventScroll: true});
        tile.scrollIntoView({block: "nearest", inline: "nearest"});
        const visible = [...tile.parentElement.querySelectorAll(":scope > .stage-tile[data-key]:not([hidden])")];
        const status = this.element?.querySelector("[data-role=sort-status]");
        if ( status ) status.textContent = game.i18n.format("STAGECRAFT.SessionStrip.Moved", {
          name: this.#records.get(tile.dataset.key)?.name ?? tile.dataset.key,
          place: visible.indexOf(tile) + 1, count: visible.length
        });
      });
    });
  }

  /** List the cache folder (once) and create missing thumbnails in the background. */
  #loadThumbnails() {
    loadThumbnails().then(() => requestThumbnails()).catch(err => {
      console.error(`${MODULE_ID} | Thumbnail cache could not be read:`, err);
    });
  }

  /**
   * After the grid rendered; for DOM marks of the subclass.
   * @protected
   */
  _onRenderGrid() {}

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    if ( options.parts.includes("header") ) {
      this.#bindFilterInput();
      this.#markSaveState(getGMDataState(), {announce: false});
    }
    this.element.dataset.view = this._view;
    if ( options.parts.includes("grid") ) this.#renderGroups();
    this.#applyFilter();
    this.#showThumbnailProgress(getThumbnailStatus());
    this.element.classList.toggle("selecting", this.#selecting);
    if ( options.parts.includes("grid") ) {
      const grid = this.element.querySelector(".stage-browser-grid");
      if ( grid ) {
        this.#tagFitter.attach(grid, this.element.querySelector(".stage-browser-body"), EAGER_TILES);
        this.#bindVariantPreview(grid);
        this.#bindTilePeek(grid);
        this.#bindRowPreview(grid);
      }
      else this.#tagFitter.detach();
      this.#markDraggable();
      this._onRenderGrid();
    }
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    this.#saveState = null;
    this.#tagFitter.detach();
    hideImagePeek();
    this.#rowPreview?.remove();
    this.#rowPreview = null;
    this.#selected.clear();
    this.#anchor = null;
    this.#selecting = false;
    this.#chips = null;
    this.#recent = null;
    this.#groups = [];
    this.#manualSession = undefined;
    this.#orderDrag = null;
    for ( const [hook, id] of this.#hookIds ) Hooks.off(hook, id);
    this.#hookIds = [];
  }

  /**
   * React to thumbnail progress without re-rendering: swap in new thumbnails and update the progress bar.
   * @param {import("../thumbnails.mjs").ThumbnailStatus} status
   * @param {{path: string, url: string}|null} change
   */
  #onThumbnailsUpdated(status, change) {
    if ( !this.element?.isConnected ) return;
    // The listing was dropped (cache location or generation changed): read the new folder and fill it.
    if ( !status.loaded ) this.#loadThumbnails();
    // First listing, changed cache location or upload failure: render the grid once.
    if ( thumbState(status) !== this.#renderedThumbState ) this.render({parts: ["grid"]});
    else if ( change ) {
      for ( const media of this.element.querySelectorAll(".stage-tile-media[data-original]") ) {
        if ( media.dataset.original === change.path ) showImage(media, change.url);
      }
    }
    this.#showThumbnailProgress(status);
  }

  /** @param {import("../thumbnails.mjs").ThumbnailStatus} status */
  #showThumbnailProgress(status) {
    const box = this.element.querySelector("[data-role=thumbs]");
    if ( !box ) return;
    box.hidden = !status.running;
    const progress = box.querySelector("progress");
    progress.max = Math.max(status.total, 1);
    progress.value = status.done + status.failed;
    box.querySelector("[data-role=thumbs-count]").textContent = game.i18n.format("STAGECRAFT.Thumbs.Progress", {
      done: status.done + status.failed, total: status.total
    });
  }

  /* -------------------------------------------- */
  /*  View: tiles or a list                       */
  /* -------------------------------------------- */

  /**
   * The view in force: tiles, a list, or a list without preview images.
   * @returns {"tiles"|"list"|"list-plain"}
   * @protected
   */
  get _view() {
    return normalizeView(getSetting(KIND_CONFIG[this.kind].view));
  }

  /** @returns {string}  The view in force, as text. */
  #viewLabel() {
    return game.i18n.localize(`STAGECRAFT.Filter.View.${this._view}`);
  }

  /** Data of the view fieldset in the scope popover. */
  #viewContext() {
    const view = this._view;
    return BROWSER_VIEWS.map(value => ({
      value, label: game.i18n.localize(`STAGECRAFT.Filter.View.${value}`), checked: value === view
    }));
  }

  /** A view was chosen: store it, render the tiles or rows anew, say so once. */
  async #onViewChange() {
    const view = normalizeView(this.element.querySelector("input[name=view]:checked")?.value);
    await setSetting(KIND_CONFIG[this.kind].view, view);
    if ( !this.element?.isConnected ) return;
    this.#hideRowPreview();
    await this.render({parts: ["grid"]});
    this.element.querySelector(".stage-browser-body")?.scrollTo({top: 0});
    this.#markViewButton();
    const status = this.element.querySelector("[data-role=sort-status]");
    if ( status ) status.textContent = game.i18n.format("STAGECRAFT.Filter.ViewStatus", {view: this.#viewLabel()});
  }

  /**
   * List without preview images: resting the pointer on a name shows that one image (its thumbnail) beside it,
   * until the pointer leaves, a button is pressed or the list scrolls. The magnifier stays the way for the keyboard.
   * Delegated on the grid, which is new on every render.
   * @param {HTMLElement} grid
   */
  #bindRowPreview(grid) {
    if ( this._view !== "list-plain" ) return;
    // The text of a row lets the pointer through to the image button below it (a click there shows the entry), so
    // the pointer is never "over" a name; where it is comes from the boxes of the name's parts instead.
    let timer = null;
    let current = null;
    const hide = () => {
      clearTimeout(timer);
      timer = null;
      current = null;
      this.#hideRowPreview();
    };
    grid.addEventListener("pointermove", event => {
      const name = MediaBrowser.#rowNameAt(event);
      if ( name === current ) return;
      hide();
      if ( !name ) return;
      current = name;
      timer = setTimeout(() => this.#showRowPreview(name), ROW_PREVIEW_DELAY);
    });
    grid.addEventListener("pointerleave", hide);
    grid.addEventListener("pointerdown", hide);
    grid.closest(".stage-browser-body")?.addEventListener("scroll", hide, {passive: true});
  }

  /**
   * The name of a list row under the pointer: the name itself or the file name after it, not the empty rest of the
   * line.
   * @param {PointerEvent} event
   * @returns {HTMLElement|null}
   */
  static #rowNameAt(event) {
    const name = event.target.closest?.(".stage-row")?.querySelector(".stage-row-name");
    if ( !name ) return null;
    for ( const part of name.children ) {
      const box = part.getBoundingClientRect();
      if ( (event.clientX >= box.left) && (event.clientX <= box.right) && (event.clientY >= box.top)
        && (event.clientY <= box.bottom) ) return name;
    }
    return null;
  }

  /**
   * Show the image of a row beside its name (see #bindRowPreview). Nothing while its thumbnail is pending.
   * @param {HTMLElement} name
   */
  #showRowPreview(name) {
    const tile = name.closest(".stage-tile");
    const path = tile?.querySelector(".stage-tile-preview")?.dataset.path;
    const url = path ? this._tileImage(path) : null;
    if ( !url || !this.element?.isConnected || !name.isConnected ) return;
    let preview = this.#rowPreview;
    if ( !preview?.isConnected ) {
      // In the top layer, so the scrolling list does not clip it; decoration only (the magnifier is the accessible
      // way to the image).
      preview = this.#rowPreview = document.createElement("div");
      preview.className = "stage-row-preview";
      preview.popover = "manual";
      preview.setAttribute("aria-hidden", "true");
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      // Placed once its size is known (above the name if it does not fit below).
      img.addEventListener("load", () => this.#placeRowPreview());
      preview.append(img);
      this.element.append(preview);
    }
    this.#rowPreviewAnchor = name;
    const img = preview.querySelector("img");
    if ( img.getAttribute("src") !== url ) img.src = url;
    if ( !preview.matches(":popover-open") ) preview.showPopover();
    this.#placeRowPreview();
  }

  /** @type {HTMLElement|null}  The name the row preview belongs to. */
  #rowPreviewAnchor = null;

  /** Put the row preview below the row of its name (so the row stays readable), or above it if there is no room. */
  #placeRowPreview() {
    const preview = this.#rowPreview;
    const anchor = this.#rowPreviewAnchor;
    if ( !preview?.matches(":popover-open") || !anchor?.isConnected ) return;
    const gap = 4;
    const row = (anchor.closest(".stage-row") ?? anchor).getBoundingClientRect();
    const {width, height} = preview.getBoundingClientRect();
    const below = row.bottom + gap;
    const top = ((below + height) <= window.innerHeight) ? below : Math.max(gap, row.top - gap - height);
    const left = Math.min(Math.max(gap, anchor.getBoundingClientRect().left), window.innerWidth - width - gap);
    preview.style.top = `${Math.round(top)}px`;
    preview.style.left = `${Math.round(left)}px`;
  }

  /** Hide the row preview. */
  #hideRowPreview() {
    this.#rowPreviewAnchor = null;
    if ( this.#rowPreview?.matches(":popover-open") ) this.#rowPreview.hidePopover();
  }

  /* -------------------------------------------- */
  /*  Sort order                                  */
  /* -------------------------------------------- */

  /** Client setting with this browser's sort choice. */
  get #sortSetting() {
    return KIND_CONFIG[this.kind].sort;
  }

  /** @returns {string[]}  Prefixes offered for grouping: the tag order, then the others used by the tiles. */
  #groupPrefixes() {
    return groupPrefixes(getTagOrder(), [...this.#records.values()].flatMap(r => r.tags));
  }

  /**
   * The sort in force: the stored choice, or "name" if it groups by a prefix that is not offered here (another
   * world, a changed tag order). The prefix is spelled as offered.
   * @returns {import("../lib/sort.mjs").SortChoice}
   */
  #sortChoice() {
    const choice = normalizeSort(getSetting(this.#sortSetting));
    const prefix = this.#groupPrefixes().find(p => p.toLowerCase() === choice.prefix.toLowerCase());
    if ( choice.mode !== "group" ) return {...choice, prefix: prefix ?? choice.prefix};
    return prefix ? {mode: "group", prefix} : {mode: "name", prefix: choice.prefix};
  }

  /** @returns {string}  The sort in force, as text ("Session, newest first", "Grouped by Location"). */
  #sortLabel() {
    const {mode, prefix} = this.#sortChoice();
    return (mode === "group") ? game.i18n.format("STAGECRAFT.Filter.SortGrouped", {prefix})
      : game.i18n.localize(`STAGECRAFT.Filter.Sort.${mode}`);
  }

  /** Data of the sort fieldset in the scope popover. */
  #sortContext() {
    const choice = this.#sortChoice();
    return {
      prefixLabel: game.i18n.localize("STAGECRAFT.Filter.SortPrefix"),
      modes: SORT_MODES.map(mode => ({
        value: mode,
        label: game.i18n.localize(`STAGECRAFT.Filter.Sort.${mode}`),
        checked: mode === choice.mode,
        prefixes: (mode === "group")
          ? this.#groupPrefixes().map(value => ({value, selected: value === choice.prefix})) : null
      }))
    };
  }

  /**
   * State of the scope button: highlighted while the sort or the search scopes differ from the default; the label
   * names the sort, and the scopes if they differ.
   * @returns {{active: boolean, label: string}}
   */
  #viewState() {
    const scopes = normalizeScopes(getSetting("searchScopes"));
    const customScopes = Object.entries(DEFAULT_SCOPES).some(([key, value]) => scopes[key] !== value);
    const parts = [
      game.i18n.localize("STAGECRAFT.Filter.Scopes"),
      game.i18n.format("STAGECRAFT.Filter.SortCurrent", {sort: this.#sortLabel()})
    ];
    if ( customScopes ) {
      const on = this.constructor.SCOPES.filter(key => scopes[key])
        .map(key => game.i18n.localize(`STAGECRAFT.Filter.Scope.${key}`));
      parts.push(game.i18n.format("STAGECRAFT.Filter.ScopesCurrent", {
        scopes: on.length ? on.join(", ") : game.i18n.localize("STAGECRAFT.Filter.ScopesNone")
      }));
    }
    const filters = this._viewFilters().filter(f => f.checked);
    if ( filters.length ) parts.push(filters.map(f => f.label).join(", "));
    const customView = this._view !== DEFAULT_BROWSER_VIEW;
    if ( customView ) parts.push(game.i18n.format("STAGECRAFT.Filter.ViewCurrent", {view: this.#viewLabel()}));
    return {active: customScopes || !isDefaultSort(this.#sortChoice()) || (filters.length > 0) || customView,
      label: parts.join(" · ")};
  }

  /** Save state last shown on the info button, to announce only a change to an error and back. */
  #saveState = null;

  /** The help part of the info tooltip (HTML), without the save state. */
  #infoHelp = "";

  /**
   * The info tooltip with the save state of the GM data: first while something waits or failed, else last.
   * @param {string} help  HTML.
   * @param {ReturnType<typeof getGMDataState>} snapshot
   * @returns {string}  HTML for `data-tooltip-html`.
   */
  #infoWithSaveState(help, {state, kinds}) {
    const esc = foundry.utils.escapeHTML;
    const {label, details, click} = saveStateText(state, kinds);
    const items = [label, ...details, ...(click ? [click] : [])];
    const section = `<section data-state="${esc(state)}"><h4>${esc(game.i18n.localize("STAGECRAFT.Settings.Groups.GMData"))}`
      + `</h4><ul>${items.map(item => `<li>${esc(item)}</li>`).join("")}</ul></section>`;
    return ((state === "error") || (state === "pending")) ? section + help : help + section;
  }

  /**
   * Show on the info button whether the GM data is saved: its colour (and after an error its symbol), its label
   * and its tooltip. Announces only a change to an error and back, not every change between "pending" and "saved".
   * @param {ReturnType<typeof getGMDataState>} snapshot
   * @param {{announce?: boolean}} [options]
   */
  #markSaveState(snapshot, {announce=true}={}) {
    const button = this.element?.querySelector(".stage-browser-info");
    if ( !button ) return;
    const {state} = snapshot;
    button.dataset.state = state;
    button.classList.toggle("fa-circle-info", state !== "error");
    button.classList.toggle("fa-circle-exclamation", state === "error");
    const info = game.i18n.localize("STAGECRAFT.Browser.Info");
    const quiet = (state === "saved") || (state === "loading");
    button.setAttribute("aria-label", quiet ? info : `${info} – ${saveStateText(state, snapshot.kinds).label}`);
    button.dataset.tooltipHtml = this.#infoWithSaveState(this.#infoHelp, snapshot);
    const previous = this.#saveState;
    this.#saveState = state;
    if ( !announce || (previous === null) || ((state === "error") === (previous === "error")) ) return;
    if ( (state !== "error") && (state !== "saved") ) return;
    const status = this.element.querySelector("[data-role=save-status]");
    if ( status ) status.textContent = game.i18n.localize(`STAGECRAFT.GMData.Announce.${state}`);
  }

  /** Show the state of the scope button without re-rendering the header (its popover may be open). */
  #markViewButton() {
    const button = this.element?.querySelector(".stage-view-toggle");
    if ( !button ) return;
    const {active, label} = this.#viewState();
    button.classList.toggle("active", active);
    button.setAttribute("aria-label", label);
    button.dataset.tooltipText = label;
  }

  /**
   * Sort the records and remember the groups.
   * @returns {import("../lib/filter.mjs").FilterRecord[][]}  The records of each section, in order.
   */
  #sortSections() {
    this.#recent ??= getRecent(this.kind);
    const choice = this.#sortChoice();
    const manual = this.#manualRanks(choice);
    const {grouped, sections} = sortRecords([...this.#records.values()], choice,
      {recent: this.#recent, manual, customNames: sortsByCustomName()});
    this.#groups = grouped ? sections.map(s => ({value: s.value, keys: s.records.map(r => r.key)})) : [];
    return sections.map(s => s.records);
  }

  /**
   * Sort "Manual": where each location stands in the own order of the session of the first including session chip.
   * Remembers that session (or null without one) so a change of the chips sorts again.
   * @param {import("../lib/sort.mjs").SortChoice} choice
   * @returns {Map<string, number>|null}
   */
  #manualRanks(choice) {
    if ( choice.mode !== "manual" ) {
      this.#manualSession = undefined;
      return null;
    }
    const session = this.#chipSession();
    this.#manualSession = session;
    return session ? sessionLocationRanks(this.mediaIndex.get(), session, this.kind) : null;
  }

  /**
   * The session of the first including chip "Session:…", or null.
   * @returns {string|null}
   */
  #chipSession() {
    for ( const chip of this.#chips ?? [] ) {
      if ( (chip.type !== "tag") || chip.exclude ) continue;
      const {prefix, value} = splitTag(chip.value);
      if ( (prefix?.toLowerCase() === SESSION_PREFIX.toLowerCase()) && value ) return value;
    }
    return null;
  }

  /** Whether tiles can be dragged to another place now: sort "Manual" with a session chip. */
  #canOrder() {
    return (this.#sortChoice().mode === "manual") && Boolean(this.#chipSession());
  }

  /**
   * Whether the tiles can be dragged at all times (the card browser: onto the cast). Otherwise only while they can be
   * put into another order.
   * @protected
   */
  get _tilesDraggable() {
    return false;
  }

  /** Make the tiles draggable while they can be moved (or always, see _tilesDraggable). */
  #markDraggable() {
    const grid = this.element?.querySelector(".stage-browser-grid");
    if ( !grid ) return;
    const on = this._tilesDraggable || this.#canOrder();
    grid.classList.toggle("ordering", this.#canOrder());
    for ( const tile of grid.querySelectorAll(".stage-tile[data-key]") ) tile.draggable = on;
  }

  /**
   * Put the tiles into the order in force again, in place (moved, not rendered).
   * @param {{top?: boolean}} [options]  Scroll back to the top (a new sort).
   */
  #reorder({top=false} = {}) {
    const grid = this.element?.querySelector(".stage-browser-grid");
    if ( grid ) {
      const tiles = new Map([...grid.querySelectorAll(".stage-tile[data-key]")].map(t => [t.dataset.key, t]));
      const ordered = this.#sortSections().flat().map(record => tiles.get(record.key)).filter(Boolean);
      // Moving each tile to the end in order; moveBefore keeps state such as focus where supported.
      const move = Object.hasOwn(Element.prototype, "moveBefore") ? t => grid.moveBefore(t, null) : t => grid.append(t);
      for ( const tile of ordered ) move(tile);
      ordered.forEach((tile, i) => tile.classList.toggle("deferred", i >= EAGER_TILES));
      this.#renderGroups();
      this.#applyFilter();
      if ( top ) this.element.querySelector(".stage-browser-body")?.scrollTo({top: 0});
    }
    this.#markDraggable();
  }

  /**
   * Put the prepared tiles into the sort order; the first screenful renders without deferral.
   * @param {object[]} tiles
   * @returns {object[]}
   */
  #orderTiles(tiles) {
    const byKey = new Map(tiles.map(tile => [tile.key, tile]));
    const ordered = this.#sortSections().flat().map(record => byKey.get(record.key)).filter(Boolean);
    ordered.forEach((tile, i) => tile.deferred = i >= EAGER_TILES);
    return ordered;
  }

  /** Insert the group headings into the grid (none unless grouped); their counts follow the filter. */
  #renderGroups() {
    const grid = this.element.querySelector(".stage-browser-grid");
    if ( !grid ) return;
    for ( const heading of grid.querySelectorAll(".stage-group-heading") ) heading.remove();
    const {prefix} = this.#sortChoice();
    for ( const group of this.#groups ) {
      const first = grid.querySelector(`.stage-tile[data-key="${CSS.escape(group.keys[0] ?? "")}"]`);
      if ( !first ) continue;
      const item = document.createElement("li");
      item.className = "stage-group-heading";
      const heading = document.createElement("h2");
      const label = document.createElement("span");
      label.textContent = group.value ?? game.i18n.format("STAGECRAFT.Filter.GroupNone", {prefix});
      const count = document.createElement("span");
      count.className = "stage-group-count";
      heading.append(label, count);
      item.append(heading);
      grid.insertBefore(item, first);
    }
  }

  /** Hide the headings of groups without a visible tile and show each group's visible count. */
  #updateGroupHeadings() {
    const grid = this.element.querySelector(".stage-browser-grid");
    if ( !grid ) return;
    let heading = null;
    let count = 0;
    const close = () => {
      if ( !heading ) return;
      heading.hidden = count === 0;
      heading.querySelector(".stage-group-count").textContent = String(count);
    };
    for ( const item of grid.children ) {
      if ( item.classList.contains("stage-group-heading") ) {
        close();
        heading = item;
        count = 0;
      }
      else if ( !item.hidden ) count++;
    }
    close();
  }

  /** A sort was chosen: store it, move the tiles into the new order, say so once. */
  async #onSortChange() {
    const mode = this.element.querySelector("input[name=sort]:checked")?.value;
    const prefix = this.element.querySelector("select[name=sortPrefix]")?.value;
    await setSetting(this.#sortSetting, normalizeSort({mode, prefix}));
    if ( !this.element?.isConnected ) return;
    this.#recent = getRecent(this.kind);
    this.#reorder({top: true});
    this.#markViewButton();
    const status = this.element.querySelector("[data-role=sort-status]");
    if ( status ) status.textContent = game.i18n.format("STAGECRAFT.Filter.SortStatus", {sort: this.#sortLabel()});
  }

  /* -------------------------------------------- */
  /*  Filter bar                                  */
  /* -------------------------------------------- */

  /** Wire the search field, its suggestion list and the scope checkboxes (after the header rendered). */
  #bindFilterInput() {
    const input = this.element.querySelector("input[type=search]");
    const list = this.element.querySelector(".stage-filter-suggestions");
    if ( !input || !list ) return;
    const apply = foundry.utils.debounce(() => this.#applyFilter(), 150);
    input.addEventListener("input", () => {
      this.#query = input.value;
      this.#updateSuggestions();
      apply();
    });
    input.addEventListener("keydown", event => this.#onFilterKeydown(event));
    input.addEventListener("blur", () => this.#closeSuggestions());
    input.addEventListener("focus", () => this.#updateSuggestions());
    // Keep the focus in the input while a suggestion is clicked.
    list.addEventListener("mousedown", event => event.preventDefault());
    list.addEventListener("click", event => {
      const option = event.target.closest("[role=option]");
      if ( option ) this.#addChip(this.#suggestionChip(this.#suggestions[Number(option.dataset.index)]));
    });
    for ( const box of this.element.querySelectorAll("input[name=scope]") ) {
      box.addEventListener("change", () => {
        const scopes = normalizeScopes(getSetting("searchScopes"));
        scopes[box.value] = box.checked;
        setSetting("searchScopes", scopes);
        this.#applyFilter();
        this.#markViewButton();
      });
    }
    for ( const box of this.element.querySelectorAll("input[name=viewFilter]") ) {
      box.addEventListener("change", () => {
        this._setViewFilter(box.value, box.checked);
        this.#applyFilter();
        this.#markViewButton();
      });
    }
    for ( const radio of this.element.querySelectorAll("input[name=sort]") ) {
      radio.addEventListener("change", () => this.#onSortChange());
    }
    for ( const radio of this.element.querySelectorAll("input[name=view]") ) {
      radio.addEventListener("change", () => this.#onViewChange());
    }
    this.element.querySelector("select[name=sortPrefix]")?.addEventListener("change", () => {
      // Choosing a prefix means grouping by it.
      const group = this.element.querySelector("input[name=sort][value=group]");
      if ( group ) group.checked = true;
      this.#onSortChange();
    });
  }

  /**
   * Arrow keys move through the suggestions, Enter takes one (or an exact `#…`/`/…` match), Esc closes the list.
   * @param {KeyboardEvent} event
   */
  #onFilterKeydown(event) {
    const open = this.#suggestions.length > 0;
    switch ( event.key ) {
      case "ArrowDown":
      case "ArrowUp": {
        if ( !open ) return;
        event.preventDefault();
        const step = (event.key === "ArrowDown") ? 1 : -1;
        const n = this.#suggestions.length;
        this.#active = (this.#active < 0) ? (step > 0 ? 0 : n - 1) : (this.#active + step + n) % n;
        this.#renderSuggestions();
        return;
      }
      case "Enter": {
        event.preventDefault();
        if ( open && (this.#active >= 0) ) return this.#addChip(this.#suggestionChip(this.#suggestions[this.#active]));
        const chip = exactFilter(this.#filterValues, parseFilterInput(this.#query));
        if ( chip ) this.#addChip(chip);
        else this.#updateSuggestions(); // Nothing matches exactly: the list stays open.
        return;
      }
      case "Escape":
        if ( !open ) return;
        // Close only the list, not the window.
        event.preventDefault();
        event.stopPropagation();
        this.#closeSuggestions();
    }
  }

  /**
   * The chip a suggestion stands for: excluding while the input starts with "-".
   * @param {{type: "tag"|"variant", value: string}|undefined} suggestion
   * @returns {import("../lib/filter.mjs").Chip|undefined}
   */
  #suggestionChip(suggestion) {
    if ( !suggestion ) return undefined;
    const chip = {type: suggestion.type, value: suggestion.value};
    if ( parseFilterInput(this.#query).exclude ) chip.exclude = true;
    return chip;
  }

  /** Recompute the suggestions for the current input. */
  #updateSuggestions() {
    this.#suggestions = suggestFilters(this.#filterValues, parseFilterInput(this.#query), {chips: this.#chips ?? []});
    this.#active = -1;
    this.#renderSuggestions();
  }

  #closeSuggestions() {
    this.#suggestions = [];
    this.#active = -1;
    this.#renderSuggestions();
  }

  /** Show the suggestions as listbox options. Built with DOM properties; values are text, never HTML. */
  #renderSuggestions() {
    const input = this.element.querySelector("input[type=search]");
    const list = this.element.querySelector(".stage-filter-suggestions");
    if ( !input || !list ) return;
    const exclude = parseFilterInput(this.#query).exclude;
    const options = this.#suggestions.map((suggestion, i) => {
      const li = document.createElement("li");
      li.id = `${this.idPrefix}-suggestion-${i}`;
      li.setAttribute("role", "option");
      li.dataset.index = String(i);
      li.dataset.type = suggestion.type;
      li.setAttribute("aria-selected", String(i === this.#active));
      const icon = document.createElement("i");
      icon.className = `fa-solid ${CHIP_ICONS[suggestion.type]}`;
      icon.setAttribute("aria-hidden", "true");
      const type = document.createElement("span");
      type.className = "stagecraft-visually-hidden";
      const typeName = game.i18n.localize(`STAGECRAFT.Filter.Type.${suggestion.type}`);
      type.textContent = `${exclude ? game.i18n.format("STAGECRAFT.Filter.Excluded", {type: typeName}) : typeName}:`;
      const text = document.createElement("span");
      text.className = "stage-filter-suggestion-text";
      text.textContent = suggestion.value;
      const count = document.createElement("span");
      count.className = "stage-filter-suggestion-count";
      count.textContent = String(suggestion.count);
      li.append(icon, type, text, count);
      if ( exclude ) {
        li.classList.add("exclude");
        const minus = document.createElement("i");
        minus.className = "fa-solid fa-minus";
        minus.setAttribute("aria-hidden", "true");
        li.prepend(minus);
      }
      return li;
    });
    list.replaceChildren(...options);
    list.hidden = !options.length;
    input.setAttribute("aria-expanded", String(options.length > 0));
    if ( this.#active >= 0 ) {
      input.setAttribute("aria-activedescendant", `${this.idPrefix}-suggestion-${this.#active}`);
      options[this.#active].scrollIntoView({block: "nearest"});
    }
    else input.removeAttribute("aria-activedescendant");
  }

  /**
   * Add a chip (from a suggestion or an exact match), clear the input and filter. A chip of the same tag or variant
   * the other way round (including or excluding) is turned round instead, also where it is pinned.
   * @param {import("../lib/filter.mjs").Chip|undefined} chip
   */
  #addChip(chip) {
    if ( !chip ) return;
    this.#chips = withChip(this.#chips, chip);
    this.#updatePin(this.#chips.find(c => chipId(c) === chipId(chip)));
    this.#query = "";
    const input = this.element.querySelector("input[type=search]");
    if ( input ) input.value = "";
    this.#closeSuggestions();
    this.render({parts: ["filters"]});
  }

  /**
   * Add a tag to the current filter (click on a tile's tag label). The other chips and the typed text stay.
   * @param {string} tag
   */
  #addTagFilter(tag) {
    const chip = {type: "tag", value: tag};
    if ( !tag || this.#chips.some(c => (chipId(c) === chipId(chip)) && !c.exclude) ) return;
    this.#chips = withChip(this.#chips, chip);
    this.#updatePin(chip);
    this.render({parts: ["filters"]});
  }

  /**
   * Turn a chip round: from "only these" to "without these" and back. A pinned chip stays pinned the new way.
   * @this {MediaBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onToggleChip(event, target) {
    const chip = this.#chips[Number(target.dataset.index)];
    if ( !chip ) return;
    const next = {type: chip.type, value: chip.value};
    if ( !chip.exclude ) next.exclude = true;
    this.#chips = withChip(this.#chips, next);
    this.#updatePin(next);
    this.render({parts: ["filters"]});
  }

  /**
   * If a chip of the same tag or variant is pinned, pin it the way this one is (including or excluding).
   * @param {import("../lib/filter.mjs").Chip|undefined} chip
   */
  async #updatePin(chip) {
    if ( !chip ) return;
    const pinned = this.#pinnedChips();
    const index = pinned.findIndex(c => chipId(c) === chipId(chip));
    if ( (index === -1) || (Boolean(pinned[index].exclude) === Boolean(chip.exclude)) ) return;
    pinned[index] = {...chip, value: pinned[index].value};
    if ( !chip.exclude ) delete pinned[index].exclude;
    await this.#storePinned(pinned);
  }

  /**
   * Store this browser's pinned chips; every other browser's stay.
   * @param {import("../lib/filter.mjs").Chip[]} chips
   */
  async #storePinned(chips) {
    const stored = getSetting("pinnedFilters") ?? {};
    const value = Object.fromEntries(Object.keys(KIND_CONFIG).map(kind => [kind, normalizeChips(stored[kind])]));
    value[this.kind] = chips;
    try {
      await setSetting("pinnedFilters", value);
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * Remove a chip from the current filter. A pinned chip stays pinned and is set again next time.
   * @this {MediaBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onRemoveChip(event, target) {
    this.#chips.splice(Number(target.dataset.index), 1);
    this.render({parts: ["filters"]});
  }

  /**
   * Pin a chip (set whenever the browser opens) or unpin it. Stored per browser in a world setting.
   * @this {MediaBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onPinChip(event, target) {
    const chip = this.#chips[Number(target.dataset.index)];
    if ( !chip ) return;
    const pinned = this.#pinnedChips();
    const id = chipId(chip);
    await this.#storePinned(pinned.some(c => chipId(c) === id) ? pinned.filter(c => chipId(c) !== id)
      : [...pinned, chip]);
  }

  /**
   * Adjust a matching tile to the filter: show the variant a variant chip asks for, else the base variant.
   * @param {HTMLElement} tile
   * @param {import("../lib/filter.mjs").FilterRecord} record
   * @param {{chips: import("../lib/filter.mjs").Chip[]}} filter
   * @protected
   */
  _applyTileFilter(tile, record, filter) {
    if ( record.variants.length ) this.#showVariant(tile, shownVariant(record, filter.chips) ?? record.variants[0]);
  }

  /**
   * Hovering a variant button previews that variant in its tile; leaving it shows the tile's variant again (the one
   * the preview button selects: the base variant or the one a variant chip asks for). Only the image changes, never
   * what a click on the tile selects. Delegated on the grid, which is new on every render.
   * @param {HTMLElement} grid
   */
  #bindVariantPreview(grid) {
    const variantButton = event => event.target.closest?.(".stage-tile-variants button") ?? null;
    grid.addEventListener("pointerover", event => {
      const button = variantButton(event);
      if ( button ) this.#previewVariant(button.closest(".stage-tile"), button.dataset.path);
    });
    grid.addEventListener("pointerout", event => {
      const button = variantButton(event);
      // Moving on to the next variant button: its pointerover follows in the same task, so nothing flickers.
      if ( button && !button.contains(event.relatedTarget) ) this.#previewVariant(button.closest(".stage-tile"), null);
    });
  }

  /**
   * The magnifier button of a tile shows the tile's image large while it is held: the left mouse button (closes on
   * release anywhere) or Space with the button focused (closes on keyup). The pointer press is not turned into a
   * focus change, and Space does not reach Foundry's keybindings (Space pauses the game). Delegated on the grid,
   * which is new on every render.
   * @param {HTMLElement} grid
   */
  #bindTilePeek(grid) {
    const peekButton = event => event.target.closest?.(".stage-tile-peek") ?? null;
    grid.addEventListener("pointerdown", event => {
      const button = peekButton(event);
      if ( !button || (event.button !== 0) ) return;
      event.preventDefault();
      this.#peekTile(button.closest(".stage-tile"), {pointer: true});
    });
    // Only the keydown is kept from Foundry (the pause binding acts on it) and from the button (no click on keyup);
    // the keyup has to reach the document, where the preview listens for it.
    grid.addEventListener("keydown", event => {
      if ( (event.key !== " ") || !peekButton(event) ) return;
      event.preventDefault();
      event.stopPropagation();
      if ( !event.repeat ) this.#peekTile(event.target.closest(".stage-tile"), {key: " "});
    });
  }

  /**
   * Show a tile's image large: the variant the tile shows (the base variant, or the one a variant chip asks for).
   * @param {HTMLElement|null} tile
   * @param {{key?: string, pointer?: boolean}} release  What closes the preview (see showImagePeek).
   */
  #peekTile(tile, release) {
    const record = this.#records.get(tile?.dataset.key);
    const path = tile?.querySelector(".stage-tile-preview")?.dataset.path;
    if ( !record || !path ) return;
    const variant = (record.variants.length > 1) ? record.variants.find(v => v.path === path) : null;
    showImagePeek({
      original: path,
      thumb: this._tileImage(path),
      caption: variant ? `${record.name} – ${variant.label}` : record.name,
      ...this._peekExtras(path)
    }, release);
  }

  /**
   * More for the large preview of an image of this browser (see showImagePeek), e.g. a handout's frame.
   * @param {string} _path
   * @returns {object}
   * @protected
   */
  _peekExtras(_path) {
    return {};
  }

  /**
   * Show a variant's image in a tile without changing what the tile selects; null shows the tile's variant again.
   * @param {HTMLElement|null} tile
   * @param {string|null} path
   */
  #previewVariant(tile, path) {
    const media = tile?.querySelector(".stage-tile-media");
    const own = tile?.querySelector(".stage-tile-preview")?.dataset.path;
    if ( !media || !own ) return;
    const target = path ?? own;
    if ( media.dataset.original === target ) return;
    // `data-original` also lets a thumbnail generated meanwhile reach the previewed image.
    media.dataset.original = target;
    const url = this._tileImage(target);
    if ( url ) showImage(media, url);
    else clearImage(media);
  }

  /**
   * Make a tile show and select a variant (a variant chip is active), or its base variant again.
   * @param {HTMLElement} tile
   * @param {{label: string, path: string, key: string}} variant
   */
  #showVariant(tile, variant) {
    const preview = tile.querySelector(".stage-tile-preview");
    const media = tile.querySelector(".stage-tile-media");
    if ( !preview || (preview.dataset.path === variant.path) ) return;
    preview.dataset.path = variant.path;
    // A row of the list without preview images has no image to swap.
    if ( media ) {
      media.dataset.original = variant.path;
      const url = this._tileImage(variant.path);
      if ( url ) showImage(media, url);
      else clearImage(media);
    }
    for ( const button of tile.querySelectorAll(".stage-tile-variants button") ) {
      button.classList.toggle("shown", button.dataset.path === variant.path);
    }
  }

  /** Show only tiles matching chips and free text, and update the visible count. */
  #applyFilter() {
    // Sort "Manual" follows the session chip: another session (or none) puts the tiles into its order first.
    if ( (this.#manualSession !== undefined) && (this.#chipSession() !== this.#manualSession) ) return this.#reorder();
    const filter = {
      terms: filterTerms(this.#query), // "#…" and "/…" only suggest
      scopes: normalizeScopes(getSetting("searchScopes")),
      chips: this.#chips ?? []
    };
    let shown = 0;
    const tiles = this.element.querySelectorAll(".stage-tile[data-key]");
    for ( const tile of tiles ) {
      const record = this.#records.get(tile.dataset.key);
      const match = Boolean(record) && matchesFilter(record, filter) && this._matchesTile(record);
      tile.hidden = !match;
      if ( !match ) continue;
      shown++;
      this._applyTileFilter(tile, record, filter);
    }
    const status = this.element.querySelector("[data-role=count]");
    // While a rescan runs, the count says so (the button is in the window menu, where nothing shows progress).
    if ( status ) status.textContent = this.#scanning ? game.i18n.localize("STAGECRAFT.Browser.Scanning")
      : this._t("Count", {shown, total: tiles.length});
    this.#updateGroupHeadings();
    this._onFilterApplied(filter);
  }

  /**
   * Filter the tiles again, e.g. after something a switch of `_viewFilters` looks at changed.
   * @protected
   */
  _refilter() {
    if ( this.element?.isConnected ) this.#applyFilter();
  }

  /**
   * The custom names changed (stage names) while the tiles stay: the search finds the new ones, and with the setting
   * "Sort by Name" on the custom names the tiles move to their new places. Otherwise only filtered again, so no
   * tile moves (moving a focused one loses the focus where `moveBefore` is missing).
   * @param {Record<string, string>} names  Custom names by location key.
   * @protected
   */
  _customNamesChanged(names) {
    for ( const record of this.#records.values() ) {
      if ( Object.hasOwn(names, record.key) ) record.customName = names[record.key];
      else delete record.customName;
    }
    if ( !this.element?.isConnected ) return;
    if ( sortsByCustomName() ) this.#reorder();
    else this.#applyFilter();
  }

  /**
   * Switches of the subclass in the filter menu, under "Show" (e.g. only cards with an unknown name).
   * @returns {{key: string, label: string, checked: boolean}[]}  `label` is localized.
   * @protected
   */
  _viewFilters() {
    return [];
  }

  /**
   * A switch of `_viewFilters` was changed in the filter menu.
   * @param {string} key
   * @param {boolean} checked
   * @protected
   */
  _setViewFilter(key, checked) {}

  /**
   * A filter of the subclass on top of chips and free text.
   * @param {import("../lib/filter.mjs").FilterRecord} record
   * @returns {boolean}
   * @protected
   */
  _matchesTile(record) {
    return true;
  }

  /**
   * After the tiles were filtered (also after every render): filter further elements of the subclass.
   * @param {{terms: string[], scopes: object, chips: import("../lib/filter.mjs").Chip[]}} filter
   * @protected
   */
  _onFilterApplied(filter) {}

  /**
   * Context menu of a tile: edit the tags of this tile, or of the selection if the tile belongs to it; then the
   * entries of the subclass.
   */
  #tileContextOptions() {
    return [{
      label: "STAGECRAFT.Tags.Edit",
      icon: "fa-solid fa-tags",
      onClick: (event, tile) => TagEditor.open(this._contextKeys(tile), {kind: this.kind})
    }, ...this._tileContextOptions(), {
      label: "STAGECRAFT.Thumbs.Recreate",
      icon: "fa-solid fa-arrows-rotate",
      onClick: (event, tile) => this.#recreateThumbnails(this._contextKeys(tile))
    }];
  }

  /**
   * Recreate the preview images of every variant of some tiles (after an image was renamed onto a path whose old
   * preview image shows another picture).
   * @param {string[]} keys  Tile keys.
   */
  async #recreateThumbnails(keys) {
    const wanted = new Set(keys);
    const paths = (this.mediaIndex.get()?.locations ?? []).filter(l => wanted.has(l.key))
      .flatMap(l => l.variants.map(v => v.preferred.path));
    try {
      await recreateThumbnails(paths);
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * Further context menu entries of a tile; `onClick(event, tile)` gets the tile element (see `_contextKeys`).
   * @returns {object[]}
   * @protected
   */
  _tileContextOptions() {
    return [];
  }

  /**
   * The help behind "i": short sections instead of one paragraph. Every text is escaped; Foundry's tooltip cleans the
   * HTML once more.
   * @param {import("../media-index.mjs").MediaIndexData|null} index
   * @returns {string}  HTML for `data-tooltip-html`.
   */
  #infoTooltip(index) {
    const esc = foundry.utils.escapeHTML;
    const section = (title, items) => `<section><h4>${esc(title)}</h4><ul>${
      items.map(item => `<li>${esc(item)}</li>`).join("")}</ul></section>`;
    const indexItems = [
      index ? game.i18n.format("STAGECRAFT.Browser.ScannedAt", {
        date: new Date(index.scannedAt).toLocaleString(game.i18n.lang, {dateStyle: "medium", timeStyle: "short"})})
        : this._t("NotScanned"),
      game.i18n.localize("STAGECRAFT.Browser.RescanWhere")
    ];
    return section(game.i18n.localize("STAGECRAFT.Browser.InfoSearch"), this._t("InfoSearchItems").split("\n"))
      + section(game.i18n.localize("STAGECRAFT.Browser.InfoIndex"), indexItems);
  }

  /**
   * Close a menu of the window and put the focus back on the button that opened it, so it is not lost with the
   * hidden menu (no focus ring after a pointer click).
   * @param {HTMLElement} popover
   * @param {Event} [event]  The event that closes it; a click with `detail` 0 came from the keyboard.
   * @protected
   */
  _closePopover(popover, event) {
    const trigger = this.element.querySelector(`[popovertarget="${popover.id}"]`);
    if ( popover.contains(document.activeElement) || (event?.type !== "click") ) {
      trigger?.focus({focusVisible: !(event?.type === "click" && event.detail > 0)});
    }
    if ( popover.matches(":popover-open") ) popover.hidePopover();
  }

  /**
   * Branch v13: ApplicationV2 has no frame buttons there (v14 renders _getFrameButtons before the close button).
   * Inserted the same way and with the same markup as v14's templates/generic/frame-buttons.hbs.
   * @inheritDoc
   */
  async _renderFrame(options) {
    const frame = await super._renderFrame(options);
    const close = frame.querySelector(".window-header button[data-action=close]");
    for ( const {action, icon, label} of this._getFrameButtons(options) ) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `header-control ${icon} icon`;
      button.dataset.action = action;
      button.dataset.tooltip = "";
      button.setAttribute("aria-label", game.i18n.localize(label));
      close?.before(button);
    }
    return frame;
  }

  /**
   * The record button of the session log in the title bar (between ⋮ and ×), so it shows in every state of the
   * window, minimised too. Rendered once with the frame; hidden while the setting is off (#markRecording).
   */
  _getFrameButtons(options) {
    return [{action: "toggleRecording",
      icon: "fa-solid fa-circle stagecraft-record", label: "STAGECRAFT.SessionLog.Button"}];
  }

  /** The record button: shown with the setting, pressed and red while recording. */
  #markRecording() {
    markRecordButton(this.element?.querySelector(".window-header .stagecraft-record") ?? null);
  }

  /**
   * The window menu (⋮): "Rescan" first, then Foundry's entries. Built anew on every opening, so the label follows
   * a rescan in progress.
   * @inheritDoc
   */
  _getHeaderControls() {
    return [{action: "rescan", icon: "fa-solid fa-arrows-rotate",
      label: this.#scanning ? "STAGECRAFT.Browser.Scanning" : "STAGECRAFT.Browser.Rescan"},
    {action: "resetWindow", icon: "fa-solid fa-window-restore", label: "STAGECRAFT.Browser.ResetWindow"},
    ...super._getHeaderControls()];
  }

  /** Store the window's place and size (not while minimized: then only the title bar shows). */
  #saveWindowPosition() {
    if ( this.minimized ) return;
    const position = readWindowPosition(this.position);
    if ( position ) setSetting(this.constructor.WINDOW_SETTING, position).catch(err => console.error(err));
  }

  /**
   * Back to the default size, centered, and forget the stored place.
   * @this {MediaBrowser}
   */
  static async #onResetWindow() {
    await this.maximize();
    await setSetting(this.constructor.WINDOW_SETTING, null);
    const {width, height} = {...MediaBrowser.DEFAULT_OPTIONS.position, ...this.constructor.DEFAULT_OPTIONS.position};
    this.setPosition({width, height, left: undefined, top: undefined});
  }

  /**
   * Further buttons of the header, after the search.
   * @returns {{action: string, icon: string, label: string, disabled?: boolean}[]}  `label` is a localization key.
   * @protected
   */
  _headerActions() {
    return [];
  }

  /**
   * On/off switches of the header for world settings of this browser (Boolean), shown as icon buttons.
   * @returns {{setting: string, icon: string, label: string, hint: string, playerView?: boolean}[]}  `setting` is a
   *   key of SETTINGS; `label` and `hint` are localization keys. `playerView`: the setting acts for the GM only in the
   *   player view; while it is on and the GM is not in the player view, the switch shows that it acts for the players
   *   only (outlined instead of filled, its own tooltip).
   * @protected
   */
  _headerToggles() {
    return [];
  }

  /**
   * Tooltip of a header switch: what it does and whether it is on.
   * @param {{setting: string, label: string, hint: string}} toggle
   */
  #toggleTooltip(toggle) {
    const key = !getSetting(toggle.setting) ? "ToggleOff" : this.#togglePlayersOnly(toggle) ? "ToggleOnPlayersOnly" : "ToggleOn";
    return game.i18n.format(`STAGECRAFT.Browser.${key}`,
      {label: game.i18n.localize(toggle.label), hint: game.i18n.localize(toggle.hint)});
  }

  /**
   * Whether a header switch is on but acts for the players only: it applies to the GM only in the player view, and
   * the GM is not in it.
   * @param {{setting: string, playerView?: boolean}} toggle
   */
  #togglePlayersOnly(toggle) {
    return Boolean(toggle.playerView && getSetting(toggle.setting) && !isPlayerView());
  }

  /** Set the header switches to their settings (changed elsewhere, e.g. in the other browser or by another GM). */
  #markHeaderToggles() {
    // Not `this.rendered`: that is false while any part re-renders, and these DOM updates must still run.
    if ( !this.element?.isConnected ) return;
    for ( const toggle of this._headerToggles() ) {
      const button = this.element.querySelector(`[data-action=toggleHeaderSetting][data-setting="${toggle.setting}"]`);
      if ( !button ) continue;
      button.setAttribute("aria-pressed", String(Boolean(getSetting(toggle.setting))));
      button.toggleAttribute("data-players-only", this.#togglePlayersOnly(toggle));
      button.dataset.tooltipText = this.#toggleTooltip(toggle);
    }
  }

  /**
   * A header switch: turn its world setting on or off. Only the browser's own settings are accepted.
   * @this {MediaBrowser}
   * @param {PointerEvent} event
   * @param {HTMLButtonElement} target
   */
  /**
   * Click on the info button: after an error, try saving (or loading) the GM data again; otherwise nothing (the
   * button shows its tooltip).
   * @this {MediaBrowser}
   */
  static async #onSaveGMData() {
    if ( getGMDataState().state !== "error" ) return;
    try {
      await retryGMData();
    } catch ( err ) {
      notifyError(err);
    }
  }

  static async #onToggleHeaderSetting(event, target) {
    const setting = target.dataset.setting;
    if ( !this._headerToggles().some(t => t.setting === setting) ) return;
    try {
      await setSetting(setting, !getSetting(setting));
    } catch ( err ) {
      notifyError(err);
    }
    this.#markHeaderToggles();
  }

  /**
   * Further buttons of the selection bar after "Edit tags", enabled while something is selected.
   * @returns {{action: string, icon: string, label: string}[]}  `label` is a localization key.
   * @protected
   */
  _selectionActions() {
    return [];
  }

  /**
   * The keys a context menu entry of a tile acts on: the selection if the tile belongs to it, else the tile alone.
   * @param {HTMLElement} tile
   * @returns {string[]}
   * @protected
   */
  _contextKeys(tile) {
    const key = tile.dataset.key;
    return this.#selected.has(key) ? [...this.#selected] : [key];
  }

  /**
   * The selected tile keys.
   * @returns {string[]}
   * @protected
   */
  _selectedKeys() {
    return [...this.#selected];
  }

  /* -------------------------------------------- */
  /*  Selection                                   */
  /* -------------------------------------------- */

  /**
   * Handle an Alt/Option+click on a tile: open the tag editor for just this image, whatever is selected.
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @returns {boolean}  Whether the click was handled (the caller then does nothing else).
   * @protected
   */
  _tagEditorClick(event, target) {
    const key = target.closest(".stage-tile")?.dataset.key;
    if ( !key || !event.altKey ) return false;
    event.preventDefault();
    TagEditor.open([key], {kind: this.kind});
    return true;
  }

  /**
   * Handle a Shift+click on a variant button: show that variant large until Shift is released, instead of choosing
   * it (and instead of a range selection, which Shift+click on the image still does).
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @returns {boolean}  Whether the click was handled (the caller then does nothing else).
   * @protected
   */
  _variantPeekClick(event, target) {
    if ( !event.shiftKey || !target.closest(".stage-tile-variants") || !target.dataset.path ) return false;
    event.preventDefault();
    const name = this.#records.get(target.closest(".stage-tile")?.dataset.key)?.name ?? "";
    const label = target.textContent.trim();
    showImagePeek({
      original: target.dataset.path,
      thumb: this._tileImage(target.dataset.path),
      caption: label ? `${name} – ${label}` : name,
      ...this._peekExtras(target.dataset.path)
    });
    return true;
  }

  /**
   * Handle a tile click as selection when the selection mode is on or Ctrl/Cmd/Shift is held.
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   * @returns {boolean}  Whether the click was a selection (the caller then does nothing else).
   * @protected
   */
  _selectionClick(event, target) {
    const key = target.closest(".stage-tile")?.dataset.key;
    if ( !key || !(this.#selecting || event.ctrlKey || event.metaKey || event.shiftKey) ) return false;
    event.preventDefault();
    this.#select(key, {range: event.shiftKey});
    return true;
  }

  /**
   * Toggle a tile, or with `range` select every visible tile from the anchor to it.
   * @param {string} key
   * @param {{range?: boolean}} [options]
   */
  #select(key, {range=false} = {}) {
    if ( range && this.#anchor && (this.#anchor !== key) ) {
      const visible = [...this.element.querySelectorAll(".stage-tile[data-key]")].filter(t => !t.hidden)
        .map(t => t.dataset.key);
      const from = visible.indexOf(this.#anchor);
      const to = visible.indexOf(key);
      if ( (from !== -1) && (to !== -1) ) {
        for ( const k of visible.slice(Math.min(from, to), Math.max(from, to) + 1) ) this.#selected.add(k);
        this.#syncSelection();
        return;
      }
    }
    if ( this.#selected.has(key) ) this.#selected.delete(key);
    else this.#selected.add(key);
    this.#anchor = key;
    this.#syncSelection();
  }

  /** Show the selection on the tiles (without re-rendering the grid) and update the selection bar. */
  #syncSelection() {
    this.element.classList.toggle("selecting", this.#selecting);
    for ( const tile of this.element.querySelectorAll(".stage-tile[data-key]") ) {
      const selected = this.#selected.has(tile.dataset.key);
      tile.classList.toggle("selected", selected);
      const box = tile.querySelector(".stage-tile-check");
      if ( box ) box.checked = selected;
    }
    this.render({parts: ["selection"]});
  }

  /**
   * Checkbox on a tile.
   * @this {MediaBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onToggleTile(event, target) {
    const key = target.closest(".stage-tile")?.dataset.key;
    if ( key ) this.#select(key, {range: event.shiftKey});
  }

  /** @this {MediaBrowser} */
  static #onToggleSelecting() {
    this.#selecting = !this.#selecting;
    this.#syncSelection();
  }

  /** @this {MediaBrowser} */
  static #onClearSelection() {
    this.#selected.clear();
    this.#anchor = null;
    this.#syncSelection();
  }

  /**
   * Select every visible tile, so a search narrows what "select all" takes.
   * @this {MediaBrowser}
   */
  static #onSelectAll() {
    for ( const tile of this.element.querySelectorAll(".stage-tile[data-key]") ) {
      if ( !tile.hidden ) this.#selected.add(tile.dataset.key);
    }
    this.#syncSelection();
  }

  /** @this {MediaBrowser} */
  static #onEditTags() {
    if ( this.#selected.size ) TagEditor.open([...this.#selected], {kind: this.kind});
  }

  /**
   * Rescan the folder of this browser.
   * @this {MediaBrowser}
   */
  static async #onRescan() {
    if ( this.#scanning ) return;
    this.#scanning = true;
    await this.render({parts: ["header"]});
    try {
      const index = await this.mediaIndex.rescan();
      ui.notifications.info(this._t("Rescanned", {count: index.entries.length}));
    } catch ( err ) {
      notifyError(err);
    } finally {
      this.#scanning = false;
      this.render();
    }
  }

  /**
   * Thumbnail URL of an original for a tile (or null while it is pending).
   * @param {string} path
   * @returns {string|null}
   * @protected
   */
  _tileImage(path) {
    return getTileImage(path);
  }
}
