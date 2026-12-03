/**
 * Error messages as notifications. A message often names a file, a tag or a dialog; Foundry only cleans a
 * notification's HTML (scripts go, markup stays), so the text is escaped and shows as written.
 */

/**
 * Show an error's message to the user.
 * @param {unknown} err
 */
export function notifyError(err) {
  ui.notifications.error(foundry.utils.escapeHTML(err instanceof Error ? err.message : String(err)));
}
