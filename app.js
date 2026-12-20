'use strict';

/* PixelReplay · 16×16 studio
   Pure vanilla DOM grid, branching undo/redo and a cancellable time-lapse replay. */

const GRID = 16;
const CELLS = GRID * GRID;
const STORAGE_KEY = 'pixelreplay.state.v1';
const REPLAY_BASE_MS = 320;
const SPEEDS = { 1: 320, 2: 160, 4: 80 };
const PALETTE = [
  '#141414', '#3b3a45', '#7a7887', '#c9c5d3',
  '#f4f0e6', '#ff4d24', '#ff8a3d', '#ffd12e',
  '#b8f229', '#2fbf71', '#37e6ff', '#295bff',
  '#6a4cff', '#d64bff', '#ff5fa2', '#8a5a3c',
];

const dom = {
  grid: document.getElementById('grid'),
  boardFrame: document.getElementById('board-frame'),
  status: document.getElementById('status'),
  undo: document.getElementById('undo'),
  redo: document.getElementById('redo'),
  exportPng: document.getElementById('export'),
  clear: document.getElementById('clear'),
  replay: document.getElementById('replay'),
  speeds: document.getElementById('speeds'),
  progress: document.getElementById('progress'),
  progressFill: document.getElementById('progress-fill'),
  progressText: document.getElementById('progress-text'),
  tools: document.getElementById('tools'),
  palette: document.getElementById('palette'),
  customColor: document.getElementById('custom-color'),
  hexReadout: document.getElementById('hex-readout'),
  historySummary: document.getElementById('history-summary'),
  historyList: document.getElementById('history-list'),
};

const state = {
  cells: Array(CELLS).fill(null),
  tool: 'paint',
  activeColor: PALETTE[0],
  undoStack: [],
  redoStack: [],
  actionLog: [],
  nextActionId: 1,
  isReplaying: false,
  replayState: null,
  replaySpeed: 1,
  replayToken: 0,
  stroke: null,
  strokeTouched: null,
  painting: false,
  activePointerId: null,
};

let cellEls = [];
let saveTimer = null;

/* ---------- Setup ---------- */

function init() {
  buildGrid();
  buildPalette();
  loadState();
  bindEvents();
  renderBoardFrom(state.cells);
  renderToolbar();
  renderSpeedControls();
  renderReplayProgress(0, 0);
  renderHistory();
  renderStatus();
  window._state = state; // read-only hook for the QA harness
}

function buildGrid() {
  const frag = document.createDocumentFragment();
  // role="grid" requires role="row" children; each row is display: contents so the
  // 16x16 CSS grid layout is unchanged.
  for (let row = 0; row < GRID; row += 1) {
    const rowEl = document.createElement('div');
    rowEl.className = 'grid-row';
    rowEl.setAttribute('role', 'row');
    for (let col = 0; col < GRID; col += 1) {
      const index = row * GRID + col;
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.index = String(index);
      cell.tabIndex = index === 0 ? 0 : -1; // roving tabindex: one stop for the whole grid
      cell.setAttribute('role', 'gridcell');
      cell.setAttribute('aria-rowindex', String(row + 1));
      cell.setAttribute('aria-colindex', String(col + 1));
      cell.setAttribute('aria-label', `${cellLabel(index)}: empty`);
      rowEl.appendChild(cell);
      cellEls.push(cell);
    }
    frag.appendChild(rowEl);
  }
  dom.grid.appendChild(frag);
}

function buildPalette() {
  for (const color of PALETTE) {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'swatch';
    swatch.dataset.color = color;
    swatch.style.setProperty('--swatch', color);
    swatch.setAttribute('aria-label', `Color ${color}`);
    swatch.setAttribute('aria-pressed', 'false');
    swatch.title = color;
    dom.palette.appendChild(swatch);
  }
}

function bindEvents() {
  dom.grid.addEventListener('pointerdown', onPointerDown);
  dom.grid.addEventListener('pointermove', onPointerMove);
  dom.grid.addEventListener('pointerup', endStroke);
  dom.grid.addEventListener('pointercancel', endStroke);
  dom.grid.addEventListener('lostpointercapture', endStroke);
  dom.grid.addEventListener('keydown', onGridKeyDown);
  dom.grid.addEventListener('focusin', onGridFocusIn);
  window.addEventListener('blur', endStroke);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('pagehide', flushSave);

  dom.undo.addEventListener('click', undo);
  dom.redo.addEventListener('click', redo);
  dom.exportPng.addEventListener('click', exportPng);
  dom.clear.addEventListener('click', clearBoard);
  dom.replay.addEventListener('click', onReplayClick);
  dom.speeds.addEventListener('click', onSpeedClick);
  dom.tools.addEventListener('click', onToolClick);
  dom.palette.addEventListener('click', onPaletteClick);
  dom.customColor.addEventListener('input', onCustomColor);
}

