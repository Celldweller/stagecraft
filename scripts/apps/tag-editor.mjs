/**
 * Tag editor (GM only) for one or more locations of the stage browser, or cards of the card browser.
 *
 * - Scope: all variants of the selected locations, each with all its file formats; variants can be unchecked.
 *   Cards have no variants, so the variant choice does not show for them.
 * - The window collects differences (add / remove / rename) and writes only those on "Save" (see lib/tag-edit.mjs),
 *   so tags the GM did not touch stay as they are, also when they changed elsewhere in the meantime.
 * - Rename: the pencil turns the tag's name into a field (Enter or the check mark takes it, Escape cancels). It
 *   applies to the selection; if files outside it or saved dialogs carry the tag too, a dialog asks whether to rename
 *   it only in the selection or everywhere. "Everywhere" (or a tag nothing else carries) also renames it in the saved
 *   dialogs and pinned filters.
 * - Tags reach the DOM through escaped Handlebars output `{{ }}` only.
 */
import { MODULE_ID } from "../constants.mjs";
import { indexOf } from "../media-index.mjs";
import { getKnownTags, getTagMap, getTagOrder, updateTags, TAGS_HOOK } from "../tag-store.mjs";
import { getDialogs, renameDialogTags } from "../dialogs.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import { applyTagEdit, renameChips, summarizeTags, tagUsesOutside } from "../lib/tag-edit.mjs";
import { normalizeChips } from "../lib/filter.mjs";
import { normalizeTag, splitTag, tagKind } from "../lib/tags.mjs";
import { SuggestionList } from "./suggestion-list.mjs";
import { notifyError } from "../notify.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

const keyOf = text => text.toLocaleLowerCase("en");

/** Variant key: "" for the base variant, otherwise the label in lower case. */
const variantKey = variant => (variant === null ? "" : keyOf(variant));

export class TagEditor extends HandlebarsApplicationMixin(ApplicationV2) {

