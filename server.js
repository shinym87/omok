'use strict';
/*
 * XI PC ROOM (사내 게임방) 서버 - 공통 부분
 * - 외부 라이브러리 없이 Node.js 기본 기능만 사용한다.
 * - 화면 갱신은 SSE(/events), 사용자 동작은 POST(/api/<action>)로 받는다.
 * - 접속자, 방 목록, 입장·퇴장, 채팅, 방장 시작은 여기서 처리하고
 *   게임 진행은 games/<게임>.js 모듈이 맡는다.
 * - 모든 상태는 메모리에만 있고, 서버를 다시 켜면 사라진다.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const config = require('./config.js');
const party = require('./games/party.js');
const notices = require('./notices.js');

const GAMES = {
  omok: require('./games/omok.js'),
  liar: require('./games/liar.js'),
  catchmind: require('./games/catchmind.js'),
};
const GAME_ORDER = ['omok', 'liar', 'catchmind'];

const PORT = config.PORT;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DROP_AFTER_MS = 15000; // 연결이 끊긴 뒤 이 시간이 지나면 퇴장 처리

const VERSION = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch (e) {
    return 'dev';
  }
})();

const JS = 'application/javascript; charset=utf-8';
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/rules.js': ['rules.js', JS],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};
// 게임별 화면 파일: /games/<이름>.js → public/games/<이름>.js
const GAME_SCRIPT = /^\/games\/([a-z]+)\.js$/;

/** @type {Map<string, any>} cid -> 접속자 */
const clients = new Map();
/** @type {Map<string, any>} roomId -> 방 */
const rooms = new Map();
let roomSeq = 1;

// ---------- 공통 도우미 ----------

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

function cleanIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  return ip === '::1' ? '127.0.0.1' : ip;
}
function clip(s, n) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
}

// 공유 주소로 보여줄 IP. VMware·VirtualBox·Hyper-V·WSL·Docker 같은 가상 어댑터는 다른 PC에서 접속할 수 없으므로 뺀다.
const VIRTUAL_ADAPTER = /vmware|vmnet|virtualbox|vbox|vethernet|hyper-v|wsl|docker|loopback|tailscale|zerotier|npcap|bluetooth/i;
function lanAddresses() {
  const all = [], real = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      all.push(a.address);
      if (!VIRTUAL_ADAPTER.test(name)) real.push(a.address);
    }
  }
  return real.length ? real : all;
}

const nameOf = (cid) => (clients.get(cid) || {}).name || '(나감)';
const ipOf = (cid) => (clients.get(cid) || {}).ip || '';
const isOnline = (cid) => { const c = clients.get(cid); return !!(c && c.res); };

/**
 * 방 채팅·안내 메시지
 * opts.to: 이 사람들(cid 목록)에게만 보임, opts.kind: 화면 꾸밈용 구분 ('correct', 'warn' 등)
 */
function sys(room, text, opts) {
  pushChat(room, Object.assign({ sys: true, text, t: Date.now() }, opts || {}));
}
function pushChat(room, msg) {
  room.chat.push(msg);
  if (room.chat.length > 80) room.chat.splice(0, room.chat.length - 80);
}

// 방 안 사람들에게만 보내는 실시간 이벤트 (캐치마인드 그림 등)
function broadcast(room, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const cid of [...room.players, ...room.spectators]) {
    const c = clients.get(cid);
    if (c && c.res) { try { c.res.write(payload); } catch (e) { /* 무시 */ } }
  }
}

// 봇 등 사람이 아닌 참가자의 채팅
function say(room, name, text) {
  pushChat(room, { name, text, t: Date.now(), bot: true });
}

const ctx = { fail, sys, say, nameOf, ipOf, isOnline, rooms, clients, schedulePush, broadcast, clip };
party.init(ctx);
for (const g of Object.values(GAMES)) g.init(ctx);

const gameOf = (room) => GAMES[room.game];

// ---------- 방 ----------

