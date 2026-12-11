# Stagecraft (Foundry VTT v13)

> This branch is the version for Foundry VTT v13. It receives bug fixes only; new features are developed for v14 on `main`.

A Foundry VTT module for scenes told with pictures: **stages** (mood images as the background of one stage scene), **cards** (NPC portraits shown to the players as a layer above it) and **handouts** (letters, maps and sketches everyone sees at once, on any scene).

## Features

**Stages**
- One fixed stage scene. Switching a stage replaces its background image and size; no scene per image, no actors.
- Reads a folder of images, subfolders included. Locations and variants come from the file names (`Harbor (Night).webp` is the variant “Night” of “Harbor”), without any setup per image.
- Stage browser with search, tags and filters; tags can be edited for many images at once and renamed in the selection or everywhere. Sorted by name, recently shown first, by session tag, grouped by a tag prefix (such as Location), or *Manual*: with a filter “Session:…” in the order of that session in the session strip, where tiles can be dragged (or moved with Alt+← / Alt+→) to change it. A filter can also exclude: type `-` before a tag (`-Location:Ivory Cavern`) or a word, or click a filter to turn it round. *Only Without Stage Name* in the filter menu lists the stages that have no name of their own yet. The search finds a stage by its stage name as well as by its file name; *Sort by Name* in the module settings decides whether sorting by name goes by the file name or by the stage name where one is set (also for the handouts and the session strip). The stage and the card browser open where they were last left; the window menu resets them.
- Tags can be exported as JSON with one entry per tile (all tiles, or only those without tags), filled in outside Foundry and imported again.
- The browsers show small preview images, made once and kept in a folder of their own (*Preview Image Cache* in the module settings). *Recreate Preview Images* in a tile's context menu makes them again for that tile or the selection, for example after an image was renamed to the name another image had before.
- Each browser can show a list instead of tiles (*View* in the filter menu, kept per browser): one row per entry with its name, its tags and its variants, and at the end only the marks that apply (on the stage, light preset, speaking, shown or hidden). *List Without Thumbnails* loads no preview images at all; resting the pointer on a name or holding the magnifier shows that one image. Everything else works as with tiles; with *Manual* a row is dragged up or down, or moved with Alt+↑ / Alt+↓.
- Transitions between stages (cross-fade, dip to black, wipes, iris) and a view lock: players see the stage fitted to their screen and cannot pan or zoom.
- Light presets: lights and walls saved per stage variant and restored on every switch.

**Cards**
- NPC portraits (2:3) as an HTML layer, visible while a client views the stage scene.
- A cast of up to 12 cards, each shown or hidden. The players see the shown cards in the order of the cast; a speaker is highlighted and the others are dimmed.
- Card browser with search, tags and the same sort orders, drag and drop into the cast, several entrance animations.
- Planning mode: prepare the next cards as a draft the players do not see, then show it in one step.
- Saved dialogs (cards, speaker and optionally a stage) shown with one click, and a history of the last five casts.
- Anonymous cards (turn them on in the settings): a card whose name the players do not know yet shows with a name tag (such as a plate reading “Unknown”) over its name plate. *Hide Name* and *Show Name* in a card's context menu set it, also for a selection; revealing a name can be animated. *Name Tags* in the module settings sets the tag image and its place per aspect ratio of the cards, and can find the place on a sample card.

