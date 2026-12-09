/**
 * Handout browser (GM only): one tile per handout with tag labels and variant buttons (e.g. "Letter" and
 * "Letter (Decoded)", same variant pattern as stages and cards). Filter bar, selection, tags, rescan, thumbnails and
 * the large preview come from MediaBrowser; the tiles are those of the card browser (shared styles), in a layout for
 * handouts of every format (see below).
 *
 * A click on a tile shows the handout to everyone (handout-layer.mjs), a click on the shown one takes it away, a
 * variant button shows that variant in place; with modifier keys the shared clicks (tags, selection, variant
 * preview). The shown handout has the green ring, its variant is marked; "Close handout" in the header takes it away.
 * The magnifier shows a handout as the players see it, with the frame if it gets one. The tile's name (a button, as on
 * a stage tile) and "Change name" in its context menu set the handout's name for the players: the title above the
 * shown handout, also read by their assistive technology; empty removes it. A set name shows on the tile, marked.
 *
 * The tile layout is a setting of the GM's browser (attribute data-layout, the layouts in the stylesheet). The
 * layouts in each handout's format need its format before the thumbnail loads: every loaded thumbnail stores its
 * format (custom property --tile-ratio on the tile), so a tile changes its size only the first time. Each loaded
 * thumbnail is also the blurred backdrop of its tile (--tile-backdrop).
 */
import { HANDOUT_BROWSER_LAYOUT_HOOK, MODULE_ID } from "../constants.mjs";
import {
  DEFAULT_HANDOUT_BROWSER_LAYOUT, HANDOUT_BROWSER_LAYOUTS, choiceOr, sanitizeTileRatios, tileRatio
} from "../lib/handouts.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import { mergeTagLists, sortTagsForDisplay } from "../lib/tags.mjs";
import { isListView } from "../lib/browser-view.mjs";
import { getTagOrder, getTags } from "../tag-store.mjs";
import { EAGER_TILES, MediaBrowser, tagLabel, tileVariants } from "./media-browser.mjs";
import {
  HANDOUT_HOOK, HANDOUT_NAMES_HOOK, closeHandout, getHandoutNames, getShownHandout, setHandoutName, toggleShownHandout
} from "../handout-layer.mjs";
import { getHandoutFrame, handoutGetsFrame } from "../handout-frame.mjs";
import { getHandoutIndex } from "../media-index.mjs";
import { notifyError } from "../notify.mjs";

/** Pause after the last new format before the formats are saved. */
const SAVE_RATIOS_DELAY = 1000;

