/**
 * The window "Handout frame" in the module settings (lib/handouts.mjs, handout-frame.mjs): one frame image for all
 * handouts, its fixed corners and its inner edge. Choosing an image (Foundry's file picker, which can also upload)
 * measures it: its size, the inner edge per side (from the middle outwards, the first pixel that is not transparent)
 * and a suggestion for the corners. All numbers can be changed, and the strength on screen (percent of the image's own
 * size, the same around every handout). The preview shows the frame around a sample handout in 16:9, 1:1 and 2:3, as
 * the players see it, shrunk with the boxes in proportion to the screen. Changes are kept in the window until "Save".
 */
import { MODULE_ID } from "../constants.mjs";
import { getSetting, setSetting } from "../settings.mjs";
import { getHandoutIndex } from "../media-index.mjs";
import { getTileImage } from "../thumbnails.mjs";
import { FRAME_SIDES, FRAME_STRENGTH, sanitizeHandoutFrame } from "../lib/handouts.mjs";
import { applyFrameProperties, measureFrameImage } from "../handout-frame.mjs";
import { SingleWindowMixin } from "./app-state.mjs";
import { notifyError } from "../notify.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** The formats of the preview. */
const PREVIEW_FORMATS = Object.freeze([{label: "16:9", ratio: 16 / 9}, {label: "1:1", ratio: 1},
  {label: "2:3", ratio: 2 / 3}]);

/** An empty profile while editing. */
const EMPTY = Object.freeze({image: "", width: 0, height: 0, slice: 0,
  inset: Object.freeze({top: 0, right: 0, bottom: 0, left: 0}), strength: FRAME_STRENGTH.initial});

/** Share of the window height the players' free area roughly takes: the preview boxes stand for it. */
const AREA_SHARE = 0.8;

