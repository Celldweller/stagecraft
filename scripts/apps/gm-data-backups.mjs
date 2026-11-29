/**
 * "GM data backups" window (GM only), opened from the module settings: where the GM data lies, its save state, and
 * the backups of every kind (a ring per kind, written on the first save of a session) with "Restore".
 *
 * Restoring replaces the kind's data and saves it as a new revision; the state before goes into the ring like any
 * other. Paths and texts reach the DOM through escaped Handlebars output `{{ }}` only.
 */
import { MODULE_ID } from "../constants.mjs";
import { GM_DATA_STATE_HOOK, getGMDataState, listGMDataBackups, restoreGMDataBackup } from "../gm-data.mjs";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class GMDataBackups extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-gm-data-backups`,
    classes: [MODULE_ID, "gm-data-backups"],
    tag: "section",
    window: {
      title: "STAGECRAFT.GMData.Backups.Title",
      icon: "fa-solid fa-clock-rotate-left",
      resizable: true
    },
    position: {width: 560},
    actions: {
      restoreBackup: GMDataBackups.#onRestore
    }
  };

  /** @override */
  static PARTS = {
    body: {template: `modules/${MODULE_ID}/templates/gm-data-backups.hbs`, scrollable: [""]}
  };

  /** @type {import("../gm-data.mjs").GMDataBackup[]|null}  Null while reading. */
  #backups = null;

  /** @type {number|null} */
  #hookId = null;

  /** Settings menus create a new instance on every click; reuse an open window instead. */
  async render(options, _options) {
    const existing = foundry.applications.instances.get(this.id);
    if ( existing && (existing !== this) && existing.rendered ) return existing.render(options, _options);
    return super.render(options, _options);
  }

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const {state, location} = getGMDataState();
    const kindName = kind => game.i18n.localize(`STAGECRAFT.GMData.Kind.${kind}`);
    return Object.assign(context, {
      location,
      stateLabel: game.i18n.localize(`STAGECRAFT.GMData.State.${state}`),
      reading: this.#backups === null,
      backups: (this.#backups ?? []).map((b, index) => {
        const kind = kindName(b.kind);
        const date = b.savedAt ? new Date(b.savedAt).toLocaleString(game.i18n.lang) : "–";
        // The rows' buttons say the same; the label names the row (starting with the visible text).
        const restoreLabel = game.i18n.format("STAGECRAFT.GMData.Backups.RestoreRow", {kind, date});
        return {index, kind, date, revision: b.revision, restoreLabel};
      })
    });
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    // Only the state line changes; a full render would take the focus from the buttons.
    this.#hookId = Hooks.on(GM_DATA_STATE_HOOK, ({state}) => {
      const field = this.element?.querySelector("[data-role=state]");
      if ( field ) field.textContent = game.i18n.localize(`STAGECRAFT.GMData.State.${state}`);
    });
    this.#refresh();
  }

  /** @inheritDoc */
  _onClose(options) {
    super._onClose(options);
    if ( this.#hookId !== null ) Hooks.off(GM_DATA_STATE_HOOK, this.#hookId);
    this.#hookId = null;
    this.#backups = null;
  }

  async #refresh() {
    this.#backups = null;
    if ( this.rendered ) this.render();
    this.#backups = await listGMDataBackups();
    if ( this.rendered ) this.render();
  }

  /**
   * @this {GMDataBackups}
   * @param {PointerEvent} event
   * @param {HTMLElement} button
   */
  static async #onRestore(event, button) {
    const backup = this.#backups?.[Number(button.dataset.index)];
    if ( !backup ) return;
    const kind = game.i18n.localize(`STAGECRAFT.GMData.Kind.${backup.kind}`);
    const date = backup.savedAt ? new Date(backup.savedAt).toLocaleString(game.i18n.lang) : "–";
    const confirmed = await DialogV2.confirm({
      window: {title: "STAGECRAFT.GMData.Backups.RestoreTitle"},
      content: `<p>${foundry.utils.escapeHTML(game.i18n.format("STAGECRAFT.GMData.Backups.RestoreConfirm",
        {kind, date}))}</p>`
    });
    if ( !confirmed ) return;
    try {
      await restoreGMDataBackup(backup);
      ui.notifications.info(game.i18n.format("STAGECRAFT.GMData.Backups.Restored", {kind, date}));
    } catch ( err ) {
      ui.notifications.error(err.message);
    }
  }
}
