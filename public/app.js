let user = sessionStorage.getItem('nickname') || '';
let boardId = null;
let pageId = null;
let tool = 'pen';
let zoom = 1;
let ws = null;
let pages = [];
let shapes = [];
let history = [];
let stack = { undo: [], redo: [] };
let drawing = null;
let moving = null;
let rafId = 0;
let thumbTimer = null;

const BADGES = [
  { id: 'first', label: 'First Stroke', desc: 'Draw your first item' },
  { id: 'ten', label: 'Shape Master', desc: 'Draw 10 items' },
  { id: 'text', label: 'Storyteller', desc: 'Add text to a board' },
  { id: 'page', label: 'Multi-Pager', desc: 'Add a new page' },
  { id: 'undo', label: 'Time Traveler', desc: 'Use Undo or Redo' },
  { id: 'export', label: 'Photographer', desc: 'Export a JPEG' },
];

const TITLES = ['Doodler', 'Sketcher', 'Artist', 'Designer', 'Master', 'Legend'];
let game = JSON.parse(localStorage.getItem('sketch_game') || '{"xp":0,"drawn":0,"badges":[]}');
let combo = 0;
let comboTimer = null;
let toastTimer = null;

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');

if (user) showList();

function saveGame() {
  localStorage.setItem('sketch_game', JSON.stringify(game));
}

function getLevel() {
  const lvl = Math.floor(game.xp / 100) + 1;
  const title = TITLES[Math.min(lvl - 1, TITLES.length - 1)];
  return { lvl, title, progress: game.xp % 100 };
}

function updateGameUI() {
  const { lvl, title, progress } = getLevel();
  const lvlEl = document.getElementById('level-label');
  if (lvlEl) {
    lvlEl.textContent = `Lv. ${lvl} ${title}`;
    document.getElementById('xp-fill').style.width = progress + '%';
    document.getElementById('xp-text').textContent = `${progress}/100 XP`;
    document.getElementById('badges-btn').textContent = `Badges (${game.badges.length}/${BADGES.length})`;
  }
  const listXp = document.getElementById('list-xp');
  if (listXp) listXp.textContent = `Lv. ${lvl} · ${game.xp} XP`;
  renderBadges();
}

function showToast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function popXp(text, x, y) {
  const div = document.createElement('div');
  div.className = 'xp-pop';
  div.textContent = text;
  div.style.left = (x || window.innerWidth / 2) + 'px';
  div.style.top = (y || 70) + 'px';
  document.getElementById('xp-popups').appendChild(div);
  setTimeout(() => div.remove(), 900);
}

function unlock(id) {
  if (game.badges.includes(id)) return;
  game.badges.push(id);
  const b = BADGES.find((x) => x.id === id);
  saveGame();
  if (b) showToast(`Badge Unlocked: ${b.label}! (+25 XP)`);
  game.xp += 25;
  saveGame();
  updateGameUI();
}

function gainXp(amount, x, y, isDraw = false) {
  const oldLvl = getLevel().lvl;
  let bonus = 0;
  if (isDraw) {
    combo++;
    clearTimeout(comboTimer);
    comboTimer = setTimeout(() => {
      combo = 0;
      document.getElementById('combo-badge').classList.add('hidden');
    }, 3500);
    if (combo >= 2) {
      bonus = 5;
      const badge = document.getElementById('combo-badge');
      badge.textContent = `${combo}x Combo!`;
      badge.classList.remove('hidden');
    }
    game.drawn++;
    unlock('first');
    if (game.drawn >= 10) unlock('ten');
  }
  const total = amount + bonus;
  game.xp += total;
  saveGame();
  popXp(`+${total} XP`, x, y);
  if (getLevel().lvl > oldLvl) showToast(`LEVEL UP! You are now Lv. ${getLevel().lvl} ${getLevel().title}!`);
  updateGameUI();
}

function renderBadges() {
  const ul = document.getElementById('badges-list');
  if (!ul) return;
  ul.innerHTML = '';
  for (const b of BADGES) {
    const ok = game.badges.includes(b.id);
    const li = document.createElement('li');
    li.className = 'badge-item' + (ok ? ' unlocked' : '');
    li.textContent = (ok ? '[OK] ' : '[  ] ') + b.label + ' — ' + b.desc;
    ul.appendChild(li);
  }
}

function enterApp() {
  const name = document.getElementById('name-input').value.trim();
  if (!name) return alert('Please enter a nickname');
  user = name;
  sessionStorage.setItem('nickname', name);
  showList();
}

async function showList() {
  if (ws) { ws.close(); ws = null; }
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('editor-screen').classList.add('hidden');
  document.getElementById('list-screen').classList.remove('hidden');
  document.getElementById('me-label').textContent = user;
  updateGameUI();

  const res = await fetch('/api/boards');
  const boards = await res.json();
  const box = document.getElementById('boards-list');
  box.innerHTML = '';

  for (const b of boards) {
    const card = document.createElement('div');
    card.className = 'board-card';
    card.innerHTML =
      (b.thumb ? `<img src="${b.thumb}">` : `<div style="height:124px;border:2px solid #1e293b;border-radius:6px;text-align:center;line-height:124px;color:#64748b;margin-bottom:6px">Empty Canvas</div>`) +
      `<div><b>${b.name}</b></div>` +
      `<div style="font-size:12px;color:#475569">By ${b.owner} · ${b.pages} page(s)</div>`;
    card.onclick = () => openBoard(b.id);
    box.appendChild(card);
  }
}