/* ---------- Painting ---------- */

function onPointerDown(event) {
  if (state.isReplaying) return;
  const cell = event.target.closest('.cell');
  if (!cell || !dom.grid.contains(cell)) return;
  event.preventDefault();
  dom.grid.setPointerCapture(event.pointerId);
  state.activePointerId = event.pointerId;
  const index = Number(cell.dataset.index);
  if (state.tool === 'fill') {
    floodFill(index);
    releaseCapture();
    return;
  }
  state.stroke = {
    tool: 'stroke',
    color: state.tool === 'eraser' ? null : state.activeColor,
    erase: state.tool === 'eraser',
    changes: [],
  };
  state.strokeTouched = new Set();
  state.painting = true;
  paintCell(index);
}

function onPointerMove(event) {
  if (!state.painting || event.pointerId !== state.activePointerId) return;
  const el = document.elementFromPoint(event.clientX, event.clientY);
  const cell = el ? el.closest('.cell') : null;
  if (!cell || !dom.grid.contains(cell)) return;
  paintCell(Number(cell.dataset.index));
}

function paintCell(index) {
  if (!state.stroke) return;
  const prev = state.cells[index];
  const next = state.stroke.color;
  if (prev === next) return;
  state.cells[index] = next;
  paintCellDom(index);
  if (!state.strokeTouched.has(index)) {
    state.strokeTouched.add(index);
    state.stroke.changes.push({ index, before: prev, after: next });
  }
}

function endStroke() {
  const stroke = state.stroke;
  state.painting = false;
  state.stroke = null;
  state.strokeTouched = null;
  releaseCapture();
  if (stroke && stroke.changes.length) commitAction(stroke);
}

function releaseCapture() {
  if (state.activePointerId !== null && dom.grid.hasPointerCapture(state.activePointerId)) {
    dom.grid.releasePointerCapture(state.activePointerId);
  }
  state.activePointerId = null;
}

function floodFill(startIndex) {
  if (state.isReplaying) return;
  const target = state.cells[startIndex];
  const color = state.activeColor;
  if (target === color) return;

  const changes = [];
  const stack = [startIndex];
  const seen = new Set([startIndex]);

  while (stack.length) {
    const index = stack.pop();
    if (state.cells[index] !== target) continue;
    changes.push({ index, before: state.cells[index], after: color });
    state.cells[index] = color;
    const x = index % GRID;
    const y = Math.floor(index / GRID);
    const neighbours = [];
    if (x > 0) neighbours.push(index - 1);
    if (x < GRID - 1) neighbours.push(index + 1);
    if (y > 0) neighbours.push(index - GRID);
    if (y < GRID - 1) neighbours.push(index + GRID);
    for (const neighbour of neighbours) {
      if (!seen.has(neighbour) && state.cells[neighbour] === target) {
        seen.add(neighbour);
        stack.push(neighbour);
      }
    }
  }

  for (const change of changes) paintCellDom(change.index);
  commitAction({ tool: 'fill', color, changes });
}

/* ---------- Keyboard painting (WAI-ARIA grid pattern) ---------- */

function setRovingCell(index) {
  for (const cell of cellEls) {
    cell.tabIndex = Number(cell.dataset.index) === index ? 0 : -1;
  }
}

function onGridFocusIn(event) {
  const cell = event.target.closest('.cell');
  if (cell && dom.grid.contains(cell)) setRovingCell(Number(cell.dataset.index));
}

function onGridKeyDown(event) {
  if (state.isReplaying) return;
  const cell = event.target.closest('.cell');
  if (!cell || !dom.grid.contains(cell)) return;
  const index = Number(cell.dataset.index);
  const x = index % GRID;
  const y = Math.floor(index / GRID);
  let next = -1;
  switch (event.key) {
    case 'ArrowLeft': next = x > 0 ? index - 1 : index; break;
    case 'ArrowRight': next = x < GRID - 1 ? index + 1 : index; break;
    case 'ArrowUp': next = y > 0 ? index - GRID : index; break;
    case 'ArrowDown': next = y < GRID - 1 ? index + GRID : index; break;
    case 'Home': next = event.ctrlKey ? 0 : y * GRID; break;
    case 'End': next = event.ctrlKey ? CELLS - 1 : y * GRID + GRID - 1; break;
    case ' ':
    case 'Enter':
      event.preventDefault();
      if (state.tool === 'fill') floodFill(index);
      else paintCellByKeyboard(index);
      return;
    default: return;
  }
  event.preventDefault();
  cellEls[next].focus();
}