export class HandoutFrameConfig extends SingleWindowMixin(HandlebarsApplicationMixin(ApplicationV2)) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-handout-frame`,
    classes: [MODULE_ID, "handout-frame-config"],
    tag: "section",
    window: {
      title: "STAGECRAFT.HandoutFrame.Title",
      icon: "fa-solid fa-border-all",
      resizable: true
    },
    position: {width: 720, height: 700},
    actions: {
      measure: HandoutFrameConfig.#onMeasure,
      clear: HandoutFrameConfig.#onClear,
      save: HandoutFrameConfig.#onSave
    }
  };

  /** @override */
  static PARTS = {
    body: {template: `modules/${MODULE_ID}/templates/handout-frame/body.hbs`, scrollable: [""]},
    footer: {template: `modules/${MODULE_ID}/templates/handout-frame/footer.hbs`}
  };

  /** The profile being edited. */
  #frame = foundry.utils.deepClone(sanitizeHandoutFrame(getSetting("handoutFrame")) ?? EMPTY);

  /** Location key of the sample handout. */
  #sample = null;

  /** What the last measurement said, kept across renders. */
  #status = "";

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const handouts = getHandoutIndex()?.locations ?? [];
    this.#sample = handouts.some(h => h.key === this.#sample) ? this.#sample : (handouts[0]?.key ?? null);
    const sample = handouts.find(h => h.key === this.#sample);
    const path = sample?.variants[0]?.preferred.path ?? null;
    const frame = this.#frame;
    return Object.assign(context, {
      frame,
      hasImage: Boolean(frame.image),
      size: frame.width ? `${frame.width} × ${frame.height} px` : "",
      sides: FRAME_SIDES.map(side => ({side, value: frame.inset[side],
        label: game.i18n.localize(`STAGECRAFT.HandoutFrame.Side.${side}`)})),
      strength: FRAME_STRENGTH,
      status: this.#status,
      samples: handouts.map(h => ({key: h.key, name: h.name, selected: h.key === this.#sample})),
      sampleSrc: path ? (getTileImage(path) ?? path) : null,
      formats: PREVIEW_FORMATS
    });
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const body = this.element.querySelector(".handout-frame-body");
    if ( !body ) return;
    body.addEventListener("change", event => this.#onChange(event));
    body.addEventListener("input", event => this.#onInput(event));
    this.#markPreview();
  }

  /** The preview follows the profile as it is now (also while typing). */
  #markPreview() {
    const preview = this.element?.querySelector(".handout-frame-preview");
    if ( !preview ) return;
    const valid = sanitizeHandoutFrame(this.#frame);
    applyFrameProperties(preview, valid);
    // The boxes stand for the free area of a screen: the frame shrinks with them.
    const box = preview.querySelector(".handout-frame-area");
    const zoom = box ? box.clientHeight / (window.innerHeight * AREA_SHARE) : 1;
    preview.style.setProperty("--handout-frame-zoom", String(Math.min(1, zoom)));
    const note = this.element.querySelector("[data-role=invalid]");
    if ( note ) note.hidden = !this.#frame.image || Boolean(valid);
  }

  /**
   * A number typed: kept in the profile, the preview follows at once.
   * @param {Event} event
   */
  #onInput(event) {
    const field = event.target.closest?.("input[type=number][data-field]")?.dataset.field;
    if ( !field ) return;
    const value = Number(event.target.value);
    const [group, side] = field.split(".");
    if ( side ) this.#frame.inset[side] = value;
    else this.#frame[group] = value;
    this.#markPreview();
  }

  /**
   * The image or the sample changed. A new image is measured at once.
   * @param {Event} event
   */
  async #onChange(event) {
    if ( event.target.matches?.("select[name=sample]") ) {
      this.#sample = event.target.value;
      return this.render({parts: ["body"]});
    }
    const picker = event.target.closest?.("[data-field=image]");
    if ( !picker ) return;
    const image = String(picker.value ?? "").trim();
    if ( image === this.#frame.image ) return;
    this.#frame = {...foundry.utils.deepClone(EMPTY), image, strength: this.#frame.strength};
    this.#status = "";
    if ( image ) await this.#measure();
    else this.render({parts: ["body"]});
  }

  /** Measure the frame image: size, inner edge and corners. */
  async #measure() {
    const image = this.#frame.image;
    if ( !image ) return;
    try {
      const measured = await measureFrameImage(image);
      if ( this.#frame.image !== image ) return;
      this.#frame.width = measured.width;
      this.#frame.height = measured.height;
      if ( measured.inset ) {
        this.#frame.slice = measured.slice;
        this.#frame.inset = measured.inset;
        this.#status = game.i18n.format("STAGECRAFT.HandoutFrame.Measured", {slice: measured.slice,
          ...measured.inset});
      }
      else this.#status = game.i18n.localize("STAGECRAFT.HandoutFrame.NoInside");
    } catch ( err ) {
      console.warn(`${MODULE_ID} | The frame image could not be measured: ${image}`, err);
      this.#status = game.i18n.localize("STAGECRAFT.HandoutFrame.Unreadable");
    }
    await this.render({parts: ["body"]});
  }

  /** "Measure again": the numbers from the image, replacing those typed. @this {HandoutFrameConfig} */
  static async #onMeasure() {
    await this.#measure();
  }

  /** "No frame": the handouts show without one once saved. @this {HandoutFrameConfig} */
  static #onClear() {
    this.#frame = foundry.utils.deepClone(EMPTY);
    this.#status = "";
    this.render({parts: ["body"]});
  }

  /** Save the profile; an image whose numbers do not fit is not saved. @this {HandoutFrameConfig} */
  static async #onSave() {
    const frame = sanitizeHandoutFrame(this.#frame);
    if ( this.#frame.image && !frame ) {
      ui.notifications.warn(game.i18n.localize("STAGECRAFT.HandoutFrame.Invalid"));
      return;
    }
    try {
      await setSetting("handoutFrame", frame ?? {});
      ui.notifications.info(game.i18n.localize(frame ? "STAGECRAFT.HandoutFrame.Saved"
        : "STAGECRAFT.HandoutFrame.SavedNone"));
    } catch ( err ) {
      notifyError(err);
    }
  }
}
