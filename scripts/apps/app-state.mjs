/**
 * Whether a window is open, and settings menus that reuse their open window.
 *
 * `ApplicationV2#rendered` is true only in the state RENDERED, so it is false while any part re-renders. A check on
 * it drops a change that arrives meanwhile (a debounced re-render does nothing, a menu click opens nothing), so these
 * helpers look at the state and the element instead.
 */
const { ApplicationV2 } = foundry.applications.api;

/**
 * Whether a window is open: rendering or rendered, with its element in the page; not closing or closed.
 * @param {foundry.applications.api.ApplicationV2|null|undefined} app
 * @returns {boolean}
 */
export function isOpen(app) {
  return Boolean(app?.element?.isConnected) && (app.state >= ApplicationV2.RENDER_STATES.RENDERING);
}

/**
 * Settings menus create a new instance on every click (Foundry's settings window does `new menu.type()` and renders
 * it); with this mixin the click renders the open window instead of opening a second one.
 * @template {typeof foundry.applications.api.ApplicationV2} T
 * @param {T} Base
 * @returns {T}
 */
export function SingleWindowMixin(Base) {
  return class SingleWindow extends Base {
    /** @inheritDoc */
    async render(options, _options) {
      const existing = foundry.applications.instances.get(this.id);
      if ( existing && (existing !== this) && isOpen(existing) ) return existing.render(options, _options);
      return super.render(options, _options);
    }
  };
}
