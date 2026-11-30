/**
 * The window "Name tags" in the module settings (anonymous cards, lib/name-tags.mjs): the name tag profiles, each
 * with an image, the aspect ratio of the cards it is for and its place on them. The place is set over a sample card:
 * by dragging the name tag (and its corner to resize it), in numbers, or with "Find position", which looks for the
 * best match of the tag on the sample card. Changes are kept in the window until "Save".
 */
import { MODULE_ID } from "../constants.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import { getCardIndex } from "../media-index.mjs";
import { DEFAULT_NAME_TAG, findNameTag, fitsAspect, sanitizeNameTag, sanitizeNameTags } from "../lib/name-tags.mjs";
import { isCrossOrigin } from "../lib/origin.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** A found position this far off (mean difference per colour channel, 0–255) is reported as uncertain. */
const UNCERTAIN_ERROR = 25;

/**
 * Load an image so that its pixels can be read: from another origin (e.g. the asset host of The Forge) with CORS,
 * since an image loaded without taints the canvas.
 * @param {string} src
 * @returns {Promise<HTMLImageElement>}
 */
async function loadImage(src) {
  const img = new Image();
  if ( isCrossOrigin(src, window.location.href) ) img.crossOrigin = "anonymous";
  img.src = src;
  await img.decode();
  return img;
}

/**
 * The RGBA pixels of an image drawn at a size.
 * @param {HTMLImageElement} img
 * @param {number} width
 * @param {number} height
 */
function pixels(img, width, height) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
  const context = canvas.getContext("2d", {willReadFrequently: true});
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  return {width: canvas.width, height: canvas.height, data: context.getImageData(0, 0, canvas.width, canvas.height).data};
}