async function createBoard() {
  const name = prompt('Board name:', 'My Board');
  if (!name) return;
  const res = await fetch('/api/boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, owner: user }),
  });
  const data = await res.json();
  gainXp(10);
  openBoard(data.id);
}

function goBack() {
  showList();
}

function openBoard(id) {
  boardId = id;
  document.getElementById('list-screen').classList.add('hidden');
  document.getElementById('editor-screen').classList.remove('hidden');
  updateGameUI();

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host + '/ws');
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', boardId, user }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'load') {
      document.getElementById('board-name').textContent = msg.board.name;
      pages = msg.board.pages;
      shapes = msg.board.shapes;
      history = msg.board.history;
      stack = msg.stack;
      pageId = pages[0].id;
      updateUI();
    } else if (msg.type === 'shape') {
      const i = shapes.findIndex((s) => s.id === msg.shape.id);
      if (i >= 0) shapes[i] = msg.shape;
      else shapes.push(msg.shape);
      if (msg.entry) history.push(msg.entry);
      updateHistory();
      updateUndoButtons();
      scheduleRedraw();
    } else if (msg.type === 'update') {
      shapes = msg.shapes;
      pages = msg.pages;
      history = msg.history;
      if (!pages.find((p) => p.id === pageId)) pageId = pages[0].id;
      updateUI();
    } else if (msg.type === 'stack') {
      stack = msg.stack;
      updateUndoButtons();
      scheduleThumb();
    } else if (msg.type === 'note') {
      showToast(msg.text);
    }
  };
}

function updateUI() {
  const sel = document.getElementById('page-select');
  sel.innerHTML = '';
  for (const p of pages) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    if (p.id === pageId) opt.selected = true;
    sel.appendChild(opt);
  }
  updateHistory();
  updateUndoButtons();
  scheduleRedraw();
}

function updateHistory() {
  const ul = document.getElementById('history-list');
  ul.innerHTML = '';
  for (const h of history.slice(-100).reverse()) {
    const li = document.createElement('li');
    li.textContent = h.user + ': ' + h.text;
    ul.appendChild(li);
  }
}

function updateUndoButtons() {
  const undoBtn = document.getElementById('undo-btn');
  const redoBtn = document.getElementById('redo-btn');

  let nextUndo = null;
  for (let i = stack.undo.length - 1; i >= 0; i--) {
    const item = stack.undo[i];
    const s = shapes.find((x) => x.id === item.shapeId);
    if (s && (s.version === item.version || s.lastBy === user)) {
      nextUndo = item;
      break;
    }
  }
  undoBtn.disabled = !nextUndo;
  undoBtn.textContent = nextUndo ? 'Undo: ' + nextUndo.title : 'Undo';

  const nextRedo = stack.redo[stack.redo.length - 1];
  redoBtn.disabled = !nextRedo;
  redoBtn.textContent = nextRedo ? 'Redo: ' + nextRedo.title : 'Redo';
}

function setTool(name, btn) {
  tool = name;
  document.querySelectorAll('.tool').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
}

function changePage() {
  pageId = document.getElementById('page-select').value;
  scheduleRedraw();
}
function addPage() {
  ws.send(JSON.stringify({ type: 'addPage' }));
  gainXp(5);
  unlock('page');
}
function deletePage() {
  if (pages.length <= 1) return showToast('Need at least 1 page');
  ws.send(JSON.stringify({ type: 'deletePage', pageId }));
}
function undo() {
  ws.send(JSON.stringify({ type: 'undo' }));
  unlock('undo');
}
function redo() {
  ws.send(JSON.stringify({ type: 'redo' }));
  unlock('undo');
}
function toggleHistory() {
  document.getElementById('badges-box').classList.add('hidden');
  document.getElementById('history-box').classList.toggle('hidden');
}
function toggleBadges() {
  document.getElementById('history-box').classList.add('hidden');
  document.getElementById('badges-box').classList.toggle('hidden');
  renderBadges();
}

function setZoom(diff) {
  zoom = Math.max(0.4, Math.min(2, zoom + diff));
  canvas.style.transform = `scale(${zoom})`;
  document.getElementById('zoom-text').textContent = Math.round(zoom * 100) + '%';
}

function exportJpeg() {
  const link = document.createElement('a');
  link.download = 'drawing.jpg';
  link.href = canvas.toDataURL('image/jpeg', 0.9);
  link.click();
  unlock('export');
  gainXp(5);
}

function scheduleRedraw() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    redraw();
  });
}