export class HandoutBrowser extends MediaBrowser {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-handout-browser`,
    // "card-browser" for the shared tile styles; "handout-browser" for the tile layouts.
    classes: ["card-browser", "handout-browser"],
    window: {
      title: "STAGECRAFT.HandoutBrowser.Title",
      icon: "fa-solid fa-scroll"
    },
    position: {width: 760, height: 720},
    actions: {
      selectHandout: HandoutBrowser.#onSelectHandout,
      renameHandout: HandoutBrowser.#onRenameHandout,
      renameSelection: HandoutBrowser.#onRenameSelection,
      closeHandout: HandoutBrowser.#onCloseHandout
    }
  };

  /** @override */
  static PARTS = {
    header: {template: `modules/${MODULE_ID}/templates/browser/header.hbs`},
    filters: {template: `modules/${MODULE_ID}/templates/browser/filters.hbs`},
    selection: {template: `modules/${MODULE_ID}/templates/browser/selection.hbs`},
    grid: {template: `modules/${MODULE_ID}/templates/handout-browser/grid.hbs`, scrollable: [""]}
  };

  /** @override */
  static KIND = "handouts";

  /** @override */
  static I18N = "HandoutBrowser";

  /** Handouts live in one flat folder: no folder scope. */
  static SCOPES = ["name", "variants", "tags"];

  /**
   * Known formats of the thumbnails by original path (setting handoutTileRatios): read once per window, kept in memory
   * and saved after a pause. Reading the client setting on every render parsed the whole map each time.
   * @type {Record<string, number>|null}
   */
  #ratios = null;

  /** Filter menu "Only Without Name": only handouts without a name for the players. */
  #noNameOnly = false;

  /** Save the formats once no new one came for a while. */
  #saveRatios = foundry.utils.debounce(() => {
    const paths = (getHandoutIndex()?.locations ?? []).flatMap(l => l.variants.flatMap(v => v.files.map(f => f.path)));
    setSetting("handoutTileRatios", sanitizeTileRatios(this.#ratios, paths)).catch(err => {
      console.error(`${MODULE_ID} | The formats of the handout thumbnails could not be saved:`, err);
    });
  }, SAVE_RATIOS_DELAY);

  /** @override */
  _prepareTiles(index, {selected}) {
    const records = new Map();
    this.#ratios ??= sanitizeTileRatios(getSetting("handoutTileRatios"));
    const order = getTagOrder();
    const playerNames = getHandoutNames();
    const tiles = (index?.locations ?? []).map((handout, i) => {
      const files = handout.variants.flatMap(v => v.files);
      const all = mergeTagLists(files.map(f => getTags(f.path)));
      const {buttons: variants, records: variantRecords} = tileVariants(handout);
      const path = variants[0].path;
      records.set(handout.key, {key: handout.key, name: handout.name,
        ...(Object.hasOwn(playerNames, handout.key) ? {customName: playerNames[handout.key]} : {}),
        variants: variantRecords, tags: all, folders: []});
      return {
        key: handout.key,
        name: handout.name,
        // The button names the handout, and the name the players' assistive technology reads, if it has one.
        label: playerNames[handout.key] ? game.i18n.format("STAGECRAFT.HandoutBrowser.TileLabelNamed",
          {name: handout.name, player: playerNames[handout.key]}) : handout.name,
        selected: selected.has(handout.key),
        selectLabel: game.i18n.format("STAGECRAFT.Browser.SelectTile", {name: handout.name}),
        tags: sortTagsForDisplay(all, order).map(tagLabel),
        original: path,
        src: this._tileImage(path),
        ratio: this.#ratios[path] ?? null,
        variants,
        hasVariants: variants.length > 1,
        variantCount: game.i18n.format("STAGECRAFT.Browser.VariantCount", {count: variants.length}),
        deferred: i >= EAGER_TILES
      };
    });
    return {tiles, records};
  }

  /** @override */
  _headerActions() {
    return [{action: "closeHandout", icon: "fa-solid fa-xmark", label: "STAGECRAFT.HandoutLayer.Close",
      disabled: !getShownHandout()}];
  }

  /** @override */
  _browserHooks() {
    return [[HANDOUT_HOOK, () => this.#markShown()], [HANDOUT_NAMES_HOOK, () => this.render({parts: ["grid"]})],
      [HANDOUT_BROWSER_LAYOUT_HOOK, () => this.#applyLayout()]];
  }

  /** @override */
  _viewFilters() {
    return [{key: "noHandoutName", label: game.i18n.localize("STAGECRAFT.HandoutBrowser.FilterNoName"),
      checked: this.#noNameOnly}];
  }

  /** @override */
  _setViewFilter(key, checked) {
    if ( key === "noHandoutName" ) this.#noNameOnly = checked;
  }

  /** @override */
  _matchesTile(record) {
    // The grid is drawn again when the names change (_browserHooks), and the filter with it.
    return !this.#noNameOnly || !Object.hasOwn(getHandoutNames(), record.key);
  }

  /** @override */
  _peekExtras(path) {
    const frame = getHandoutFrame();
    return {handout: {frame, framed: frame ? handoutGetsFrame(path) : false}};
  }

  /** @override */
  _headerToggles() {
    return [{setting: "collapseSidebarOnHandouts", icon: "fa-solid fa-sidebar-flip", label: "STAGECRAFT.Sidebar.Collapse",
      hint: "STAGECRAFT.Sidebar.CollapseOnHandoutsHint", playerView: true}];
  }

  /** @override */
  _selectionActions() {
    return [{action: "renameSelection", icon: "fa-solid fa-signature", label: "STAGECRAFT.HandoutBrowser.ChangeName"}];
  }

  /** @override */
  _tileContextOptions() {
    return [{
      label: "STAGECRAFT.HandoutBrowser.ChangeName",
      icon: "fa-solid fa-signature",
      onClick: (event, tile) => this.#editNames(this._contextKeys(tile))
    }];
  }

  /**
   * The name for the players of one or more handouts. Prefilled if they share one; empty removes it.
   * @param {string[]} keys  Location keys.
   */
  async #editNames(keys) {
    const handouts = getHandoutIndex()?.locations.filter(l => keys.includes(l.key)) ?? [];
    if ( !handouts.length ) return;
    const escape = foundry.utils.escapeHTML;
    const id = "stagecraft-handout-name";
    const names = getHandoutNames();
    const current = new Set(handouts.map(h => names[h.key] ?? ""));
    const value = (current.size === 1) ? [...current][0] : "";
    const hint = (handouts.length === 1)
      ? game.i18n.format("STAGECRAFT.HandoutBrowser.PlayerNameHint", {file: handouts[0].name})
      : game.i18n.format("STAGECRAFT.HandoutBrowser.PlayerNameManyHint", {count: handouts.length});
    const result = await foundry.applications.api.DialogV2.input({
      window: {title: (handouts.length === 1) ? "STAGECRAFT.HandoutBrowser.PlayerNameTitle"
        : game.i18n.format("STAGECRAFT.HandoutBrowser.PlayerNameManyTitle", {count: handouts.length}),
      icon: "fa-solid fa-signature"},
      classes: [MODULE_ID, "stage-edit-dialog"],
      position: {width: 460},
      content: `<div class="form-group stacked">
          <label for="${id}">${escape(game.i18n.localize("STAGECRAFT.HandoutBrowser.PlayerNameLabel"))}</label>
          <input type="text" id="${id}" name="handoutName" value="${escape(value)}"
                 maxlength="100" autocomplete="off" autofocus aria-describedby="${id}-hint">
          <p class="hint" id="${id}-hint">${escape(hint)}</p>
        </div>`,
      ok: {label: "STAGECRAFT.Stage.NameSave", icon: "fa-solid fa-check"},
      rejectClose: false
    });
    if ( !result ) return;
    try {
      await setHandoutName(handouts.map(h => h.key), String(result.handoutName ?? ""));
    } catch ( err ) {
      notifyError(err);
    }
  }

  /** @override */
  _onRenderGrid() {
    this.#applyNames();
    this.#markShown();
    this.#watchFormats();
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    this.#applyLayout();
    this.#markShown();
  }

  /**
   * Each tile's name button: the name for the players, marked by colour and the players icon, or the file name if none
   * is set; the tooltip says what a click does (as on stage tiles).
   */
  #applyNames() {
    if ( !this.element?.isConnected ) return;
    const names = getHandoutNames();
    for ( const button of this.element.querySelectorAll(".stage-tile-name[data-action=renameHandout]") ) {
      const key = button.closest(".stage-tile")?.dataset.key;
      const fileName = button.dataset.fileName ?? "";
      const name = key ? names[key] : undefined;
      const shown = name || fileName;
      button.classList.toggle("custom", Boolean(name));
      button.querySelector(".stage-tile-name-text").textContent = shown;
      button.setAttribute("aria-label", game.i18n.format("STAGECRAFT.HandoutBrowser.RenameLabel", {name: shown}));
      button.dataset.tooltipText = name
        ? game.i18n.format("STAGECRAFT.HandoutBrowser.NameTooltip", {file: fileName})
        : game.i18n.localize("STAGECRAFT.HandoutBrowser.NameTooltipUnset");
    }
  }

  /** The tile layout of the setting, without a re-render; none in a list (the layouts are those of the tiles). */
  #applyLayout() {
    if ( !this.element?.isConnected ) return;
    if ( isListView(this._view) ) delete this.element.dataset.layout;
    else this.element.dataset.layout = choiceOr(getSetting("handoutBrowserLayout"), HANDOUT_BROWSER_LAYOUTS,
      DEFAULT_HANDOUT_BROWSER_LAYOUT);
  }

  /**
   * Note the format of every thumbnail in the grid, those loaded already and those still to come (a thumbnail created
   * meanwhile, a variant shown or previewed in the tile). `load` does not bubble, so it is caught on the way down.
   */
  #watchFormats() {
    const grid = this.element?.querySelector(".stage-browser-grid");
    if ( !grid ) return;
    grid.addEventListener("load", event => {
      if ( (event.target instanceof HTMLImageElement) && event.target.parentElement?.matches(".stage-tile-media") ) {
        this.#noteFormat(event.target);
      }
    }, {capture: true});
    for ( const img of grid.querySelectorAll(".stage-tile-media > img") ) {
      if ( img.complete && img.naturalWidth ) this.#noteFormat(img);
    }
  }

  /**
   * A thumbnail has loaded: it becomes the blurred backdrop of its tile, its format the tile's format if it shows the
   * tile's own handout (not a variant previewed while hovering), and a new format is saved.
   * @param {HTMLImageElement} img
   */
  #noteFormat(img) {
    const media = img.parentElement;
    const ratio = tileRatio(img.naturalWidth, img.naturalHeight);
    if ( !media || (ratio === null) ) return;
    // A resolved URL is percent-encoded, so it cannot end the url() token.
    media.style.setProperty("--tile-backdrop", `url("${img.currentSrc || img.src}")`);
    const tile = media.closest(".stage-tile");
    const path = media.dataset.original;
    if ( tile && (tile.querySelector(".stage-tile-preview")?.dataset.path === path) ) {
      tile.style.setProperty("--tile-ratio", String(ratio));
    }
    if ( path && this.#ratios && (this.#ratios[path] !== ratio) ) {
      this.#ratios[path] = ratio;
      this.#saveRatios();
    }
  }

  /** The shown handout: ring on its tile, its variant marked, "Close handout" enabled. No re-render. */
  #markShown() {
    // Not `this.rendered`: that is false while any part re-renders, and these DOM updates must still run.
    if ( !this.element?.isConnected ) return;
    const shown = getShownHandout();
    for ( const tile of this.element.querySelectorAll(".stage-tile[data-key]") ) {
      const current = shown?.key === tile.dataset.key;
      tile.classList.toggle("current", current);
      const preview = tile.querySelector(".stage-tile-preview");
      if ( current ) preview?.setAttribute("aria-current", "true");
      else preview?.removeAttribute("aria-current");
      for ( const button of tile.querySelectorAll(".stage-tile-variants button") ) {
        if ( current && (button.dataset.path === shown.path) ) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      }
    }
    const close = this.element.querySelector("[data-action=closeHandout]");
    if ( close ) close.disabled = !shown;
  }

  /**
   * A click on a tile or a variant button: show the handout (that variant) to everyone, or take it away if it is the
   * one on show; with modifier keys the shared clicks (tags, variant preview, selection). A click on the tile itself
   * keeps the variant on show.
   * @this {HandoutBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onSelectHandout(event, target) {
    if ( this._tagEditorClick(event, target) || this._variantPeekClick(event, target)
      || this._selectionClick(event, target) ) return;
    const key = target.closest(".stage-tile")?.dataset.key;
    let path = target.dataset.path;
    if ( !key || !path ) return;
    const shown = getShownHandout();
    const onTile = target.classList.contains("stage-tile-preview");
    if ( onTile && (shown?.key === key) ) path = shown.path;
    try {
      await toggleShownHandout({key, path});
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A click on the tile's name: change the name players see above the handout.
   * @this {HandoutBrowser}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onRenameHandout(event, target) {
    const key = target.closest(".stage-tile")?.dataset.key;
    if ( key ) await this.#editNames([key]);
  }

  /**
   * "Change Name" in the selection bar: one name for the selected handouts.
   * @this {HandoutBrowser}
   */
  static async #onRenameSelection() {
    await this.#editNames(this._selectedKeys());
  }

  /**
   * "Close handout" in the header.
   * @this {HandoutBrowser}
   */
  static async #onCloseHandout() {
    try {
      await closeHandout();
    } catch ( err ) {
      notifyError(err);
    }
  }
}
