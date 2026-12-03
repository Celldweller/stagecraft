/**
 * Quick search (GM only): a field in the middle of the screen that finds stages, cards, saved dialogs and handouts
 * while typing, at most five of each, with the browsers' search (lib/quick-search.mjs). ↑↓ choose a result; Enter or
 * a click does what a click does in the browser, then the search closes: a stage is shown (with the questions about
 * unsaved lights and the end of the dialog), a card shown or hidden (in planning mode in the draft), a dialog shown
 * (in planning mode loaded into the draft), a handout shown to everyone or taken away. Esc or a click beside it closes
 * it.
 *
 * A modal <dialog> without frame: the page behind is inert while it is open, and the browser gives the focus back
 * when it closes. The focus stays in the input; the chosen result is its active descendant (a combobox with a
 * listbox), so typing goes on while choosing. Typing renders only the results.
 */
import { MODULE_ID } from "../constants.mjs";
import { getSetting } from "../settings.mjs";
import { getCardIndex, getHandoutIndex, getStageIndex } from "../media-index.mjs";
import { getTagMap, getTags } from "../tag-store.mjs";
import { editDialog, getDialogs, showDialog } from "../dialogs.mjs";
import { resolveDialog } from "../lib/dialogs.mjs";
import { getShownCards, toggleShownCard } from "../card-layer.mjs";
import { getDraft, isPlanning, toggleDraftCard } from "../card-draft.mjs";
import { getCurrentStage, getStageNames, switchStage } from "../stage-scene.mjs";
import { getHandoutNames, getShownHandout, toggleShownHandout } from "../handout-layer.mjs";
import { getTileImage, loadThumbnails } from "../thumbnails.mjs";
import { MAX_SHOWN_CARDS } from "../lib/cards.mjs";
import { normalizeScopes } from "../lib/filter.mjs";
import { fileStem } from "../lib/session.mjs";
import { findDialogs, prepareLocations, searchLocations, stepActive } from "../lib/quick-search.mjs";
import { askEndDialog, confirmLights } from "./stage-prompts.mjs";
import { retryFailedImages } from "./image-retry.mjs";
import { isOpen } from "./app-state.mjs";
import { notifyError } from "../notify.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Card images shown on a dialog; more are counted. */
const DIALOG_THUMBS = 3;

export class QuickSearch extends HandlebarsApplicationMixin(ApplicationV2) {

  /** @override */
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-quick-search`,
    classes: [MODULE_ID, "quick-search"],
    tag: "dialog",
    window: {frame: false, positioned: false},
    actions: {
      choose: QuickSearch.#onChoose
    }
  };

  /** @override */
  static PARTS = {
    search: {template: `modules/${MODULE_ID}/templates/quick-search/search.hbs`},
    results: {template: `modules/${MODULE_ID}/templates/quick-search/results.hbs`},
    footer: {template: `modules/${MODULE_ID}/templates/quick-search/footer.hbs`}
  };

  /**
   * Open the quick search (GM only); if it is open already, bring the focus back to its field.
   * @returns {Promise<QuickSearch|null>}
   */
  static async open() {
    if ( !game.user.isGM ) return null;
    const open = foundry.applications.instances.get(this.DEFAULT_OPTIONS.id);
    if ( isOpen(open) ) {
      open.#input()?.focus();
      return open;
    }
    return (open ?? new this()).render({force: true});
  }

  /**
   * The search text of the stages, cards and handouts (`prepareLocations`), by kind, with what it was built from;
   * built again only when the index, the tags, the names or the base label changed (each change brings new objects).
   * @type {Map<string, {inputs: unknown[], prepared: import("../lib/quick-search.mjs").PreparedLocation[]}>}
   */
  #prepared = new Map();

  /**
   * @param {string} kind
   * @param {import("../lib/filenames.mjs").StageLocation[]|undefined} locations
   * @param {object} options  For `prepareLocations`.
   * @param {unknown[]} inputs  Everything the result depends on besides `locations`.
   * @returns {import("../lib/quick-search.mjs").PreparedLocation[]}
   */
  #prepare(kind, locations, options, inputs) {
    const all = [locations, getTagMap(), options.baseLabel, ...inputs];
    const cached = this.#prepared.get(kind);
    if ( cached && (cached.inputs.length === all.length) && cached.inputs.every((v, i) => v === all[i]) ) {
      return cached.prepared;
    }
    const prepared = prepareLocations(locations, options);
    this.#prepared.set(kind, {inputs: all, prepared});
    return prepared;
  }

  /** What has been typed. */
  #query = "";

  /** The chosen result, as an index into `#results`; -1 for none. */
  #active = -1;

