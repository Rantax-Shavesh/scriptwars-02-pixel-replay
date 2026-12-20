# PixelReplay — Script Wars 2026 · Task 02

A 16×16 pixel art studio with branching undo/redo and a time-lapse replay of every stroke. **Live demo:** https://rantax-shavesh.github.io/scriptwars-02-pixel-replay/ · Built with pure HTML, CSS and JavaScript — no libraries, no frameworks, no build step.

![PixelReplay desktop view](screenshots/desktop.png)

## What it does

- **16×16 DOM grid** built once as 256 `<div class="cell">` elements inside a CSS Grid (`grid-template-columns: repeat(16, minmax(0, 1fr))`). One delegated pointer listener set on `#grid` handles click and click-and-drag painting.
- **Tools**: Paint, Eraser (writes `null`) and a Paint Bucket (4-neighbour flood fill). A 16-swatch palette plus a custom `<input type="color">` picker.
- **Undo / Redo** buttons and `Ctrl+Z` / `Ctrl+Y` (also `Ctrl+Shift+Z`). A whole drag stroke or bucket fill is one undo unit. Painting after an undo discards the redo branch.
- **Time-lapse Replay**: clears the board visually, then replays every applied action in order at 1x / 2x / 4x speed. Editing is locked while it runs; pressing Replay again stops it.
- **Persistence**: artwork and action history auto-save to `localStorage` (`pixelreplay.state.v1`) and rebuild the undo/redo stacks on reload. Clear Board wipes both.
- **Export PNG** (512×512, nearest-neighbour upscale of the 16×16 board) and a live history panel.
- Responsive down to 390×844, keyboard operable, with visible focus rings and an `aria-live` status line.

## How it works

Everything lives in one `state` object. `init()` calls `buildGrid()` and `buildPalette()` once, loads saved data with `loadState()`, wires every listener in `bindEvents()`, then renders the board, toolbar and history. Painting flows through `onPointerDown` → `paintCell()` → `endStroke()` → `commitAction()`; undo/redo walk the stacks and repaint only the changed indices with `paintCellDom(index)`. Replay is a separate, cancellable timer loop over `actionLog` frames. `scheduleSave()` debounces writes by 150 ms and `flushSave()` writes synchronously on `pagehide`.

```js
const GRID = 16, CELLS = 256;
const STORAGE_KEY = 'pixelreplay.state.v1';
const REPLAY_BASE_MS = 320;                       // 2x: 160 ms, 4x: 80 ms
const SPEEDS = { 1: 320, 2: 160, 4: 80 };

state = {
  cells: Array(256).fill(null),   // hex color | null, index = y * 16 + x
  actionLog: [],                  // append-only; status: applied | undone | discarded
  undoStack: [], redoStack: [],    // references into actionLog
  nextActionId: 1,
  isReplaying: false,
  replayState: null,              // { frames, index, timerId, speed, token }
  replaySpeed: 1, replayToken: 0,
  // stroke, strokeTouched, painting, activePointerId track the live drag
};
```

## Answers to the brief's questions

### Q1 — When I drag across 5 cells in one go, what exact data are you pushing to undoStack? And if my mouse moves over the same cell twice during that drag, how do you make sure you don't overwrite its original color?

`onPointerDown` opens one stroke object `{ tool: 'stroke', color, erase, changes: [] }` and a `strokeTouched` Set. Each `pointermove` calls `paintCell(index)`: it compares `prev = state.cells[index]` with `next = state.stroke.color`, returns early when they match, otherwise writes the cell and appends `{ index, before: prev, after: next }` to `stroke.changes` **only if** `!strokeTouched.has(index)`. On `pointerup` (or `pointercancel`, `lostpointercapture`, window blur) `endStroke()` passes the whole stroke to `commitAction(stroke)`, which assigns `action.id = state.nextActionId++`, sets `status = 'applied'`, marks every action in `redoStack` as `'discarded'`, empties `redoStack`, and pushes the single action onto `actionLog` and `undoStack`. So undoStack receives **one action with five changes**, and `undo()` loops over those changes restoring `before` — all five cells revert with one undo.

Revisiting a cell: the second pass has `prev === next` (the cell already holds the stroke color), so `paintCell` returns before recording anything; `strokeTouched` is the second guard. Because changes are only appended on the first touch, the original `{ before }` entry is never overwritten.

