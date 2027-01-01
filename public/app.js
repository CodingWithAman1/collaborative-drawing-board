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
let boardOwner = '';
let drawing = null;
let moving = null;
let erasing = false;
let hoverId = null;
let rafId = 0;
let thumbTimer = null;
let toastTimer = null;

const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');

if (user) showList();

function showToast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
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

  const res = await fetch('/api/boards');
  const boards = await res.json();
  const box = document.getElementById('boards-list');
  box.innerHTML = '';

  if (boards.length === 0) {
    box.innerHTML = '<p style="color:#475569;font-weight:bold">No boards yet. Click "+ New Board" to create one.</p>';
    return;
  }

  for (const b of boards) {
    const card = document.createElement('div');
    card.className = 'board-card';
    card.innerHTML =
      (b.thumb ? `<img src="${b.thumb}">` : `<div style="height:124px;border:2px solid #1e293b;border-radius:6px;text-align:center;line-height:124px;color:#64748b;margin-bottom:6px">Empty Canvas</div>`) +
      `<div><b>${b.name}</b></div>` +
      `<div style="font-size:12px;color:#475569;margin-bottom:6px">By ${b.owner} · ${b.pages} page(s)</div>`;
    if (b.owner === user) {
      const delBtn = document.createElement('button');
      delBtn.className = 'danger';
      delBtn.textContent = 'Delete';
      delBtn.style.width = '100%';
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        await deleteBoard(b.id, b.name);
      };
      card.appendChild(delBtn);
    }
    card.onclick = () => openBoard(b.id);
    box.appendChild(card);
  }
}

async function deleteBoard(id, name) {
  if (!confirm(`Delete board "${name}"?`)) return;
  const res = await fetch('/api/boards/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'x-user': encodeURIComponent(user) },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    return showToast(err.error || 'Could not delete board');
  }
  showToast('Board deleted');
  if (boardId === id) showList();
  else showList();
}

function deleteCurrentBoard() {
  const name = document.getElementById('board-name').textContent || 'this board';
  deleteBoard(boardId, name);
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
  openBoard(data.id);
}

function goBack() {
  showList();
}

function openBoard(id) {
  boardId = id;
  document.getElementById('list-screen').classList.add('hidden');
  document.getElementById('editor-screen').classList.remove('hidden');

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(proto + '//' + location.host + '/ws');
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', boardId, user }));
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'load') {
      document.getElementById('board-name').textContent = msg.board.name;
      boardOwner = msg.board.owner;
      document.getElementById('delete-board-btn').classList.toggle('hidden', boardOwner !== user);
      pages = msg.board.pages;
      shapes = msg.board.shapes;
      history = msg.board.history;
      stack = msg.stack;
      pageId = pages[0].id;
      updateUI();
    } else if (msg.type === 'deleted') {
      showToast(msg.text || 'Board deleted');
      showList();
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
  hoverId = null;
  erasing = false;
  document.querySelectorAll('.tool').forEach((b) => b.classList.remove('active'));
  btn.classList.add('active');
  scheduleRedraw();
}

function changePage() {
  pageId = document.getElementById('page-select').value;
  scheduleRedraw();
}
function addPage() { ws.send(JSON.stringify({ type: 'addPage' })); }
function deletePage() {
  if (pages.length <= 1) return showToast('Need at least 1 page');
  ws.send(JSON.stringify({ type: 'deletePage', pageId }));
}
function undo() { ws.send(JSON.stringify({ type: 'undo' })); }
function redo() { ws.send(JSON.stringify({ type: 'redo' })); }
function toggleHistory() { document.getElementById('history-box').classList.toggle('hidden'); }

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

function drawShape(s, isHover = false) {
  ctx.save();
  ctx.strokeStyle = isHover ? '#ef4444' : s.color;
  ctx.fillStyle = isHover ? '#ef4444' : s.color;
  ctx.globalAlpha = isHover ? 0.55 : 1;
  ctx.lineWidth = s.size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (s.type === 'pen' && s.points.length > 0) {
    ctx.beginPath();
    if (s.points.length === 1) {
      ctx.arc(s.points[0].x, s.points[0].y, Math.max(1, s.size / 2), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (const p of s.points) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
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
  ctx.restore();
}

function redraw() {
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const s of shapes) {
    if (s.pageId === pageId && !s.deleted) drawShape(s, tool === 'erase' && s.id === hoverId);
  }
  if (drawing) drawShape(drawing);
}

function distToSeg(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function findShapeAt(pos) {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.pageId !== pageId || s.deleted) continue;
    const tol = Math.max(12, (s.size || 3) / 2 + 8);
    if (s.type === 'pen') {
      const pts = s.points || [];
      if (pts.length === 1 && Math.hypot(pos.x - pts[0].x, pos.y - pts[0].y) <= tol) return s;
      for (let j = 1; j < pts.length; j++) {
        if (distToSeg(pos, pts[j - 1], pts[j]) <= tol) return s;
      }
    } else if (s.type === 'line') {
      if (distToSeg(pos, { x: s.x, y: s.y }, { x: s.x + s.w, y: s.y + s.h }) <= tol) return s;
    } else if (s.type === 'circle') {
      const rx = Math.max(1, Math.abs(s.w / 2));
      const ry = Math.max(1, Math.abs(s.h / 2));
      const cx = s.x + s.w / 2;
      const cy = s.y + s.h / 2;
      const d = Math.hypot((pos.x - cx) / rx, (pos.y - cy) / ry);
      if (d <= 1.25) return s;
    } else if (s.type === 'text') {
      const fs = s.size * 6 + 10;
      ctx.font = fs + 'px Arial';
      const w = ctx.measureText(s.text || '').width;
      if (pos.x >= s.x - 8 && pos.x <= s.x + w + 8 && pos.y >= s.y - fs && pos.y <= s.y + 10) return s;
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

function eraseAt(pos) {
  const hit = findShapeAt(pos);
  if (hit) {
    hit.deleted = true;
    ws.send(JSON.stringify({ type: 'delete', shapeId: hit.id, title: 'Erase ' + hit.type }));
    hoverId = null;
    scheduleRedraw();
  }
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
    return;
  }

  if (tool === 'erase') {
    erasing = true;
    eraseAt(pos);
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
  if (erasing) {
    eraseAt(pos);
  } else if (tool === 'erase') {
    const hit = findShapeAt(pos);
    const nextHover = hit ? hit.id : null;
    if (nextHover !== hoverId) {
      hoverId = nextHover;
      scheduleRedraw();
    }
  } else if (moving) {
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

window.addEventListener('mouseup', () => {
  erasing = false;
  if (moving) {
    const s = moving.shape;
    moving = null;
    ws.send(JSON.stringify({ type: 'move', shapeId: s.id, x: s.x, y: s.y, points: s.points, title: 'Move ' + s.type }));
  } else if (drawing) {
    const s = drawing;
    drawing = null;
    ws.send(JSON.stringify({ type: 'add', shape: s, title: 'Draw ' + s.type }));
  }
});
