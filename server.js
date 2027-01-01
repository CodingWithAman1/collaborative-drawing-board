import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = './data/boards.json';
const PUBLIC_DIR = path.resolve('public');

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(DATA_FILE, JSON.stringify(boards), () => {});
  }, 400);
}

fs.mkdirSync('./data', { recursive: true });
let boards = fs.existsSync(DATA_FILE)
  ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
  : [];

function findBoard(id) {
  return boards.find((b) => b.id === id);
}

function getUserStack(board, user) {
  if (!board.undoStacks[user]) {
    board.undoStacks[user] = { undo: [], redo: [] };
  }
  return board.undoStacks[user];
}

const clients = new Set();

function sendWs(socket, data) {
  const payload = Buffer.from(JSON.stringify(data));
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x81;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x81;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!socket.destroyed) socket.write(Buffer.concat([head, payload]));
}

function broadcast(boardId, data) {
  for (const c of clients) {
    if (c.boardId === boardId) sendWs(c.socket, data);
  }
}

function handleMessage(client, msg) {
  if (msg.type === 'join') {
    client.boardId = msg.boardId;
    client.user = msg.user;
    const b = findBoard(msg.boardId);
    if (!b) return sendWs(client.socket, { type: 'error', text: 'Board not found' });
    sendWs(client.socket, {
      type: 'load',
      board: { id: b.id, name: b.name, owner: b.owner, pages: b.pages, shapes: b.shapes, history: b.history },
      stack: getUserStack(b, msg.user),
    });
    return;
  }

  const b = findBoard(client.boardId);
  if (!b) return;
  const user = client.user;
  const stack = getUserStack(b, user);

  if (msg.type === 'add') {
    const shape = { ...msg.shape, version: 1, lastBy: user, deleted: false };
    b.shapes.push(shape);
    stack.undo.push({ title: msg.title, action: 'add', shapeId: shape.id, version: 1, pageId: shape.pageId });
    stack.redo = [];
    const entry = { user, text: msg.title, time: Date.now() };
    b.history.push(entry);
    save();
    broadcast(b.id, { type: 'shape', shape, entry });
    sendWs(client.socket, { type: 'stack', stack });
  }

  if (msg.type === 'move') {
    const s = b.shapes.find((x) => x.id === msg.shapeId);
    if (!s || s.deleted) return;
    const before = { x: s.x, y: s.y, points: s.points };
    s.x = msg.x;
    s.y = msg.y;
    if (msg.points) s.points = msg.points;
    s.version++;
    s.lastBy = user;
    stack.undo.push({ title: msg.title, action: 'move', shapeId: s.id, before, after: { x: s.x, y: s.y, points: s.points }, version: s.version, pageId: s.pageId });
    stack.redo = [];
    const entry = { user, text: msg.title, time: Date.now() };
    b.history.push(entry);
    save();
    broadcast(b.id, { type: 'shape', shape: s, entry });
    sendWs(client.socket, { type: 'stack', stack });
  }

  if (msg.type === 'delete') {
    const s = b.shapes.find((x) => x.id === msg.shapeId);
    if (!s || s.deleted) return;
    s.deleted = true;
    s.version++;
    s.lastBy = user;
    stack.undo.push({ title: msg.title, action: 'delete', shapeId: s.id, version: s.version, pageId: s.pageId });
    stack.redo = [];
    const entry = { user, text: msg.title, time: Date.now() };
    b.history.push(entry);
    save();
    broadcast(b.id, { type: 'shape', shape: s, entry });
    sendWs(client.socket, { type: 'stack', stack });
  }

  if (msg.type === 'undo') {
    let foundIndex = -1;
    let skipped = [];

    for (let i = stack.undo.length - 1; i >= 0; i--) {
      const item = stack.undo[i];
      const s = b.shapes.find((x) => x.id === item.shapeId);
      if (!s) continue;
      if (s.version !== item.version && s.lastBy !== user) {
        skipped.push(item.title);
        continue;
      }
      foundIndex = i;
      break;
    }

    if (foundIndex === -1) {
      return sendWs(client.socket, { type: 'note', text: skipped.length ? 'Cannot undo: shape was changed by someone else' : 'Nothing to undo' });
    }

    const [item] = stack.undo.splice(foundIndex, 1);
    const s = b.shapes.find((x) => x.id === item.shapeId);
    if (item.action === 'add') s.deleted = true;
    if (item.action === 'delete') s.deleted = false;
    if (item.action === 'move') {
      s.x = item.before.x;
      s.y = item.before.y;
      if (item.before.points) s.points = item.before.points;
    }
    s.version++;
    s.lastBy = user;
    item.versionAfterUndo = s.version;
    stack.redo.push(item);

    const entry = { user, text: 'Undo: ' + item.title, time: Date.now() };
    b.history.push(entry);
    save();
    broadcast(b.id, { type: 'shape', shape: s, entry });
    sendWs(client.socket, { type: 'stack', stack });
    if (skipped.length) sendWs(client.socket, { type: 'note', text: 'Skipped (changed by other user): ' + skipped.join(', ') });
  }

  if (msg.type === 'redo') {
    if (stack.redo.length === 0) return;
    const item = stack.redo.pop();
    const s = b.shapes.find((x) => x.id === item.shapeId);
    if (!s) return;
    if (s.version !== item.versionAfterUndo && s.lastBy !== user) {
      return sendWs(client.socket, { type: 'note', text: 'Cannot redo: shape was changed by someone else' });
    }
    if (item.action === 'add') s.deleted = false;
    if (item.action === 'delete') s.deleted = true;
    if (item.action === 'move') {
      s.x = item.after.x;
      s.y = item.after.y;
      if (item.after.points) s.points = item.after.points;
    }
    s.version++;
    s.lastBy = user;
    item.version = s.version;
    stack.undo.push(item);

    const entry = { user, text: 'Redo: ' + item.title, time: Date.now() };
    b.history.push(entry);
    save();
    broadcast(b.id, { type: 'shape', shape: s, entry });
    sendWs(client.socket, { type: 'stack', stack });
  }

  if (msg.type === 'addPage') {
    const page = { id: 'p' + Date.now(), name: 'Page ' + (b.pages.length + 1) };
    b.pages.push(page);
    b.history.push({ user, text: 'Added ' + page.name, time: Date.now() });
    save();
    broadcast(b.id, { type: 'update', shapes: b.shapes, pages: b.pages, history: b.history });
  }

  if (msg.type === 'deletePage' && b.pages.length > 1) {
    const p = b.pages.find((x) => x.id === msg.pageId);
    b.pages = b.pages.filter((x) => x.id !== msg.pageId);
    b.shapes = b.shapes.filter((s) => s.pageId !== msg.pageId);
    b.history.push({ user, text: 'Deleted ' + (p ? p.name : 'page'), time: Date.now() });
    save();
    broadcast(b.id, { type: 'update', shapes: b.shapes, pages: b.pages, history: b.history });
  }
}

