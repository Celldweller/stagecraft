/**
 * "Export / import tags" window (GM only), opened from the module settings.
 *
 * - Export: one entry per stage and card tile, all tiles or only those without tags (format `stagecraft-tags`
 *   version 2, see lib/tag-transfer.mjs), downloaded as a file to be filled in outside Foundry.
 * - Import: the file is read in the browser and checked against the fixed schema. Version 2 is matched to the tiles
 *   by name, version 1 (path → tags, e.g. from the Eagle script) to the files by path, then unique file name. A
 *   preview shows the changes (per tile for version 2, tags new to the world marked); only "Apply" writes, in one
 *   change. "Merge" is preselected; an empty entry never changes anything.
 * - A rescan of stages or cards renders the window again (counts, preview, and the import once an index exists).
 * - Paths and tags reach the DOM through escaped Handlebars output `{{ }}` only.
 */
import { MODULE_ID } from "../constants.mjs";
import { allIndexedEntries, cardIndex, getCardIndex, getStageIndex, stageIndex } from "../media-index.mjs";
import { getTagMap, updateTags } from "../tag-store.mjs";
import { matchImportEntries, planTagImport, validateTagImport } from "../lib/tags.mjs";
import {
  TILE_EXPORT_VERSION, TILE_KINDS, buildTileExport, groupChangesByTile, matchTileImport, tileHasTags,
  validateTileImport
} from "../lib/tag-transfer.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * The tiles and files an import can be matched to: stages and cards, as far as they are read.
 * @returns {{tiles: {stages: object[], cards: object[]}, entries: import("../lib/filenames.mjs").StageEntry[]}|null}
 *   Null while neither index is read.
 */
function knownFiles() {
  const stages = getStageIndex();
  const cards = getCardIndex();
  if ( !stages && !cards ) return null;
  return {tiles: {stages: stages?.locations ?? [], cards: cards?.locations ?? []}, entries: allIndexedEntries()};
}

/** Largest import file accepted; an export of 20 000 files with a few tags each stays well below. */
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

/** Rows of a preview list shown at most; the rest is counted. */
const MAX_PREVIEW_ROWS = 200;