function leaveRoom(c) {
  const room = rooms.get(c.roomId);
  c.roomId = null;
  if (!room) return;
  if (room.spectators.delete(c.cid)) {
    sys(room, `${c.name}님이 관전을 그만두었습니다.`);
    return;
  }
  room.players = room.players.filter((p) => p !== c.cid);
  gameOf(room).onLeave(room, c);
  sys(room, `${c.name}님이 나갔습니다.`);
  if (room.players.length === 0) {
    gameOf(room).dispose(room);
    for (const s of room.spectators) {
      const sc = clients.get(s);
      if (sc) sc.roomId = null;
    }
    rooms.delete(room.id);
    return;
  }
  if (room.host === c.cid) {
    room.host = room.players[0];
    sys(room, `${nameOf(room.host)}님이 새 방장이 되었습니다.`);
  }
}

function myRoom(c) {
  const room = rooms.get(c.roomId);
  if (!room) fail('방에 들어가 있지 않습니다.');
  return room;
}

// ---------- 사용자 동작 (공통) ----------

const actions = {
  setName(c, d) {
    const n = clip(d.name, 12);
    if (!n) fail('닉네임을 입력하세요.');
    c.name = n;
  },

  createRoom(c, d) {
    const game = GAMES[d.game] ? d.game : 'omok';
    const mod = GAMES[game];
    if (c.roomId) leaveRoom(c);
    const room = {
      id: String(roomSeq++),
      game,
      title: clip(d.title, 30) || mod.defaultTitle(c, d),
      host: c.cid,
      players: [c.cid],
      spectators: new Set(),
      status: 'waiting',
      chat: [],
    };
    rooms.set(room.id, room);
    c.roomId = room.id;
    mod.createRoom(room, c, d);
  },

  joinRoom(c, d) {
    const room = rooms.get(String(d.roomId));
    if (!room) fail('이미 없어진 방입니다.');
    const mod = gameOf(room);
    const asSpectator = d.as === 'spectator';
    if (c.roomId === room.id) {
      // 관전 중에 빈자리로 참가
      if (!asSpectator && room.spectators.has(c.cid)) {
        const blocked = mod.joinBlocked(room);
        if (blocked) fail(blocked);
        room.spectators.delete(c.cid);
        room.players.push(c.cid);
        sys(room, `${c.name}님이 참가했습니다.`);
        mod.onJoin(room, c);
      }
      return;
    }
    if (!asSpectator) {
      const blocked = mod.joinBlocked(room);
      if (blocked) fail(blocked);
    }
    if (c.roomId) leaveRoom(c);
    c.roomId = room.id;
    if (asSpectator) {
      room.spectators.add(c.cid);
      sys(room, `${c.name}님이 관전을 시작했습니다.`);
    } else {
      room.players.push(c.cid);
      sys(room, `${c.name}님이 들어왔습니다.`);
      mod.onJoin(room, c);
    }
  },

  leaveRoom(c) { leaveRoom(c); },

  // 여럿이 하는 게임: 방장이 시작 / 한 판 더
  start(c) {
    const room = myRoom(c);
    const mod = gameOf(room);
    if (!mod.partyGame) fail('이 게임은 사람이 모이면 자동으로 시작합니다.');
    if (room.host !== c.cid) fail('방장만 시작할 수 있습니다.');
    if (room.status === 'playing') fail('이미 게임 중입니다.');
    const min = mod.minPlayersFor ? mod.minPlayersFor(room) : mod.minPlayers;
    if (room.players.length < min) fail(`${min}명 이상 모여야 시작할 수 있습니다.`);
    mod.start(room);
  },

  chat(c, d) {
    const room = myRoom(c);
    const text = clip(d.text, 200);
    if (!text) return;
    const mod = gameOf(room);
    // 게임이 채팅을 가로챌 수 있다 (캐치마인드 정답 입력 등)
    const r = mod.onChat ? mod.onChat(room, c, text) : null;
    if (r && r.consumed) return;
    pushChat(room, Object.assign({ name: c.name, text, t: Date.now() }, r && r.to ? { to: r.to } : {}));
  },
};