**Handouts**
- Letters, maps, sketches and other images in any format, read from a folder of their own with variants and tags like stages and cards.
- Handout browser: a click shows a handout to everyone, on any scene, large in the free area between Foundry's interface; another click takes it away, a variant swaps in place. Players see the same and operate nothing; players who join later see it at once.
- The handout browser has the same search, tags and sort orders; *Recently Shown First* puts the handouts last shown to the players in front, *Only Without Name* in the filter menu the handouts without a name for the players. The search also finds a handout by its name for the players.
- *Layout of the Handout Browser* in the module settings decides how it shows handouts of different formats: rows of one height with each handout in its format (the default), columns of one width, or square tiles (the whole handout, cropped, loose without a box, or on a blurred copy of itself).
- One frame image around all handouts (*Handout Frame* in the module settings): choose or upload an image with a transparent inside, Stagecraft measures its inner edge and corners and previews it in three formats. Its strength on screen is set once in percent, so its lines are equally thick around every handout. A handout with a transparent edge (a torn note, a cut-out map) shows without it; the tags `Frame:None` and `Frame:On` decide for single handouts. The magnifier in the browser shows a handout as the players see it.
- Settings for the size (free area or full screen above the interface), the shown cards meanwhile (dimmed behind it, hidden, or above it beside the handout), the entrance (fade, come closer, lay down) and the switch between handouts (cross-fade, one after the other, or the frame adapts to the new format). With reduced motion every change is a short fade.
- Section for everyone (on by default): zoom the shown handout with the mouse wheel and move it by dragging; everyone sees the same section, the players glide there. With *Zoom Only with Shift* (a setting of the GM's browser) the wheel zooms only while Shift is held, so scrolling does not zoom by accident. A double click or *Whole Handout* in the menu on the handout shows all of it again.
- *Close Handout* in the browser, in the Stagecraft group of the scene controls, in a menu on the handout (after resting the pointer on it), with a keybinding, or with Escape while no window has the focus.
- A name for the players (click the name on a tile, or *Change Name* in its context menu, also for several handouts at once) stands above the handout as a title for everyone, between two fine lines, and is read by screen readers instead of the file name, which often says too much. Without a label nothing stands there. The session strip and the quick search show and find it like a stage name.

**During a session**
- A session strip above the macro bar keeps the browsers closed while playing: choose a session (the tags “Session:…”), and it lists that session's stages and, as three tabs, its dialogs, its cards and its handouts. A click shows a stage, a dialog, a card or a handout like in the browsers. Buttons in the strip open the three browsers, end the dialog and close the handout. Each row can be put into an order of its own for the session: drag an item to another place, or move it with Alt+← / Alt+→; *Sort by Name* in its context menu goes back. A setting lets the strip take the macro bar's place while it is open.
- A quick search finds stages, cards, dialogs and handouts as you type. Enter or a click does what a click in the browsers does.
- Session log (turn it on in the settings): a red dot in the title bar of the stage and the card browser and beside “Session” in the session strip records what the players see – the active scene, the stage, the shown cards with speaker and dialog, and the handout shown. After the stop the recording can be downloaded as Markdown (a timeline for your session notes) or JSON; *Session Logs* in the module settings lists all recordings. Starting again within five minutes, or reloading while recording, goes on in the same recording. While recording, the players' browsers also measure how long each stage, card and handout takes until it is on their screen, and how long joining took; the Markdown download shows this as *Player Load Times*.

**Interface**
- *Collapse Sidebar* in the stage, the card and the handout browser collapses the players' sidebar with every stage switch, before the first card, or before a handout is shown, so the image gets the room; for the GM only in the player view. A player may open it again. On a common display of Monk's Common Display the sidebar stays open.
- *Macro Bar* in the module settings, chosen by each user, players included: *Always Shown* (the default), *Shown on Hover at the Bottom Edge* or *Hidden*. On hover, the bar waits below the edge of the screen and glides up once the pointer rests at the bottom edge for a moment; passing by does not bring it up. It stays up while its context menu is open or the keyboard focus is in it, and something dragged to the bottom edge brings it up for the drop. This needs a mouse; on a touch screen the bar cannot be reached that way. Collapsed or hidden, the bar leaves its room to the cards and handouts. The macro keys 1–0 work in every case. For a GM the setting applies to the open session strip as well: both bars collapse and glide up together, or the strip alone while it replaces the macro bar; opening the strip while the bars are hidden shows them.
- With Argon – Combat HUD and its setting *Hide Macro Bar and Player list*, the session strip is hidden along with the macro bar while the HUD is open, and the bottom edge brings neither up.
- *Toggle Macro Bar* (unbound, set it under *Configure Controls*) switches between that setting and *Always Shown*; the switch is kept until the next press or until the setting changes.
- Other modules that change the macro bar (for example to hide it) may clash with this; use only one of them for it.

## Requirements

- Foundry VTT v13 (13.351 or a later v13 build).
- No dependency on a game system; tested with D&D 5e.

## Installation

In Foundry, go to *Add-on Modules → Install Module* and paste this manifest URL:

```
https://raw.githubusercontent.com/Celldweller/stagecraft/v13/module.json
```

It always points to the latest v13 release, so updates stay on the v13 version.

## Getting started

1. Enable Stagecraft in your world.
2. In *Game Settings → Configure Settings → Stagecraft*:
   - choose or create the **stage scene**,
   - set the **stage folder**, the **card folder** and the **handout folder** (on The Forge, choose “The Forge Asset Library” as the source).
3. Open the **stage browser**, the **card browser** or the **handout browser** from the **Stagecraft** group in the scene controls (left). Choose *Rescan* in the window menu (⋮) to read the folder. The same group opens the **session strip** and the **quick search**.
4. Click a stage to show it, click a card to add it to the cast, click a handout to show it to everyone.

Keybindings for opening and closing the stage, card and handout browsers and the session strip, for opening the quick search, *End Dialog*, *End Speaker*, *Show Draft* and *Close Handout* can be set under *Configure Controls*.

## GM data

Data only the GM needs (tags, recently shown, light presets, dialogs, stage names, the unknown names of cards, the names of handouts for the players, which preview images were recreated and the order of the session strip) is stored as JSON files per world, not in the world settings, so players never load it.

- **Where:** set *GM Data Storage* and *GM Data Folder* in the module settings. By default the files are in `stagecraft/worlds/<world id>` in the user data folder; on The Forge they are in the Asset Library under `modules/stagecraft/worlds/<world id>`.
- **Saving:** a change applies at once and is saved in the background about a second later. The info button in the stage and card browser turns orange while changes are waiting and red if saving fails; its tooltip tells the details, and clicking it then tries again.
- **Backups:** at the first save of a session the previous file is kept as a backup (five per kind). *GM Data Backups* in the module settings lists them and restores one.
- **Moving:** after changing the folder, Stagecraft offers to copy the data to the new place. Files already there are used as they are.
- Data from older versions moves from the world settings to the files on the first start.
- Recordings of the session log are files of their own in the subfolder `session-logs`, named after their start (for example `2026-11-28_20-14-05.json`).
- The files are not secret: users allowed to browse files (by default trusted players) can find them in the file browser.

## Macros

The API is available as `game.modules.get("stagecraft").api`. Calls that change something are reserved for the GM.

```js
// End the dialog: empty the cast
await game.modules.get("stagecraft").api.cards.removeAll();

// Show a saved dialog, with its stage if it has one
await game.modules.get("stagecraft").api.dialogs.show("Pilgrims at the well");

// Take the shown handout away
await game.modules.get("stagecraft").api.handouts.close();
```

## License

[MIT](LICENSE)