export class TagTransferConfig extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-tag-transfer`,
    classes: [MODULE_ID, "tag-transfer"],
    tag: "section",
    window: {
      title: "STAGECRAFT.TagTransfer.Title",
      icon: "fa-solid fa-file-export",
      resizable: true
    },
    position: {width: 640},
    actions: {
      exportTags: TagTransferConfig.#onExport,
      applyImport: TagTransferConfig.#onApply,
      discardImport: TagTransferConfig.#onDiscard
    }
  };

  /** @override */
  static PARTS = {
    body: {template: `modules/${MODULE_ID}/templates/tag-transfer.hbs`, scrollable: [""]}
  };

  /**
   * The parsed import, kept while the preview is open: version 2 entries per tile, version 1 entries per file.
   * @type {{fileName: string, version: number, entries: object[], errors: {key: string|null, error: string}[]}|null}
   */
  #import = null;

  /** @type {"replace"|"merge"} */
  #mode = "merge";

  /** Export only the tiles without tags. */
  #onlyUntagged = false;

  /** Whole-file error of the last chosen file, as a localized message. */
  #fileError = null;

  /** @type {[string, number][]}  Index hooks of this window: name and id. */
  #hooks = [];

  /** Settings menus create a new instance on every click; reuse an open window instead. */
  async render(options, _options) {
    const existing = foundry.applications.instances.get(this.id);
    if ( existing && (existing !== this) && existing.rendered ) return existing.render(options, _options);
    return super.render(options, _options);
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const index = knownFiles();
    const tagMap = getTagMap();
    const preview = (this.#import && index) ? this.#preview(index, tagMap) : null;
    const read = {stages: Boolean(getStageIndex()), cards: Boolean(getCardIndex())};
    const counts = TILE_KINDS.map(kind => {
      const label = game.i18n.localize(`STAGECRAFT.TagTransfer.Kind.${kind}`);
      if ( !read[kind] ) return game.i18n.format("STAGECRAFT.TagTransfer.NotRead", {kind: label});
      const tiles = index.tiles[kind];
      const untagged = tiles.filter(tile => !tileHasTags(tile, tagMap)).length;
      return game.i18n.format("STAGECRAFT.TagTransfer.Counts", {kind: label, total: tiles.length, untagged});
    });
    return Object.assign(context, {
      counts: index ? counts : [],
      onlyUntagged: this.#onlyUntagged,
      hasIndex: Boolean(index),
      mode: this.#mode,
      fileError: this.#fileError,
      preview
    });
  }

  /** Match the parsed import to the index and describe the changes. */
  #preview(index, tagMap) {
    if ( this.#import.version === TILE_EXPORT_VERSION ) return this.#tilePreview(index, tagMap);
    const {matched, unmatched} = matchImportEntries(this.#import.entries, index.entries);
    const plan = planTagImport(tagMap, matched, this.#mode);
    const names = new Map(index.entries.map(e => [e.path, e.file]));
    const cap = list => ({shown: list.slice(0, MAX_PREVIEW_ROWS), more: Math.max(list.length - MAX_PREVIEW_ROWS, 0)});
    return {
      fileName: this.#import.fileName,
      entryCount: this.#import.entries.length,
      changedCount: plan.rows.length,
      unchanged: plan.unchanged,
      unmatchedCount: unmatched.length,
      errorCount: this.#import.errors.length,
      changes: cap(plan.rows.map(row => ({
        path: row.path, file: names.get(row.path) ?? row.path, removed: row.removed,
        added: row.added.map(tag => ({tag, fresh: false}))
      }))),
      unmatched: cap(unmatched.map(u => ({
        key: u.key, reason: game.i18n.localize(`STAGECRAFT.TagTransfer.Reason.${u.reason}`)
      }))),
      errors: cap(this.#import.errors.map(e => ({
        key: e.key ?? "", error: game.i18n.localize(`STAGECRAFT.TagTransfer.Error.${e.error}`)
      }))),
      canApply: plan.rows.length > 0,
      changeSet: plan.changes
    };
  }

  /** Version 2: one row per tile that changes. */
  #tilePreview(index, tagMap) {
    const {matched, tileOf, tiles, unmatched, hints} = matchTileImport(this.#import.entries, index.tiles);
    const plan = planTagImport(tagMap, matched, this.#mode);
    const groups = groupChangesByTile(plan.rows, tileOf, tagMap);
    const cap = list => ({shown: list.slice(0, MAX_PREVIEW_ROWS), more: Math.max(list.length - MAX_PREVIEW_ROWS, 0)});
    const freshKeys = group => new Set(group.fresh.map(t => t.toLocaleLowerCase("en")));
    const errors = [...this.#import.errors, ...hints];
    return {
      fileName: this.#import.fileName,
      perTile: true,
      entryCount: this.#import.entries.length,
      changedCount: groups.length,
      changedFiles: plan.rows.length,
      unchanged: tiles.length - groups.length,
      unmatchedCount: unmatched.length,
      errorCount: errors.length,
      changes: cap(groups.map(group => {
        const fresh = freshKeys(group);
        return {
          file: group.name,
          kind: game.i18n.localize(`STAGECRAFT.TagTransfer.Kind.${group.kind}`),
          files: group.files,
          removed: group.removed,
          added: group.added.map(tag => ({tag, fresh: fresh.has(tag.toLocaleLowerCase("en"))}))
        };
      })),
      unmatched: cap(unmatched.map(u => ({
        key: u.key, reason: game.i18n.localize("STAGECRAFT.TagTransfer.Reason.NoTile")
      }))),
      errors: cap(errors.map(e => ({
        key: e.key ?? "", error: game.i18n.localize(`STAGECRAFT.TagTransfer.Error.${e.error}`)
      }))),
      canApply: plan.rows.length > 0,
      changeSet: plan.changes
    };
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    this.#hooks = [stageIndex.hook, cardIndex.hook].map(name => [name, Hooks.on(name, () => {
      if ( this.element?.isConnected ) this.render();
    })]);
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    for ( const [name, id] of this.#hooks ) Hooks.off(name, id);
    this.#hooks = [];
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    this.element.querySelector("input[name=importFile]")?.addEventListener("change", event => {
      const file = event.currentTarget.files?.[0];
      if ( file ) this.#readFile(file);
    });
    for ( const radio of this.element.querySelectorAll("input[name=importMode]") ) {
      radio.addEventListener("change", () => {
        if ( !radio.checked ) return;
        this.#mode = (radio.value === "replace") ? "replace" : "merge";
        this.render();
      });
    }
    for ( const radio of this.element.querySelectorAll("input[name=exportScope]") ) {
      radio.addEventListener("change", () => {
        if ( radio.checked ) this.#onlyUntagged = radio.value === "untagged";
      });
    }
  }

  /**
   * Read and check a chosen file. Nothing is written here.
   * @param {File} file
   */
  async #readFile(file) {
    this.#import = null;
    this.#fileError = null;
    try {
      if ( file.size > MAX_IMPORT_BYTES ) throw new Error("TooLarge");
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error("NotJson");
      }
      const version = data?.version;
      const result = (version === TILE_EXPORT_VERSION) ? validateTileImport(data) : validateTagImport(data);
      if ( !result.ok ) throw new Error(result.errors[0]?.error ?? "NotAnObject");
      this.#import = {fileName: file.name, version, entries: result.entries, errors: result.errors};
    } catch ( err ) {
      const key = `STAGECRAFT.TagTransfer.Error.${err.message}`;
      this.#fileError = game.i18n.has(key) ? game.i18n.localize(key) : err.message;
    }
    this.render();
  }

  /** @this {TagTransferConfig} */
  static #onExport() {
    const index = knownFiles();
    if ( !index ) return;
    const data = buildTileExport(index.tiles, getTagMap(), {onlyUntagged: this.#onlyUntagged});
    const date = new Date().toISOString().slice(0, 10);
    const scope = this.#onlyUntagged ? "-untagged" : "";
    const name = `stagecraft-tags-${game.world.id}${scope}-${date}.json`;
    foundry.utils.saveDataToFile(JSON.stringify(data, null, 2), "application/json", name);
  }

  /** @this {TagTransferConfig} */
  static async #onApply() {
    const index = knownFiles();
    if ( !this.#import || !index ) return;
    // Recomputed against the current tags, in case they changed while the preview was open.
    const {changeSet} = this.#preview(index, getTagMap());
    const count = Object.keys(changeSet).length;
    if ( !count ) return;
    try {
      await updateTags(changeSet);
    } catch ( err ) {
      ui.notifications.error(err.message);
      return;
    }
    ui.notifications.info(game.i18n.format("STAGECRAFT.TagTransfer.Applied", {count}));
    this.#import = null;
    this.render();
  }

  /** @this {TagTransferConfig} */
  static #onDiscard() {
    this.#import = null;
    this.#fileError = null;
    this.render();
  }
}