// ---------- 화면에 보낼 상태 ----------

function roomSummary(r) {
  const mod = gameOf(r);
  return Object.assign({
    id: r.id,
    game: r.game,
    gameName: mod.name,
    title: r.title,
    host: nameOf(r.host),
    players: r.players.map(nameOf),
    spectators: r.spectators.size,
    status: r.status,
  }, mod.summary(r));
}

function catalog() {
  return GAME_ORDER.map((id) => {
    const m = GAMES[id];
    return { id, name: m.name, desc: m.desc, minPlayers: m.minPlayers, maxPlayers: m.maxPlayers, party: !!m.partyGame, settings: m.settings };
  });
}

function snapshot(c) {
  const snap = {
    version: VERSION,
    me: { name: c.name, ip: c.ip },
    shareUrls: lanAddresses().map((a) => `http://${a}:${PORT}`),
    games: catalog(),
    aiLevels: GAMES.omok.catalog().aiLevels,
    rooms: [...rooms.values()].map(roomSummary),
    users: [...clients.values()].map((u) => ({
      name: u.name,
      ip: u.ip,
      online: !!u.res,
      me: u === c,
      room: u.roomId && rooms.get(u.roomId) ? rooms.get(u.roomId).title : null,
    })),
    room: null,
  };
  const r = rooms.get(c.roomId);
  if (r) {
    const isPlayer = r.players.includes(c.cid);
    snap.room = Object.assign(roomSummary(r), {
      isHost: r.host === c.cid,
      role: isPlayer ? 'player' : 'spectator',
      spectatorNames: [...r.spectators].map(nameOf),
      members: r.players.map((p) => ({ name: nameOf(p), ip: ipOf(p), host: p === r.host, me: p === c.cid, online: isOnline(p) })),
      chat: r.chat.filter((m) => !m.to || m.to.includes(c.cid)).map(({ to, ...m }) => m),
      remainingMs: party.remainingMs(r),
    }, gameOf(r).view(r, c.cid));
  }
  return snap;
}

let pushQueued = false;
function schedulePush() {
  if (pushQueued) return;
  pushQueued = true;
  setImmediate(() => {
    pushQueued = false;
    for (const c of clients.values()) {
      if (!c.res) continue;
      try { c.res.write(`data: ${JSON.stringify(snapshot(c))}\n\n`); } catch (e) { /* 끊긴 연결은 close 이벤트에서 처리 */ }
    }
  });
}

// 특정 IP용 공지 팝업 (notices.js). 한 연결에는 한 번만 보낸다
function checkNotice(c) {
  if (!notices.count || !c.res || c.noticeRes === c.res) return;
  const n = notices.dueFor(c.ip);
  if (!n) return;
  c.noticeRes = c.res;
  try { c.res.write(`event: notice\ndata: ${JSON.stringify(n)}\n\n`); } catch (e) { /* 무시 */ }
}
if (notices.count) {
  // 화면을 켜 둔 채로 시간이 된 경우를 위해 주기적으로도 확인
  setInterval(() => { for (const c of clients.values()) checkNotice(c); }, 30000).unref();
}

function dropClient(c) {
  if (c.res) return;
  leaveRoom(c);
  clients.delete(c.cid);
  schedulePush();
}

// ---------- HTTP ----------