export class NameTagConfig extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-name-tags`,
    classes: [MODULE_ID, "name-tags"],
    tag: "section",
    window: {
      title: "STAGECRAFT.NameTags.Title",
      icon: "fa-solid fa-mask",
      resizable: true
    },
    position: {width: 820, height: 680},
    actions: {
      selectTag: NameTagConfig.#onSelectTag,
      addTag: NameTagConfig.#onAddTag,
      removeTag: NameTagConfig.#onRemoveTag,
      moveTag: NameTagConfig.#onMoveTag,
      findPosition: NameTagConfig.#onFindPosition,
      save: NameTagConfig.#onSave
    }
  };

  /** @override */
  static PARTS = {
    body: {template: `modules/${MODULE_ID}/templates/name-tags/body.hbs`, scrollable: [""]},
    footer: {template: `modules/${MODULE_ID}/templates/name-tags/footer.hbs`}
  };

  /** The profiles being edited. @type {import("../lib/name-tags.mjs").NameTag[]} */
  #tags = sanitizeNameTags(getSetting("nameTags"));

  /** Index of the profile in the editor; -1 for none. */
  #selected = this.#tags.length ? 0 : -1;

  /** Location key of the sample card. */
  #sample = null;

  /**
   * Settings menus create a new instance on every click; reuse an open window instead of opening a second one.
   * @inheritDoc
   */
  async render(options, _options) {
    const existing = foundry.applications.instances.get(this.id);
    if ( existing && (existing !== this) && existing.rendered ) return existing.render(options, _options);
    return super.render(options, _options);
  }

  /** @returns {import("../lib/name-tags.mjs").NameTag|null} */
  get #current() {
    return this.#tags[this.#selected] ?? null;
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const cards = getCardIndex()?.locations ?? [];
    this.#sample = cards.some(c => c.key === this.#sample) ? this.#sample : (cards[0]?.key ?? null);
    const sample = cards.find(c => c.key === this.#sample);
    const tag = this.#current;
    const label = (t, i) => t.name || game.i18n.format("STAGECRAFT.NameTags.Unnamed", {number: i + 1});
    return Object.assign(context, {
      enabled: Boolean(getSetting("anonymousCards")),
      tags: this.#tags.map((t, i) => ({index: i, label: label(t, i), aspect: `${t.aspect.w}:${t.aspect.h}`,
        image: t.image, selected: i === this.#selected})),
      tag,
      tagLabel: tag ? label(tag, this.#selected) : "",
      rectFields: tag ? ["x", "y", "w", "h"].map(key => ({key, value: tag.rect[key],
        label: game.i18n.localize(`STAGECRAFT.NameTags.Rect.${key}`)})) : [],
      first: this.#selected <= 0,
      last: this.#selected >= this.#tags.length - 1,
      samples: cards.map(c => ({key: c.key, name: c.name, selected: c.key === this.#sample})),
      sampleSrc: sample?.variants[0]?.files[0]?.path ?? null
    });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const body = this.element.querySelector(".name-tags-body");
    if ( !body ) return;
    body.addEventListener("input", event => this.#onField(event, false));
    body.addEventListener("change", event => this.#onField(event, true));
    const plate = body.querySelector(".name-tags-plate");
    if ( plate ) plate.addEventListener("pointerdown", event => this.#onDrag(event));
    const sample = body.querySelector(".name-tags-card > img");
    if ( sample ) {
      if ( sample.complete ) this.#markSample();
      else sample.addEventListener("load", () => this.#markSample(), {once: true});
    }
  }

  /**
   * A field changed: keep it in the profile. While typing (`committed` false) only the preview follows; on change the
   * value is cleaned and the window shows it.
   * @param {Event} event
   * @param {boolean} committed
   */
  #onField(event, committed) {
    const field = event.target.closest?.("[data-field]")?.dataset.field;
    if ( event.target.matches?.("select[name=sample]") ) {
      if ( committed ) {
        this.#sample = event.target.value;
        this.render({parts: ["body"]});
      }
      return;
    }
    const tag = this.#current;
    if ( !field || !tag ) return;
    const value = event.target.closest("[data-field]").value;
    const [group, key] = field.split(".");
    const next = foundry.utils.deepClone(tag);
    if ( key ) next[group][key] = Number(value);
    else next[group] = value;
    if ( !committed ) {
      if ( group === "rect" ) this.#placePlate(next.rect);
      return;
    }
    // An empty image is allowed while editing; it is required on save.
    const clean = sanitizeNameTag({...next, image: next.image?.trim() || "-"});
    if ( clean ) this.#tags[this.#selected] = {...clean, image: next.image?.trim() ?? ""};
    this.render({parts: ["body"]});
  }

  /**
   * Put the name tag of the preview at a place (percent of the card).
   * @param {{x: number, y: number, w: number, h: number}} rect
   */
  #placePlate(rect) {
    const plate = this.element.querySelector(".name-tags-plate");
    if ( !plate ) return;
    Object.assign(plate.style, {left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.w}%`, height: `${rect.h}%`});
  }

  /** Say whether the sample card has the aspect ratio of the profile, once its image is loaded. */
  #markSample() {
    const img = this.element?.querySelector(".name-tags-card > img");
    const note = this.element?.querySelector("[data-role=sample-note]");
    const tag = this.#current;
    if ( !img?.naturalWidth || !note || !tag ) return;
    const aspect = img.naturalWidth / img.naturalHeight;
    note.hidden = fitsAspect(tag, aspect);
  }

  /**
   * Drag the name tag of the preview, or its corner to resize it.
   * @param {PointerEvent} event
   */
  #onDrag(event) {
    if ( event.button !== 0 ) return;
    const tag = this.#current;
    const plate = event.currentTarget;
    const card = plate.closest(".name-tags-card");
    if ( !tag || !card ) return;
    event.preventDefault();
    const resize = event.target.closest(".name-tags-handle") !== null;
    const box = card.getBoundingClientRect();
    const start = {x: event.clientX, y: event.clientY, rect: {...tag.rect}};
    plate.setPointerCapture(event.pointerId);
    const move = moveEvent => {
      const dx = ((moveEvent.clientX - start.x) / box.width) * 100;
      const dy = ((moveEvent.clientY - start.y) / box.height) * 100;
      const rect = {...start.rect};
      if ( resize ) {
        rect.w = start.rect.w + dx;
        rect.h = start.rect.h + dy;
      } else {
        rect.x = Math.min(100 - rect.w, Math.max(0, start.rect.x + dx));
        rect.y = Math.min(100 - rect.h, Math.max(0, start.rect.y + dy));
      }
      const clean = sanitizeNameTag({...tag, rect})?.rect ?? tag.rect;
      tag.rect = clean;
      this.#placePlate(clean);
      for ( const [key, value] of Object.entries(clean) ) {
        const input = this.element.querySelector(`[data-field="rect.${key}"]`);
        if ( input ) input.value = String(value);
      }
    };
    const end = () => {
      plate.removeEventListener("pointermove", move);
      plate.removeEventListener("pointerup", end);
      plate.removeEventListener("pointercancel", end);
    };
    plate.addEventListener("pointermove", move);
    plate.addEventListener("pointerup", end);
    plate.addEventListener("pointercancel", end);
  }

  /** @this {NameTagConfig} */
  static #onSelectTag(event, target) {
    this.#selected = Number(target.dataset.index);
    this.render({parts: ["body"]});
  }

  /** @this {NameTagConfig} */
  static #onAddTag() {
    this.#tags.push({...foundry.utils.deepClone(DEFAULT_NAME_TAG), id: foundry.utils.randomID()});
    this.#selected = this.#tags.length - 1;
    this.render({parts: ["body"]});
  }

  /** @this {NameTagConfig} */
  static #onRemoveTag() {
    if ( !this.#current ) return;
    this.#tags.splice(this.#selected, 1);
    this.#selected = Math.min(this.#selected, this.#tags.length - 1);
    this.render({parts: ["body"]});
  }

  /** Move the profile up or down: the first that fits a card is used. @this {NameTagConfig} */
  static #onMoveTag(event, target) {
    const to = this.#selected + Number(target.dataset.direction);
    if ( !this.#current || (to < 0) || (to >= this.#tags.length) ) return;
    const [tag] = this.#tags.splice(this.#selected, 1);
    this.#tags.splice(to, 0, tag);
    this.#selected = to;
    this.render({parts: ["body"]});
  }

  /**
   * "Find position": look for the name tag on the sample card, at the tag's own size and at its size now, and take
   * the better match.
   * @this {NameTagConfig}
   */
  static async #onFindPosition(event, target) {
    const tag = this.#current;
    const status = this.element.querySelector("[data-role=find-status]");
    const sampleSrc = this.element.querySelector(".name-tags-card > img")?.getAttribute("src");
    if ( !tag?.image || !sampleSrc || !status ) return;
    target.disabled = true;
    status.textContent = game.i18n.localize("STAGECRAFT.NameTags.Finding");
    try {
      const [card, image] = await Promise.all([loadImage(sampleSrc), loadImage(tag.image)]);
      const cardPixels = pixels(card, card.naturalWidth, card.naturalHeight);
      const sizes = [
        {w: image.naturalWidth, h: image.naturalHeight},
        {w: (tag.rect.w / 100) * card.naturalWidth, h: (tag.rect.h / 100) * card.naturalHeight}
      ].filter(s => (s.w <= card.naturalWidth) && (s.h <= card.naturalHeight));
      let best = null;
      for ( const size of sizes ) {
        // Let the window breathe between the searches.
        await new Promise(resolve => setTimeout(resolve, 0));
        const found = findNameTag(cardPixels, pixels(image, size.w, size.h));
        if ( found && (!best || (found.error < best.error)) ) best = {...found, ...size};
      }
      if ( !best ) {
        status.textContent = game.i18n.localize("STAGECRAFT.NameTags.NotFound");
        return;
      }
      const percent = (value, total) => (value / total) * 100;
      tag.rect = sanitizeNameTag({...tag, rect: {x: percent(best.x, card.naturalWidth),
        y: percent(best.y, card.naturalHeight), w: percent(best.w, card.naturalWidth),
        h: percent(best.h, card.naturalHeight)}})?.rect ?? tag.rect;
      await this.render({parts: ["body"]});
      const message = game.i18n.format(best.error > UNCERTAIN_ERROR ? "STAGECRAFT.NameTags.FoundUncertain"
        : "STAGECRAFT.NameTags.Found", {error: best.error});
      const after = this.element.querySelector("[data-role=find-status]");
      if ( after ) after.textContent = message;
    } catch ( err ) {
      console.warn(`${MODULE_ID} | Name tag position not found:`, err);
      status.textContent = game.i18n.localize("STAGECRAFT.NameTags.Unreadable");
    } finally {
      const button = this.element.querySelector("[data-action=findPosition]");
      if ( button ) button.disabled = false;
    }
  }

  /** Save the profiles; one without an image cannot be saved. @this {NameTagConfig} */
  static async #onSave() {
    const missing = this.#tags.findIndex(t => !t.image);
    if ( missing !== -1 ) {
      this.#selected = missing;
      await this.render({parts: ["body"]});
      ui.notifications.warn(game.i18n.localize("STAGECRAFT.NameTags.ImageMissing"));
      return;
    }
    try {
      await setSetting("nameTags", sanitizeNameTags(this.#tags));
      ui.notifications.info(game.i18n.localize("STAGECRAFT.NameTags.Saved"));
    } catch ( err ) {
      ui.notifications.error(err.message);
    }
  }
}