  /**
   * @param {{locationKeys: string[], kind?: "stages"|"cards"|"handouts"}} options
   */
  constructor({locationKeys, kind="stages", ...options} = {}) {
    super(options);
    this.#locationKeys = [...new Set(locationKeys ?? [])];
    this.#kind = ["cards", "handouts"].includes(kind) ? kind : "stages";
  }

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-tag-editor`,
    classes: [MODULE_ID, "tag-editor"],
    tag: "form",
    window: {
      icon: "fa-solid fa-tags",
      resizable: true,
      contentClasses: ["standard-form"]
    },
    position: {width: 480},
    form: {
      handler: TagEditor.#onSubmit,
      closeOnSubmit: false
    },
    actions: {
      addTag: TagEditor.#onAddTag,
      toggleRemove: TagEditor.#onToggleRemove,
      applyToAll: TagEditor.#onApplyToAll,
      renameTag: TagEditor.#onRenameTag,
      renameConfirm: TagEditor.#onRenameConfirm,
      renameCancel: TagEditor.#onRenameCancel,
      undoRename: TagEditor.#onUndoRename
    }
  };

  /** @override */
  static PARTS = {
    // The body scrolls when it is taller than the window (many locations or tags); its scroll position survives the
    // re-render after each added or removed tag. The footer with "Save" stays in view.
    body: {template: `modules/${MODULE_ID}/templates/tag-editor.hbs`, scrollable: [""]},
    footer: {template: "templates/generic/form-footer.hbs"}
  };

  /**
   * Open the editor for some locations or cards. An open editor is replaced, since its selection is outdated.
   * @param {string[]} locationKeys
   * @param {{kind?: "stages"|"cards"|"handouts"}} [options]
   */
  static async open(locationKeys, {kind="stages"} = {}) {
    const existing = foundry.applications.instances.get(TagEditor.DEFAULT_OPTIONS.id);
    if ( existing ) await existing.close();
    return new TagEditor({locationKeys, kind}).render({force: true});
  }

  /** @type {string[]} */
  #locationKeys;

  /** @type {"stages"|"cards"} */
  #kind;

  /** Unchecked variant keys. */
  #excluded = new Set();

  /** Tags to add, key → spelling, in entry order. */
  #added = new Map();

  /** Keys of tags to remove. */
  #removed = new Set();

  /** @type {Map<string, import("../lib/tag-edit.mjs").TagRename & {asked: boolean}>}  Renames by old key. */
  #renamed = new Map();

  /** @type {{key: string, value: string}|null}  The tag whose name is being edited, with the text typed so far. */
  #editing = null;

  /** Whether a rename is being taken (the scope dialog may be open). */
  #committing = false;

  /** Focus the tag input after the next render (after adding a tag). */
  #focusInput = false;

  /** @type {{key: string, action: string}|null}  Button or field of a tag row to focus after the next render. */
  #focusRow = null;

  /** @type {number|null} */
  #hookId = null;

  /** @type {{tag: string, count: number}[]}  Known tags not yet added, for the suggestion list. */
  #known = [];

  /** @override */
  get title() {
    const locations = this.#locations();
    if ( locations.length === 1 ) return game.i18n.format("STAGECRAFT.Tags.TitleOne", {name: locations[0].name});
    const key = {cards: "STAGECRAFT.Tags.TitleManyCards", handouts: "STAGECRAFT.Tags.TitleManyHandouts"}[this.#kind]
      ?? "STAGECRAFT.Tags.TitleMany";
    return game.i18n.format(key, {count: locations.length});
  }

  /** Selected locations (or cards) that still exist in the index. */
  #locations() {
    const keys = new Set(this.#locationKeys);
    return (indexOf(this.#kind).get()?.locations ?? []).filter(l => keys.has(l.key));
  }

  /** @returns {import("../lib/tag-edit.mjs").EditTarget[]} */
  #targets() {
    return this.#locations().map(location => ({
      key: location.key,
      files: location.variants
        .filter(v => !this.#excluded.has(variantKey(v.variant)))
        .flatMap(v => v.files.map(f => f.path))
    }));
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const locations = this.#locations();
    const baseLabel = game.i18n.localize("STAGECRAFT.Browser.BaseVariant");

    // Variants across the selection, with the number of locations that have them.
    /** @type {Map<string, {key: string, label: string, count: number}>} */
    const variants = new Map();
    for ( const location of locations ) {
      for ( const v of location.variants ) {
        const key = variantKey(v.variant);
        const entry = variants.get(key) ?? {key, label: v.variant ?? baseLabel, count: 0};
        entry.count++;
        variants.set(key, entry);
      }
    }

    const targets = this.#targets();
    const summary = summarizeTags(targets, getTagMap(), getTagOrder());
    const total = targets.filter(t => t.files.length).length;
    const shown = new Set(summary.map(s => keyOf(s.tag)));
    const known = getKnownTags();
    const tags = [
      ...summary.map(s => {
        const key = keyOf(s.tag);
        const removed = this.#removed.has(key);
        const added = this.#added.has(key);
        const rename = this.#renamed.get(key) ?? null;
        const editing = this.#editing?.key === key;
        return {
          ...this.#tagDisplay(rename?.to ?? s.tag),
          tag: s.tag,
          key,
          count: s.count,
          total,
          partial: s.partial && !added,
          removed,
          added,
          canRename: !removed && !added,
          editing,
          editValue: editing ? this.#editing.value : "",
          renameTo: rename?.to ?? null,
          renameNote: rename ? this.#renameNote(rename, known) : ""
        };
      }),
      ...[...this.#added].filter(([key]) => !shown.has(key)).map(([, tag]) => ({
        ...this.#tagDisplay(tag), count: 0, total, partial: false, removed: false, added: true, isNew: true
      }))
    ];

    return Object.assign(context, {
      locationCount: locations.length,
      total,
      variants: [...variants.values()].map(v => ({...v, checked: !this.#excluded.has(v.key)})),
      showVariants: variants.size > 1,
      tags,
      known: (this.#known = getKnownTags().filter(k => !this.#added.has(keyOf(k.tag)))).length,
      buttons: [{type: "submit", icon: "fa-solid fa-floppy-disk", label: "STAGECRAFT.Tags.Save"}]
    });
  }

  /** @param {string} tag */
  #tagDisplay(tag) {
    return {tag, kind: tagKind(tag)};
  }

  /**
   * What happens to a renamed tag: renamed or merged with a tag that exists already, in the selection or everywhere.
   * @param {{from: string, to: string, everywhere: boolean, asked: boolean}} rename
   * @param {{tag: string}[]} known
   */
  #renameNote(rename, known) {
    const toKey = keyOf(rename.to);
    const merges = (toKey !== keyOf(rename.from))
      && (known.some(k => keyOf(k.tag) === toKey) || this.#added.has(toKey));
    const all = rename.everywhere && rename.asked;
    const key = merges ? (all ? "WillMergeAll" : "WillMerge") : (all ? "WillRenameAll" : "WillRename");
    return game.i18n.localize(`STAGECRAFT.Tags.${key}`);
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    // Another GM or the import changed tags: show the current state, keep the pending edit.
    this.#hookId = Hooks.on(TAGS_HOOK, () => this.render());
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const input = this.element.querySelector("input[name=newTag]");
    const list = this.element.querySelector(".stagecraft-suggestions");
    // The known tags as suggestions: Enter or a click adds the tag; Enter alone adds what was typed.
    if ( input && list ) new SuggestionList({
      input, list,
      items: () => this.#known.map(k => ({value: k.tag, label: k.tag, alt: splitTag(k.tag).value, rank: k.count,
        note: String(k.count), kind: tagKind(k.tag)})),
      onPick: item => {
        input.value = item.value;
        this.#addFromInput();
      },
      onEnter: () => this.#addFromInput()
    });
    for ( const box of this.element.querySelectorAll("input[name=variant]") ) {
      box.addEventListener("change", () => {
        if ( box.checked ) this.#excluded.delete(box.value);
        else this.#excluded.add(box.value);
        this.render();
      });
    }
    const field = this.element.querySelector("input[name=renameTag]");
    field?.addEventListener("input", () => {
      if ( this.#editing ) this.#editing.value = field.value;
    });
    field?.addEventListener("keydown", event => {
      if ( event.key === "Enter" ) {
        // Not the form's submit: take the new name.
        event.preventDefault();
        if ( !event.repeat ) this.#commitRename();
      }
      else if ( event.key === "Escape" ) {
        // Foundry handles no keybindings while an input has focus, so Escape never reaches the window.
        event.preventDefault();
        this.#cancelRename();
      }
    });
    if ( this.#focusInput ) {
      this.#focusInput = false;
      input?.focus();
    }
    if ( this.#focusRow ) {
      const {key, action} = this.#focusRow;
      this.#focusRow = null;
      const row = [...this.element.querySelectorAll(".tag-editor-tag")].find(li => li.dataset.key === key);
      const target = (action === "field") ? row?.querySelector("input[name=renameTag]")
        : row?.querySelector(`[data-action=${action}]`);
      target?.focus();
      if ( action === "field" ) target?.select();
    }
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    if ( this.#hookId !== null ) Hooks.off(TAGS_HOOK, this.#hookId);
    this.#hookId = null;
  }

  /** Add the tag(s) typed into the input; commas separate several. */
  #addFromInput() {
    if ( !this.#takeInput() ) return;
    this.#focusInput = true;
    this.render();
  }

  /**
   * Move the tags typed into the input to the pending additions and clear the input.
   * @returns {boolean}  Whether a tag was taken.
   */
  #takeInput() {
    const input = this.element.querySelector("input[name=newTag]");
    if ( !input ) return false;
    const tags = input.value.split(",").map(normalizeTag).filter(Boolean);
    input.value = "";
    for ( const tag of tags ) {
      const key = keyOf(tag);
      this.#removed.delete(key);
      if ( !this.#added.has(key) ) this.#added.set(key, tag);
    }
    return tags.length > 0;
  }

  /** @this {TagEditor} */
  static #onAddTag() {
    this.#addFromInput();
  }

  /**
   * Mark a tag for removal, or take the mark back. A tag added in this window is simply dropped.
   * @this {TagEditor}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onToggleRemove(event, target) {
    const key = keyOf(target.dataset.tag ?? "");
    if ( !key ) return;
    this.#renamed.delete(key);
    if ( this.#added.has(key) ) this.#added.delete(key);
    else if ( this.#removed.has(key) ) this.#removed.delete(key);
    else this.#removed.add(key);
    this.render();
  }

  /**
   * Give a tag that only part of the selection carries to all of it.
   * @this {TagEditor}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onApplyToAll(event, target) {
    const tag = normalizeTag(target.dataset.tag);
    if ( !tag ) return;
    this.#removed.delete(keyOf(tag));
    this.#added.set(keyOf(tag), tag);
    this.render();
  }

  /**
   * Turn a tag's name into a field; a renamed tag starts with its new name.
   * @this {TagEditor}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onRenameTag(event, target) {
    const tag = target.dataset.tag ?? "";
    const key = keyOf(tag);
    if ( !key || this.#committing ) return;
    this.#editing = {key, value: this.#renamed.get(key)?.to ?? tag};
    this.#focusRow = {key, action: "field"};
    this.render();
  }

  /** @this {TagEditor} */
  static #onRenameConfirm() {
    this.#commitRename();
  }

  /** @this {TagEditor} */
  static #onRenameCancel() {
    this.#cancelRename();
  }

  /**
   * @this {TagEditor}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static #onUndoRename(event, target) {
    const key = keyOf(target.dataset.tag ?? "");
    this.#renamed.delete(key);
    this.#focusRow = {key, action: "renameTag"};
    this.render();
  }

  #cancelRename() {
    if ( !this.#editing || this.#committing ) return;
    this.#focusRow = {key: this.#editing.key, action: "renameTag"};
    this.#editing = null;
    this.render();
  }

  /**
   * Take the name typed into the rename field. If files outside the selection or saved dialogs carry the tag, ask
   * whether to rename it only in the selection or everywhere; closing that dialog keeps the field open.
   * @returns {Promise<boolean>}  Whether the field is closed (taken, or nothing to rename).
   */
  async #commitRename() {
    if ( !this.#editing || this.#committing ) return !this.#editing;
    const {key} = this.#editing;
    const from = summarizeTags(this.#targets(), getTagMap()).find(s => keyOf(s.tag) === key)?.tag;
    const to = normalizeTag(this.#editing.value);
    // Gone in the meantime (changed elsewhere), emptied, or back to the old name: no rename.
    if ( !from || !to || (to === from) ) {
      this.#renamed.delete(key);
      this.#editing = null;
      this.#focusRow = {key, action: "renameTag"};
      this.render();
      return true;
    }
    this.#committing = true;
    let everywhere = true;
    let asked = false;
    try {
      const uses = tagUsesOutside(getTagMap(), this.#targets(), from, getDialogs());
      if ( uses.files || uses.dialogs ) {
        const scope = await this.#askRenameScope(from, to, uses);
        if ( !scope ) {
          this.#focusRow = {key, action: "field"};
          this.render();
          return false;
        }
        everywhere = scope === "everywhere";
        asked = true;
      }
    } finally {
      this.#committing = false;
    }
    this.#renamed.set(key, {from, to, everywhere, asked});
    this.#editing = null;
    this.#focusRow = {key, action: "renameTag"};
    this.render();
    return true;
  }

  /**
   * @param {string} from
   * @param {string} to
   * @param {{files: number, dialogs: number}} uses
   * @returns {Promise<"selection"|"everywhere"|null>}  Null if the dialog was closed.
   */
  async #askRenameScope(from, to, uses) {
    const esc = foundry.utils.escapeHTML;
    const lines = [
      uses.files ? game.i18n.format("STAGECRAFT.Tags.RenameScope.Files", {count: uses.files}) : null,
      uses.dialogs ? game.i18n.format("STAGECRAFT.Tags.RenameScope.Dialogs", {count: uses.dialogs}) : null
    ].filter(Boolean);
    const content = `<p>${esc(game.i18n.format("STAGECRAFT.Tags.RenameScope.Content", {from, to}))}</p>`
      + `<ul>${lines.map(line => `<li>${esc(line)}</li>`).join("")}</ul>`
      + `<p class="hint">${esc(game.i18n.localize("STAGECRAFT.Tags.RenameScope.Hint"))}</p>`;
    return DialogV2.wait({
      window: {title: "STAGECRAFT.Tags.RenameScope.Title"},
      classes: [MODULE_ID],
      content,
      buttons: [
        {action: "selection", label: "STAGECRAFT.Tags.RenameScope.Selection", default: true},
        {action: "everywhere", label: "STAGECRAFT.Tags.RenameScope.Everywhere"}
      ],
      rejectClose: false
    });
  }

  /**
   * Write the differences and close.
   * @this {TagEditor}
   */
  static async #onSubmit() {
    // A tag still in the input (picked or typed, but not added yet) is saved too, and so is a name in a rename
    // field; if its scope dialog is closed, nothing is saved and the window stays open.
    this.#takeInput();
    if ( !(await this.#commitRename()) ) return;
    const remove = [...this.#removed];
    const add = [...this.#added.values()];
    const rename = [...this.#renamed.values()];
    const everywhere = rename.filter(r => r.everywhere);
    const changes = applyTagEdit(getTagMap(), this.#targets(), {add, remove, rename});
    const count = Object.keys(changes).length;
    let dialogs = 0;
    try {
      if ( count ) await updateTags(changes);
      if ( everywhere.length ) {
        dialogs = await renameDialogTags(everywhere);
        await this.#renamePinned(everywhere);
      }
    } catch ( err ) {
      notifyError(err);
      return;
    }
    const notes = [
      count ? game.i18n.format("STAGECRAFT.Tags.Saved", {count}) : null,
      dialogs ? game.i18n.format("STAGECRAFT.Tags.SavedDialogs", {count: dialogs}) : null
    ].filter(Boolean);
    if ( notes.length ) ui.notifications.info(notes.join(" "));
    await this.close();
  }

  /**
   * Rename tags in the pinned filters of every browser (world setting).
   * @param {import("../lib/tag-edit.mjs").TagRename[]} renames
   */
  async #renamePinned(renames) {
    const stored = getSetting("pinnedFilters") ?? {};
    const next = {};
    for ( const kind of ["stages", "cards", "handouts"] ) {
      const chips = normalizeChips(stored[kind]);
      const renamed = renameChips(chips, renames);
      if ( renamed ) next[kind] = normalizeChips(renamed);
    }
    if ( !Object.keys(next).length ) return;
    await setSetting("pinnedFilters", {...stored, ...next});
  }
}