function paintCellByKeyboard(index) {
  const before = state.cells[index];
  const after = state.tool === 'eraser' ? null : state.activeColor;
  if (before === after) return;
  state.cells[index] = after;
  paintCellDom(index);
  commitAction({
    tool: state.tool === 'eraser' ? 'eraser' : 'stroke',
    color: after,
    erase: state.tool === 'eraser',
    changes: [{ index, before, after }],
  });
}

/* ---------- Commit / undo / redo ---------- */

function commitAction(action) {
  if (!action.changes.length) return;
  action.id = state.nextActionId++;
  action.status = 'applied';
  for (const discarded of state.redoStack) discarded.status = 'discarded';
  state.redoStack.length = 0;
  state.actionLog.push(action);
  state.undoStack.push(action);
  scheduleSave();
  renderToolbar();
  renderHistory();
  renderStatus();
}

function undo() {
  if (state.isReplaying) return;
  const action = state.undoStack.pop();
  if (!action) return;
  for (const change of action.changes) {
    state.cells[change.index] = change.before;
    paintCellDom(change.index);
  }
  action.status = 'undone';
  state.redoStack.push(action);
  scheduleSave();
  renderToolbar();
  renderHistory();
  renderStatus();
}

function redo() {
  if (state.isReplaying) return;
  const action = state.redoStack.pop();
  if (!action) return;
  for (const change of action.changes) {
    state.cells[change.index] = change.after;
    paintCellDom(change.index);
  }
  action.status = 'applied';
  state.undoStack.push(action);
  scheduleSave();
  renderToolbar();
  renderHistory();
  renderStatus();
}

function clearBoard() {
  if (state.isReplaying) cancelReplay({ restore: false });
  state.cells.fill(null);
  state.actionLog.length = 0;
  state.undoStack.length = 0;
  state.redoStack.length = 0;
  state.nextActionId = 1;
  state.stroke = null;
  state.strokeTouched = null;
  state.painting = false;
  releaseCapture();
  renderBoardFrom(state.cells);
  renderToolbar();
  renderHistory();
  renderReplayProgress(0, 0);
  notice('Board cleared.');
  scheduleSave();
}

/* ---------- Replay ---------- */

function buildReplayFrames() {
  return state.actionLog.filter((action) => action.status === 'applied');
}

function onReplayClick() {
  if (state.isReplaying) cancelReplay({ restore: true });
  else startReplay();
}

function startReplay() {
  if (state.isReplaying) return;
  const frames = buildReplayFrames();
  if (!frames.length) {
    notice('Nothing to replay yet.');
    return;
  }
  state.isReplaying = true;
  const token = ++state.replayToken;
  state.replayState = { frames, index: 0, timerId: null, speed: state.replaySpeed, token };
  renderBoardFrom(null);
  setToolbarDisabled(true);
  renderSpeedControls();
  renderReplayProgress(0, frames.length);
  renderStatus();
  scheduleReplayStep();
}

function scheduleReplayStep() {
  const replay = state.replayState;
  if (!replay) return;
  replay.timerId = setTimeout(() => {
    if (replay.token !== state.replayToken) return;
    const frame = replay.frames[replay.index];
    if (!frame) {
      finishReplay();
      return;
    }
    for (const change of frame.changes) paintCellDomWith(change.index, change.after);
    replay.index += 1;
    renderReplayProgress(replay.index, replay.frames.length);
    scheduleReplayStep();
  }, SPEEDS[replay.speed] || REPLAY_BASE_MS);
}

function setReplaySpeed(speed) {
  if (!SPEEDS[speed]) return;
  state.replaySpeed = speed;
  if (!state.isReplaying || !state.replayState) {
    renderSpeedControls();
    return;
  }
  clearTimeout(state.replayState.timerId);
  state.replayState.speed = speed;
  renderSpeedControls();
  renderStatus();
  scheduleReplayStep();
}