function handleEvents(req, res, url) {
  const cid = String(url.searchParams.get('cid') || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(cid)) { res.writeHead(400); return res.end(); }
  const ip = cleanIp(req.socket.remoteAddress);
  let c = clients.get(cid);
  if (!c) {
    c = { cid, name: clip(url.searchParams.get('name'), 12) || `손님${Math.floor(Math.random() * 900 + 100)}`, ip, res: null, roomId: null, dropTimer: null };
    clients.set(cid, c);
  } else {
    clearTimeout(c.dropTimer);
    c.dropTimer = null;
    if (c.res) { try { c.res.end(); } catch (e) { /* 무시 */ } }
    c.ip = ip;
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  c.res = res;
  req.on('close', () => {
    if (c.res !== res) return;
    c.res = null;
    c.dropTimer = setTimeout(() => dropClient(c), DROP_AFTER_MS);
    schedulePush();
  });
  schedulePush();
  setTimeout(() => checkNotice(c), 500);
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function handleApi(req, res, action) {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > 40000) req.destroy();
  });
  req.on('end', () => {
    let d;
    try { d = JSON.parse(body || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: '잘못된 요청입니다.' }); }
    const c = clients.get(String(d.cid || ''));
    if (!c) return sendJson(res, 409, { ok: false, error: '서버와 다시 연결하는 중입니다. 잠시 후 다시 해주세요.' });
    const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
    try {
      let result;
      if (has(actions, action)) {
        result = actions[action](c, d);
      } else {
        // 게임별 동작 (오목 착수, 라이어 투표 등)
        const room = rooms.get(c.roomId);
        const acts = room ? gameOf(room).actions : null;
        if (!acts || !has(acts, action)) return sendJson(res, 404, { ok: false, error: '알 수 없는 동작입니다.' });
        result = acts[action](room, c, d);
      }
      if (!(result && result.noPush)) schedulePush();
      sendJson(res, 200, { ok: true, data: result && result.data });
    } catch (e) {
      if (e instanceof UserError) return sendJson(res, 200, { ok: false, error: e.message });
      console.error(e);
      sendJson(res, 500, { ok: false, error: '서버 오류가 났습니다.' });
    }
  });
}

function serveFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && STATIC_FILES[p]) {
    const [file, type] = STATIC_FILES[p];
    return serveFile(res, path.join(PUBLIC_DIR, file), type);
  }
  const gm = req.method === 'GET' && p.match(GAME_SCRIPT);
  if (gm) return serveFile(res, path.join(PUBLIC_DIR, 'games', `${gm[1]}.js`), JS);
  if (req.method === 'GET' && p === '/events') return handleEvents(req, res, url);
  if (req.method === 'POST' && p.startsWith('/api/')) return handleApi(req, res, p.slice(5));

  // 자동 업데이트(run.js)가 게임 중인지 확인할 때 쓴다. 서버 PC 자신만 접근 가능.
  if (req.method === 'GET' && p === '/internal/status') {
    if (cleanIp(req.socket.remoteAddress) !== '127.0.0.1') { res.writeHead(403); return res.end(); }
    const playing = [...rooms.values()].filter((r) => gameOf(r).isPlaying(r)).length;
    return sendJson(res, 200, { version: VERSION, playing, clients: clients.size });
  }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('없는 페이지입니다.');
});

// 연결 유지용 신호 (중간 장비가 조용한 연결을 끊지 않도록)
setInterval(() => {
  for (const c of clients.values()) {
    if (c.res) { try { c.res.write(': ping\n\n'); } catch (e) { /* 무시 */ } }
  }
}, 20000).unref();

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`[XI PC ROOM] ${PORT}번 포트를 이미 다른 프로그램이 쓰고 있습니다.`);
    console.error('[XI PC ROOM] 폴더의 .env.example을 복사해 .env로 이름을 바꾸고, PORT 값을 다른 번호로 바꾼 뒤 다시 실행하세요.');
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[XI PC ROOM] 서버 시작 (버전 ${VERSION}, 포트 ${PORT})`);
  console.log('[XI PC ROOM] 다른 사람에게 아래 주소를 공유하세요:');
  for (const a of lanAddresses()) console.log(`        http://${a}:${PORT}`);
  console.log(`[XI PC ROOM] 이 PC에서는 http://localhost:${PORT} 로도 접속할 수 있습니다.`);
});