function scheduleThumb() {
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(() => {
    const small = document.createElement('canvas');
    small.width = 280;
    small.height = 160;
    const sctx = small.getContext('2d');
    sctx.fillStyle = 'white';
    sctx.fillRect(0, 0, small.width, small.height);
    sctx.drawImage(canvas, 0, 0, small.width, small.height);
    fetch('/api/thumb/' + boardId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ thumb: small.toDataURL('image/jpeg', 0.6) }),
    });
  }, 1500);
}

function getPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom };
}

function drawShape(s) {
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.size;
  ctx.lineCap = 'round';

  if (s.type === 'pen' && s.points.length > 0) {
    ctx.beginPath();
    ctx.moveTo(s.points[0].x, s.points[0].y);
    for (const p of s.points) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  } else if (s.type === 'rect') {
    ctx.strokeRect(s.x, s.y, s.w, s.h);
  } else if (s.type === 'circle') {
    ctx.beginPath();
    ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, Math.abs(s.w / 2), Math.abs(s.h / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.type === 'line') {
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(s.x + s.w, s.y + s.h);
    ctx.stroke();
  } else if (s.type === 'text') {
    ctx.font = (s.size * 6 + 10) + 'px Arial';
    ctx.fillText(s.text, s.x, s.y);
  }
}

function redraw() {
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const s of shapes) {
    if (s.pageId === pageId && !s.deleted) drawShape(s);
  }
  if (drawing) drawShape(drawing);
}

function findShapeAt(pos) {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.pageId !== pageId || s.deleted) continue;
    if (s.type === 'pen') {
      if (s.points.some((p) => Math.hypot(p.x - pos.x, p.y - pos.y) < 12)) return s;
    } else if (s.type === 'text') {
      if (pos.x >= s.x - 10 && pos.x <= s.x + s.text.length * 14 && pos.y >= s.y - 30 && pos.y <= s.y + 10) return s;
    } else {
      const minX = Math.min(s.x, s.x + s.w) - 10;
      const maxX = Math.max(s.x, s.x + s.w) + 10;
      const minY = Math.min(s.y, s.y + s.h) - 10;
      const maxY = Math.max(s.y, s.y + s.h) + 10;
      if (pos.x >= minX && pos.x <= maxX && pos.y >= minY && pos.y <= maxY) return s;
    }
  }
  return null;
}

canvas.addEventListener('mousedown', (e) => {
  const pos = getPos(e);
  const color = document.getElementById('color').value;
  const size = Number(document.getElementById('size').value) || 3;

  if (tool === 'text') {
    const text = prompt('Enter text:');
    if (!text) return;
    const shape = { id: 's' + Date.now(), pageId, type: 'text', x: pos.x, y: pos.y, text, color, size };
    ws.send(JSON.stringify({ type: 'add', shape, title: 'Add text "' + text + '"' }));
    unlock('text');
    gainXp(15, e.clientX, e.clientY, true);
    return;
  }

  if (tool === 'erase') {
    const hit = findShapeAt(pos);
    if (hit) {
      ws.send(JSON.stringify({ type: 'delete', shapeId: hit.id, title: 'Erase ' + hit.type }));
      gainXp(5, e.clientX, e.clientY);
    }
    return;
  }

  if (tool === 'move') {
    const hit = findShapeAt(pos);
    if (hit) moving = { shape: hit, offsetX: pos.x - hit.x, offsetY: pos.y - hit.y };
    return;
  }

  drawing = {
    id: 's' + Date.now() + Math.random().toString(36).slice(2, 5),
    pageId, type: tool, x: pos.x, y: pos.y, w: 0, h: 0,
    color, size, points: tool === 'pen' ? [pos] : [],
  };
});

canvas.addEventListener('mousemove', (e) => {
  const pos = getPos(e);
  if (moving) {
    const newX = pos.x - moving.offsetX;
    const newY = pos.y - moving.offsetY;
    const dx = newX - moving.shape.x;
    const dy = newY - moving.shape.y;
    moving.shape.x = newX;
    moving.shape.y = newY;
    if (moving.shape.type === 'pen') {
      moving.shape.points = moving.shape.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    }
    scheduleRedraw();
  } else if (drawing) {
    if (drawing.type === 'pen') {
      const last = drawing.points[drawing.points.length - 1];
      if (!last || Math.hypot(pos.x - last.x, pos.y - last.y) >= 3) {
        drawing.points.push(pos);
      }
    } else {
      drawing.w = pos.x - drawing.x;
      drawing.h = pos.y - drawing.y;
    }
    scheduleRedraw();
  }
});

canvas.addEventListener('mouseup', (e) => {
  if (moving) {
    const s = moving.shape;
    moving = null;
    ws.send(JSON.stringify({ type: 'move', shapeId: s.id, x: s.x, y: s.y, points: s.points, title: 'Move ' + s.type }));
    gainXp(5, e.clientX, e.clientY);
  } else if (drawing) {
    const s = drawing;
    drawing = null;
    ws.send(JSON.stringify({ type: 'add', shape: s, title: 'Draw ' + s.type }));
    gainXp(10, e.clientX, e.clientY, true);
  }
});