function cancelReplay({ restore = true } = {}) {
  state.replayToken += 1;
  if (state.replayState && state.replayState.timerId) clearTimeout(state.replayState.timerId);
  state.replayState = null;
  state.isReplaying = false;
  setToolbarDisabled(false);
  if (restore) renderBoardFrom(state.cells);
  renderReplayProgress(0, buildReplayFrames().length);
  renderStatus();
}

function finishReplay() {
  cancelReplay({ restore: false });
  renderStatus();
}

function onSpeedClick(event) {
  const button = event.target.closest('.speed');
  if (!button) return;
  setReplaySpeed(Number(button.dataset.speed));
}

/* ---------- Rendering ---------- */

function paintCellDom(index) {
  paintCellDomWith(index, state.cells[index]);
}

function paintCellDomWith(index, color) {
  const el = cellEls[index];
  if (!el) return;
  if (color) {
    el.style.backgroundColor = color;
    el.style.backgroundImage = 'none';
    el.classList.add('filled');
    el.setAttribute('aria-label', `${cellLabel(index)}: ${color}`);
  } else {
    el.style.backgroundColor = '';
    el.style.backgroundImage = '';
    el.classList.remove('filled');
    el.setAttribute('aria-label', `${cellLabel(index)}: empty`);
  }
}

function cellLabel(index) {
  return `Row ${Math.floor(index / GRID) + 1}, column ${(index % GRID) + 1}`;
}

function renderBoardFrom(source) {
  for (let index = 0; index < CELLS; index += 1) {
    paintCellDomWith(index, source ? source[index] : null);
  }
}

function renderToolbar() {
  const frames = buildReplayFrames();
  dom.undo.disabled = state.isReplaying || state.undoStack.length === 0;
  dom.redo.disabled = state.isReplaying || state.redoStack.length === 0;
  dom.replay.disabled = !state.isReplaying && frames.length === 0;
  dom.replay.textContent = state.isReplaying ? 'Stop replay' : 'Replay';
  for (const button of dom.tools.querySelectorAll('.tool')) {
    button.setAttribute('aria-pressed', String(button.dataset.tool === state.tool));
    button.disabled = state.isReplaying;
  }
  for (const swatch of dom.palette.querySelectorAll('.swatch')) {
    swatch.setAttribute('aria-pressed', String(swatch.dataset.color.toLowerCase() === state.activeColor.toLowerCase()));
    swatch.disabled = state.isReplaying;
  }
  dom.customColor.disabled = state.isReplaying;
  dom.hexReadout.textContent = state.activeColor.toUpperCase();
  dom.grid.classList.toggle('is-replaying', state.isReplaying);
  dom.boardFrame.classList.toggle('is-replaying', state.isReplaying);
  renderSpeedControls();
}

function setToolbarDisabled(locked) {
  for (const el of dom.tools.querySelectorAll('.tool')) el.disabled = locked;
  for (const el of dom.palette.querySelectorAll('.swatch')) el.disabled = locked;
  dom.customColor.disabled = locked;
  dom.grid.classList.toggle('is-replaying', locked);
  dom.boardFrame.classList.toggle('is-replaying', locked);
  renderToolbar();
}

function renderSpeedControls() {
  for (const button of dom.speeds.querySelectorAll('.speed')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === state.replaySpeed));
  }
}

function renderReplayProgress(done, total) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  dom.progressFill.style.width = `${percent}%`;
  dom.progressText.textContent = `${done} / ${total}`;
  dom.progress.setAttribute('aria-valuenow', String(done));
  dom.progress.setAttribute('aria-valuemax', String(total));
  if (state.isReplaying) renderStatus();
}

function renderStatus(message) {
  if (typeof message === 'string') {
    dom.status.textContent = message;
    return;
  }
  if (state.isReplaying && state.replayState) {
    dom.status.textContent = `Replaying ${state.replayState.index} / ${state.replayState.frames.length} actions · ${state.replayState.speed}x`;
    return;
  }
  dom.status.textContent = 'Paint by clicking or dragging.';
}

function notice(message) {
  dom.status.textContent = message;
}