### Q2 — For the replay feature, are you reading from undoStack or a separate log? Show me what happens in your code if I change the speed or hit Clear Board while a replay is running.

Replay never reads `undoStack`. `buildReplayFrames()` returns `state.actionLog.filter(action => action.status === 'applied')`. `startReplay()` stores those frames in `state.replayState = { frames, index, timerId, speed, token }`, blanks the DOM with `renderBoardFrom(null)`, locks the toolbar with `setToolbarDisabled(true)`, and calls `scheduleReplayStep()`. That applies each frame's `after` colors DOM-only via `paintCellDomWith()` and reschedules itself with `setTimeout(..., SPEEDS[replay.speed])`.

**Speed change:** `setReplaySpeed(speed)` updates `state.replaySpeed`; while replaying it clears `replayState.timerId`, sets `replayState.speed = speed`, and calls `scheduleReplayStep()` again from the same `replayState.index` — the next frame waits 160 ms (2x) or 80 ms (4x) instead of 320 ms.

**Clear Board:** `clearBoard()` first calls `cancelReplay({ restore: false })`. `cancelReplay` increments `state.replayToken`, clears the pending timer, sets `replayState = null` and `isReplaying = false`, and re-enables the toolbar; any already-queued callback exits because `replay.token !== state.replayToken`. Only then does `clearBoard()` wipe `cells`, `actionLog`, `undoStack`, `redoStack` and reset `nextActionId = 1` — so no stray timer can repaint the board. Scenario 9 of the E2E suite exercises all three paths.

## Acceptance checklist

- [x] Render a 16×16 interactive pixel grid using CSS Grid and Vanilla JS event delegation.
- [x] Support both click and click-and-drag painting smoothly, stopping cleanly if the pointer is released outside the grid.
- [x] Provide a color palette, custom `<input type="color">` picker, and an Eraser tool.
- [x] Implement working Undo and Redo buttons (plus Ctrl+Z / Ctrl+Y shortcuts).
- [x] Clear the Redo stack automatically whenever the user paints a new pixel after undoing.
- [x] Record every paint action in order and implement a "Replay" button that animates the artwork from a blank grid.
- [x] Support at least 2 replay speeds (1x and 2x or 4x) and prevent editing while replay is active.
- [x] Persist the current artwork in localStorage across page reloads and include a "Clear Board" button.
- [x] (Optional) Add a Paint Bucket (Flood Fill) tool or Export to PNG button — **both shipped**.
- [x] Validate the HTML, CSS, and JS code with zero console errors.
- [x] Document your Undo/Redo and Replay data structure, include screenshots or a short screen recording in the README, and deploy the live site.

## Screenshots

| Desktop | Mid-replay |
|---|---|
| ![Desktop studio](screenshots/desktop.png) | ![Replay at 12 of 84 actions](screenshots/replay.png) |

| Mobile 390×844 |
|---|
| ![Mobile layout](screenshots/mobile.png) |

## Run locally

No install, no build. From this folder:

```powershell
python -m http.server 8000
```

Then open http://localhost:8000 (or just open `index.html` directly).

Deploy notes: static files only, all asset paths relative, inline data-URI favicon, `.nojekyll` included for GitHub Pages.

QA: the 12-scenario Playwright suite (`_qa/test-02-pixel.cjs`, port 8102) covers load, grouped strokes, revisit guards, outside release, redo branch clearing, eraser/custom color/bucket, shortcuts, persistence, replay/speed/Clear, PNG download, reload of an all-undone state, and the 390px overflow check.

## More Script Wars 2026 entries

- [CadenceLock (Lite)](https://rantax-shavesh.github.io/scriptwars-01-cadence-lock/) - keystroke rhythm authenticator
- [PortalTab (2-Window)](https://rantax-shavesh.github.io/scriptwars-03-portal-tab/) - cross-window physics handoff
- [LogStream 50K (Lite)](https://rantax-shavesh.github.io/scriptwars-04-logstream-50k/) - zero-jank virtualized log terminal
- [GateCraft (Lite)](https://rantax-shavesh.github.io/scriptwars-05-gatecraft/) - tick-based logic simulator