  /** The results in their order on screen: what a choice does. */
  #results = [];

  /** @returns {HTMLInputElement|null} */
  #input() {
    return this.element?.querySelector("input[data-role=query]") ?? null;
  }

  /** Close without Foundry's collapse animation: the element has no transition, Foundry would wait a second. */
  close(options={}) {
    return super.close({animate: false, ...options});
  }

  /** @override */
  async _prepareContext(options) {
    const query = this.#query;
    const t = key => game.i18n.localize(`STAGECRAFT.QuickSearch.${key}`);
    const groups = [];
    this.#results = [];
    const add = (kind, found, item) => {
      if ( !found.entries.length ) return;
      const items = found.entries.map(entry => {
        const result = {index: this.#results.length, kind, ...item(entry)};
        this.#results.push(result);
        return {...result, optionId: `${this.id}-option-${result.index}`};
      });
      const more = found.total - found.entries.length;
      groups.push({kind, heading: t(`Group.${kind}`), items,
        more: more > 0 ? game.i18n.format("STAGECRAFT.QuickSearch.More", {count: more}) : ""});
    };
    if ( query.trim() ) {
      const scopes = normalizeScopes(getSetting("searchScopes"));
      const baseLabel = game.i18n.localize("STAGECRAFT.Browser.BaseVariant");
      const names = getStageNames();
      const planning = isPlanning();
      const live = getShownCards();
      const draft = getDraft();
      const current = getCurrentStage()?.variantPath ?? null;

      // Stages: named like in the session strip, "Stage name (file)" or the file without its extension.
      const stages = this.#prepare("stages", getStageIndex()?.locations, {tagsOf: getTags, baseLabel,
        nameOf: location => [names[location.key], location.name].filter(Boolean).join(" ")}, [names]);
      add("stages", searchLocations(stages, query, {
        scopes,
        labelOf: (location, variant) => {
          const file = fileStem(variant.preferred.file, variant.preferred.ext);
          return names[location.key] ? `${names[location.key]} (${file})` : file;
        }
      }), entry => ({key: entry.key, path: entry.path, label: entry.label, src: getTileImage(entry.path),
        current: entry.path === current, action: t("Action.Show")}));

      // Cards: a click shows or hides the card, in planning mode in the draft; the action says which.
      const find = (state, entry) => state?.cards.find(c => (c.key === entry.key) && (c.path === entry.path));
      const cardRecords = this.#prepare("cards", getCardIndex()?.locations, {tagsOf: getTags, baseLabel}, []);
      add("cards", searchLocations(cardRecords, query, {scopes}), entry => {
        const shown = find(live, entry);
        const drafted = find(draft, entry);
        const working = draft ? drafted : shown;
        const on = Boolean(working) && !working.hidden;
        return {key: entry.key, path: entry.path, label: entry.label, src: getTileImage(entry.path),
          current: Boolean(shown) && !shown.hidden, cast: Boolean(shown?.hidden), drafted: Boolean(drafted),
          action: t(`Action.${draft ? "Draft" : ""}${on ? "Hide" : "Show"}`)};
      });

      // Dialogs: found by name, tags and the names of their cards, which the result lists.
      const locations = new Map((getCardIndex()?.locations ?? []).map(l => [l.key, l]));
      const cardName = key => locations.get(key)?.name ?? key;
      add("dialogs", findDialogs(getDialogs(), query, {cardName}), ({dialog}) => {
        const {cards} = resolveDialog(dialog, locations);
        return {id: dialog.id, label: dialog.name, sub: dialog.cards.map(c => cardName(c.location)).join(", "),
          thumbs: cards.slice(0, DIALOG_THUMBS).map(c => ({path: c.path, src: getTileImage(c.path), hidden: c.hidden})),
          more: Math.max(0, dialog.cards.length - DIALOG_THUMBS),
          current: live.dialog === dialog.id, drafted: Boolean(draft) && (draft.dialog === dialog.id),
          action: t(planning ? "Action.Load" : "Action.Show")};
      });
      // Handouts: named like the stages, "Name (file)" or the file without its extension, and found by both; a click
      // shows one to everyone, or takes away the one on show.
      const handout = getShownHandout();
      const handoutNames = getHandoutNames();
      const handouts = this.#prepare("handouts", getHandoutIndex()?.locations, {tagsOf: getTags, baseLabel,
        nameOf: location => [handoutNames[location.key], location.name].filter(Boolean).join(" ")}, [handoutNames]);
      add("handouts", searchLocations(handouts, query, {
        scopes,
        labelOf: (location, variant) => {
          const file = fileStem(variant.preferred.file, variant.preferred.ext);
          return handoutNames[location.key] ? `${handoutNames[location.key]} (${file})` : file;
        }
      }),
        entry => {
          const on = (handout?.key === entry.key) && (handout.path === entry.path);
          return {key: entry.key, path: entry.path, label: entry.label, src: getTileImage(entry.path), current: on,
            action: t(on ? "Action.CloseHandout" : "Action.Show")};
        });
    }
    this.#active = this.#results.length ? Math.min(Math.max(this.#active, 0), this.#results.length - 1) : -1;
    return {
      idPrefix: this.id,
      label: t("Label"),
      closeLabel: t("Close"),
      placeholder: t("Placeholder"),
      resultsLabel: t("Results"),
      query,
      groups,
      none: (query.trim() && !groups.length) ? game.i18n.format("STAGECRAFT.QuickSearch.None", {query: query.trim()})
        : "",
      keys: {choose: t("Keys.Choose"), run: t("Keys.Run"), close: t("Keys.Close")}
    };
  }

  /** @inheritDoc */
  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    const dialog = this.element;
    dialog.setAttribute("aria-label", context.label);
    // A thumbnail that fails to load is tried again, then replaced by the original.
    retryFailedImages(dialog);
    // A click beside it closes it (with Esc as a close request of the browser); without `closedby` in this browser
    // (Safari), a press and release outside its box do the same.
    dialog.setAttribute("closedby", "any");
    if ( !("closedBy" in HTMLDialogElement.prototype) ) {
      const outside = event => {
        const r = dialog.getBoundingClientRect();
        return (event.clientX < r.left) || (event.clientX > r.right) || (event.clientY < r.top)
          || (event.clientY > r.bottom);
      };
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", event => { pressedOutside = outside(event); });
      dialog.addEventListener("pointerup", event => {
        if ( pressedOutside && outside(event) ) this.close();
      });
    }
    // Closed by the browser (a click beside it): the application closes too.
    dialog.addEventListener("close", () => {
      if ( isOpen(this) ) this.close();
    });
    dialog.addEventListener("input", event => {
      if ( !event.target.matches?.("input[data-role=query]") ) return;
      this.#query = event.target.value;
      this.#active = 0;
      this.render({parts: ["results"]});
    });
    dialog.addEventListener("keydown", event => this.#onKeyDown(event));
    // The focus stays in the field: a press anywhere else in the dialog (a result, a heading, the keys) would move it
    // to the dialog, and typing would no longer reach the field.
    dialog.addEventListener("mousedown", event => {
      if ( !event.target.closest?.("input") ) event.preventDefault();
    });
    // The pointer chooses the result under it; only a real move, so results scrolling under a still pointer do not.
    dialog.addEventListener("pointermove", event => {
      const option = event.target.closest?.("[role=option]");
      if ( option ) this.#choose(Number(option.dataset.index), {scroll: false});
    });
    dialog.showModal();
    // Thumbnails listed only now (the first opening after a load): the results get their images.
    loadThumbnails().then(() => {
      if ( this.element?.isConnected && this.#results.length ) this.render({parts: ["results"]});
    }).catch(err => console.error(`${MODULE_ID} | Thumbnail cache could not be read:`, err));
  }

  /** @inheritDoc */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const input = this.#input();
    if ( !input ) return;
    if ( options.parts.includes("search") && !options.isFirstRender ) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input.setAttribute("aria-expanded", String(this.#results.length > 0));
    const status = this.element.querySelector("[data-role=status]");
    if ( status ) status.textContent = this.#query.trim() ? game.i18n.format("STAGECRAFT.QuickSearch.Status",
      {count: this.#results.length}) : "";
    this.#choose(this.#active);
  }

  /** Take the dialog out of the top layer before it leaves the page, so the browser gives the focus back. */
  _removeElement(element) {
    if ( element.open ) element.close();
    super._removeElement(element);
  }

  /**
   * Keys in the dialog: ↑↓ choose a result (round the list), Enter does what a click does, Esc closes. Esc stops here:
   * with the focus outside the field (on the dialog itself), Foundry would act on it as well and close its windows.
   * @param {KeyboardEvent} event
   */
  #onKeyDown(event) {
    if ( event.isComposing ) return;
    switch ( event.key ) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        this.#choose(stepActive(this.#active, this.#results.length, (event.key === "ArrowDown") ? 1 : -1));
        break;
      case "Enter":
        event.preventDefault();
        if ( this.#active >= 0 ) this.#run(this.#results[this.#active]);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        this.close();
        break;
    }
  }

  /**
   * Mark a result as the chosen one: highlighted, the field's active descendant, scrolled into view.
   * @param {number} index
   * @param {{scroll?: boolean}} [options]
   */
  #choose(index, {scroll=true}={}) {
    if ( !this.element?.isConnected ) return;
    this.#active = index;
    const input = this.#input();
    let chosen = null;
    for ( const option of this.element.querySelectorAll("[role=option]") ) {
      const on = Number(option.dataset.index) === index;
      option.classList.toggle("active", on);
      option.setAttribute("aria-selected", String(on));
      if ( on ) chosen = option;
    }
    if ( chosen ) input?.setAttribute("aria-activedescendant", chosen.id);
    else input?.removeAttribute("aria-activedescendant");
    if ( chosen && scroll ) chosen.scrollIntoView({block: "nearest"});
  }

  /**
   * Do what a click in the browser does with a result, after closing: the questions before a stage switch then stand
   * alone, and the focus is back where it was.
   * @param {{kind: string, key?: string, path?: string, id?: string}|undefined} result
   */
  async #run(result) {
    if ( !result ) return;
    await this.close();
    try {
      if ( result.kind === "stages" ) {
        if ( !(await confirmLights(result.path)) ) return;
        const endDialog = await askEndDialog(result.path);
        if ( endDialog === null ) return;
        await switchStage(result.path, {endDialog}); // Accepts only paths from the index.
      }
      else if ( result.kind === "cards" ) {
        const card = {key: result.key, path: result.path};
        const done = isPlanning() ? await toggleDraftCard(card) : await toggleShownCard(card);
        if ( !done ) ui.notifications.warn("STAGECRAFT.CardBrowser.TooMany", {format: {max: MAX_SHOWN_CARDS}});
      }
      else if ( result.kind === "dialogs" ) {
        if ( isPlanning() ) await editDialog(result.id);
        else await showDialog(result.id, {beforeStageSwitch: confirmLights});
      }
      else if ( result.kind === "handouts" ) await toggleShownHandout({key: result.key, path: result.path});
    } catch ( err ) {
      notifyError(err);
    }
  }

  /**
   * A click on a result.
   * @this {QuickSearch}
   * @param {PointerEvent} event
   * @param {HTMLElement} target
   */
  static async #onChoose(event, target) {
    await this.#run(this.#results[Number(target.dataset.index)]);
  }
}
