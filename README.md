# Stagecraft (Foundry VTT v13)

> This branch is the version for Foundry VTT v13. It receives bug fixes only; new features are developed for v14 on `main`.

A Foundry VTT module for scenes told with pictures: **stages** (mood images as the background of one stage scene) and **cards** (NPC portraits shown to the players as a layer above it).

## Features

**Stages**
- One fixed stage scene. Switching a stage replaces its background image and size; no scene per image, no actors.
- Reads a folder of images, subfolders included. Locations and variants come from the file names (`Harbor (Night).webp` is the variant “Night” of “Harbor”), without any setup per image.
- Stage browser with search, tags and filters; tags can be edited for many images at once and renamed in the selection or everywhere. Sorted by name, recently shown first, by session tag, or grouped by a tag prefix (such as Location). The stage and the card browser open where they were last left; the window menu resets them.
- Tags can be exported as JSON with one entry per tile (all tiles, or only those without tags), filled in outside Foundry and imported again.
- Transitions between stages (cross-fade, dip to black, wipes, iris) and a view lock: players see the stage fitted to their screen and cannot pan or zoom.
- Light presets: lights and walls saved per stage variant and restored on every switch.

**Cards**
- NPC portraits (2:3) as an HTML layer, visible while a client views the stage scene.
- A cast of up to 12 cards, each shown or hidden. The players see the shown cards in the order of the cast; a speaker is highlighted and the others are dimmed.
- Card browser with search, tags and the same sort orders, drag and drop into the cast, several entrance animations.
- Planning mode: prepare the next cards as a draft the players do not see, then show it in one step.
- Saved dialogs (cards, speaker and optionally a stage) shown with one click, and a history of the last five casts.
- Anonymous cards (turn them on in the settings): a card whose name the players do not know yet shows with a name tag (such as a plate reading “Unknown”) over its name plate. *Hide Name* and *Show Name* in a card's context menu set it, also for a selection; revealing a name can be animated. *Name tags* in the module settings sets the tag image and its place per aspect ratio of the cards, and can find the place on a sample card.

**During a session**
- A session strip above the macro bar keeps the browsers closed while playing: choose a session (the tags “Session:…”), and it lists that session's stages and, as two tabs, its dialogs and its cards. A click shows a stage, a dialog or a card like in the browsers. Buttons in the strip open the two browsers and end the dialog. A setting lets the strip take the macro bar's place while it is open.
- A quick search finds stages, cards and dialogs as you type. Enter or a click does what a click in the browsers does.
- Session log (turn it on in the settings): a red dot in the title bar of the stage and the card browser and beside “Session” in the session strip records what the players see – the active scene, the stage, the shown cards with speaker and dialog. After the stop the recording can be downloaded as Markdown (a timeline for your session notes) or JSON; *Session logs* in the module settings lists all recordings. Starting again within five minutes, or reloading while recording, goes on in the same recording.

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
   - set the **stage folder** and the **card folder** (on The Forge, choose “The Forge Asset Library” as the source).
3. Open the **stage browser** or the **card browser** from the **Stagecraft** group in the scene controls (left). Choose *Rescan* in the window menu (⋮) to read the folder. The same group opens the **session strip** and the **quick search**.
4. Click a stage to show it, click a card to add it to the cast.

Keybindings for opening and closing the stage browser, the card browser and the session strip, for opening the quick search, *End Dialog*, *End speaker* and *Show draft* can be set under *Configure Controls*.

## GM data

Data only the GM needs (tags, recently shown, light presets, dialogs, stage names and the unknown names of cards) is stored as JSON files per world, not in the world settings, so players never load it.

- **Where:** set *GM data storage* and *GM data folder* in the module settings. By default the files are in `stagecraft/worlds/<world id>` in the user data folder; on The Forge they are in the Asset Library under `modules/stagecraft/worlds/<world id>`.
- **Saving:** a change applies at once and is saved in the background about a second later. The info button in the stage and card browser turns orange while changes are waiting and red if saving fails; its tooltip tells the details, and clicking it then tries again.
- **Backups:** at the first save of a session the previous file is kept as a backup (five per kind). *GM data backups* in the module settings lists them and restores one.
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
```

## License

[MIT](LICENSE)