function renderHistory() {
  const applied = state.actionLog.filter((action) => action.status === 'applied');
  const strokes = applied.filter((action) => action.tool === 'stroke').length;
  const fills = applied.filter((action) => action.tool === 'fill').length;
  dom.historySummary.textContent = `${applied.length} actions · ${strokes} strokes${fills ? ` · ${fills} fills` : ''}`;
  dom.historyList.replaceChildren();

  const recent = state.actionLog.slice(-4).reverse();
  if (!recent.length) {
    const empty = document.createElement('li');
    empty.className = 'history-empty';
    empty.textContent = 'No actions yet.';
    dom.historyList.appendChild(empty);
    return;
  }

  for (const action of recent) {
    const item = document.createElement('li');
    item.className = 'history-item';
    const label = document.createElement('span');
    label.className = 'history-label';
    const kind = action.tool === 'fill' ? 'fill' : action.erase ? 'erase' : 'stroke';
    label.textContent = `#${String(action.id).padStart(2, '0')} ${kind} · ${action.changes.length} px`;
    const status = document.createElement('span');
    status.className = `history-status is-${action.status}`;
    status.textContent = action.status;
    item.append(label, status);
    dom.historyList.appendChild(item);
  }
}

/* ---------- Tools, color, keyboard ---------- */

function onToolClick(event) {
  const button = event.target.closest('.tool');
  if (!button || state.isReplaying) return;
  state.tool = button.dataset.tool;
  renderToolbar();
}

function onPaletteClick(event) {
  const swatch = event.target.closest('.swatch');
  if (!swatch || state.isReplaying) return;
  state.activeColor = swatch.dataset.color;
  state.tool = 'paint';
  renderToolbar();
}

function onCustomColor(event) {
  if (state.isReplaying) return;
  state.activeColor = event.target.value;
  state.tool = 'paint';
  renderToolbar();
}

function onKeyDown(event) {
  const target = event.target;
  if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
  if (state.isReplaying) return;

  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();

  if (modifier) {
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if ((key === 'z' && event.shiftKey) || key === 'y') {
      event.preventDefault();
      redo();
    }
    return;
  }
  if (event.altKey) return;

  if (key === 'b') {
    state.tool = 'paint';
    renderToolbar();
  } else if (key === 'e') {
    state.tool = 'eraser';
    renderToolbar();
  } else if (key === 'g') {
    state.tool = 'fill';
    renderToolbar();
  }
}

/* ---------- Export PNG ---------- */

function exportPng() {
  if (!state.cells.some((color) => color !== null)) {
    notice('Nothing to export yet.');
    return;
  }

  const source = document.createElement('canvas');
  source.width = GRID;
  source.height = GRID;
  const sourceCtx = source.getContext('2d');
  state.cells.forEach((color, index) => {
    if (!color) return;
    sourceCtx.fillStyle = color;
    sourceCtx.fillRect(index % GRID, Math.floor(index / GRID), 1, 1);
  });

  const output = document.createElement('canvas');
  output.width = 512;
  output.height = 512;
  const outputCtx = output.getContext('2d');
  outputCtx.imageSmoothingEnabled = false;
  outputCtx.drawImage(source, 0, 0, output.width, output.height);

  output.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pixelreplay.png';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}

/* ---------- Persistence ---------- */

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 150);
}

function saveNow() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1,
      cells: state.cells,
      actions: state.actionLog,
      nextActionId: state.nextActionId,
    }));
  } catch (error) {
    /* Quota or privacy mode: keep working in memory. */
  }
}

function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveNow();
}

function loadState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch (error) {
    saved = null;
  }
  if (!saved || saved.version !== 1) return;

  if (Array.isArray(saved.cells) && saved.cells.length === CELLS && saved.cells.every((cell) => cell === null || typeof cell === 'string')) {
    state.cells = saved.cells.slice();
  }

  const actions = Array.isArray(saved.actions) ? saved.actions.filter(isValidAction) : [];
  state.actionLog = actions;
  state.undoStack = actions.filter((action) => action.status === 'applied');
  state.redoStack = actions.filter((action) => action.status === 'undone').reverse();
  const maxId = actions.reduce((max, action) => Math.max(max, action.id), 0);
  const savedNext = Number.isInteger(saved.nextActionId) ? saved.nextActionId : 1;
  state.nextActionId = Math.max(savedNext, maxId + 1, 1);
}

function isValidAction(action) {
  if (!action || !Number.isInteger(action.id)) return false;
  if (action.tool !== 'stroke' && action.tool !== 'fill') return false;
  if (action.status !== 'applied' && action.status !== 'undone' && action.status !== 'discarded') return false;
  if (!Array.isArray(action.changes)) return false;
  return action.changes.every((change) => change
    && Number.isInteger(change.index)
    && change.index >= 0
    && change.index < CELLS
    && (change.before === null || typeof change.before === 'string')
    && (change.after === null || typeof change.after === 'string'));
}

init();