function readJson(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost').pathname;

  if (url === '/api/boards' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(boards.map((b) => ({
      id: b.id, name: b.name, owner: b.owner, pages: b.pages.length, thumb: b.thumb || '',
    }))));
  }

  if (url === '/api/boards' && req.method === 'POST') {
    const body = await readJson(req);
    const id = 'b' + Date.now();
    const board = {
      id, name: body.name || 'New Board', owner: body.owner || 'Guest',
      pages: [{ id: 'p1', name: 'Page 1' }], shapes: [], history: [{ user: body.owner || 'Guest', text: 'Created board', time: Date.now() }],
      undoStacks: {}, thumb: '',
    };
    boards.unshift(board);
    save();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ id }));
  }

  if (url.startsWith('/api/thumb/') && req.method === 'POST') {
    const b = findBoard(url.split('/').pop());
    const body = await readJson(req);
    if (b && body.thumb) { b.thumb = body.thumb; save(); }
    res.writeHead(200);
    return res.end('ok');
  }

  if (url.startsWith('/api/boards/') && req.method === 'DELETE') {
    const id = decodeURIComponent(url.split('/').pop());
    const user = decodeURIComponent(String(req.headers['x-user'] || ''));
    const b = findBoard(id);
    if (!b) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Board not found' }));
    }
    if (b.owner !== user) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Only the host can delete this board' }));
    }
    boards = boards.filter((x) => x.id !== id);
    save();
    broadcast(id, { type: 'deleted', text: 'This board was deleted by the host.' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }

  let filePath = path.join(PUBLIC_DIR, url === '/' ? 'index.html' : url);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
  res.writeHead(200, { 'Content-Type': types[path.extname(filePath)] || 'text/plain' });
  fs.createReadStream(filePath).pipe(res);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) return socket.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');

  const client = { socket, boardId: null, user: null };
  clients.add(client);
  let buf = Buffer.alloc(0);

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, offset = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); offset = 10; }
      const maskLen = masked ? 4 : 0;
      if (buf.length < offset + maskLen + len) return;
      let data = buf.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        data = Buffer.from(data.map((byte, i) => byte ^ mask[i % 4]));
      }
      buf = buf.subarray(offset + maskLen + len);
      if (opcode === 8) return socket.end();
      if (opcode === 1) {
        try { handleMessage(client, JSON.parse(data.toString('utf8'))); } catch {}
      }
    }
  });

  const cleanup = () => clients.delete(client);
  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

server.listen(PORT, () => {
  console.log('Drawing Board running at http://localhost:' + PORT);
});
