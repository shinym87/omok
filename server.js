'use strict';
/*
 * 사내 오목 서버
 * - 외부 라이브러리 없이 Node.js 기본 기능만 사용한다.
 * - 화면 갱신은 SSE(/events), 사용자 동작은 POST(/api/<action>)로 받는다.
 * - 모든 상태는 메모리에만 있고, 서버를 다시 켜면 사라진다.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { Worker } = require('worker_threads');
const R = require('./public/rules.js');
const AI = require('./ai.js');
const config = require('./config.js');

const PORT = config.PORT;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DROP_AFTER_MS = 15000; // 연결이 끊긴 뒤 이 시간이 지나면 퇴장 처리
const TIME_LIMITS = [0, 15, 30, 60];
const COLOR_MODES = ['random', 'hostBlack', 'hostWhite'];
const AI_CID = '__AI__';          // AI 대전에서 AI 자리를 나타내는 가상 참가자
const AI_MIN_DELAY_MS = 600;      // AI가 너무 빨리 두지 않도록 최소 대기

const VERSION = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch (e) {
    return 'dev';
  }
})();

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/rules.js': ['rules.js', 'application/javascript; charset=utf-8'],
};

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
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}
const nameOf = (cid) => (clients.get(cid) || {}).name || '(나감)';
// 방 안에서 보이는 이름 (AI 포함)
const who = (room, cid) => (cid === AI_CID ? room.aiName : nameOf(cid));
const isAiRoom = (room) => room.mode === 'ai';
// 대국에 참여하는 두 자리 (AI 대전이면 사람 + AI)
const seats = (room) => (isAiRoom(room) ? [room.host, AI_CID] : room.players);
const ipOf = (cid) => (clients.get(cid) || {}).ip || '';
function colorOf(room, cid) {
  if (room.colors.black === cid) return R.BLACK;
  if (room.colors.white === cid) return R.WHITE;
  return 0;
}
function sys(room, text) {
  room.chat.push({ sys: true, text, t: Date.now() });
  if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
}

// ---------- 방과 대국 ----------

function startGame(room, swap) {
  const pair = seats(room);
  if (pair.length < 2) return;
  const host = room.host;
  const other = pair.find((p) => p !== host);
  const samePair = pair.includes(room.colors.black) && pair.includes(room.colors.white);
  let black;
  if (swap && samePair) black = room.colors.white;
  else if (room.colorMode === 'hostBlack') black = host;
  else if (room.colorMode === 'hostWhite') black = other;
  else black = Math.random() < 0.5 ? host : other;
  room.colors = { black, white: black === host ? other : host };
  room.board = R.newBoard();
  room.turn = R.BLACK;
  room.status = 'playing';
  room.moves = [];
  room.winner = 0;
  room.winLine = null;
  room.endReason = '';
  room.rematch.clear();
  room.aiToken++;
  room.aiThinking = false;
  sys(room, `대국 시작! 흑: ${who(room, room.colors.black)} / 백: ${who(room, room.colors.white)}`);
  armTimer(room);
  requestAiMove(room);
}

function armTimer(room) {
  clearTimeout(room.timer);
  room.timer = null;
  room.deadline = 0;
  if (room.status !== 'playing' || !room.timeLimit) return;
  if (isAiRoom(room) && room.turn === colorOf(room, AI_CID)) return; // 제한 시간은 사람에게만
  room.deadline = Date.now() + room.timeLimit * 1000;
  room.timer = setTimeout(() => {
    if (room.status !== 'playing') return;
    const loser = room.turn;
    endGame(room, 3 - loser, `${loser === R.BLACK ? '흑' : '백'} 시간 초과`);
    schedulePush();
  }, room.timeLimit * 1000 + 300);
}

function endGame(room, winnerColor, reason, line) {
  clearTimeout(room.timer);
  room.timer = null;
  room.deadline = 0;
  room.status = 'ended';
  room.winner = winnerColor;
  room.endReason = reason;
  room.winLine = line || null;
  room.aiToken++;
  room.aiThinking = false;
  const winnerName = winnerColor === R.BLACK ? `흑(${who(room, room.colors.black)})` : winnerColor === R.WHITE ? `백(${who(room, room.colors.white)})` : '';
  sys(room, winnerColor ? `${winnerName} 승리 - ${reason}` : `대국 종료 - ${reason}`);
}

// 착수 처리 (사람·AI 공통). 이미 검증된 수만 들어온다.
function applyMove(room, x, y, color) {
  room.board[R.idx(x, y)] = color;
  room.moves.push([x, y, color]);
  const line = R.winLine(room.board, x, y, color, room.rules);
  if (line) return endGame(room, color, '오목 완성', line);
  if (room.moves.length >= R.SIZE * R.SIZE) return endGame(room, 0, '판이 가득 차서 무승부');
  room.turn = 3 - color;
  armTimer(room);
  requestAiMove(room);
}

function checkMove(room, x, y, color) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !R.inBounds(x, y)) return '잘못된 위치입니다.';
  if (room.board[R.idx(x, y)] !== R.EMPTY) return '이미 돌이 있는 자리입니다.';
  const fb = R.forbiddenReason(room.board, x, y, color, room.rules);
  if (fb) return `금수 자리입니다 (${R.FORBID_LABEL[fb]}).`;
  return null;
}

// ---------- AI ----------

let aiWorker = null;
let aiJobSeq = 0;
const aiJobs = new Map();

function getAiWorker() {
  if (aiWorker) return aiWorker;
  aiWorker = new Worker(path.join(__dirname, 'ai-worker.js'));
  aiWorker.on('message', (m) => {
    const cb = aiJobs.get(m.id);
    aiJobs.delete(m.id);
    if (cb) cb(m);
  });
  const reset = (err) => {
    if (err) console.error('[AI] 작업 스레드 오류:', err);
    aiWorker = null;
    for (const cb of aiJobs.values()) cb({ move: null, error: 'worker' });
    aiJobs.clear();
  };
  aiWorker.on('error', reset);
  aiWorker.on('exit', (code) => { if (code !== 0) reset(new Error(`exit ${code}`)); else reset(); });
  return aiWorker;
}

function requestAiMove(room) {
  if (!isAiRoom(room) || room.status !== 'playing') return;
  const aiColor = colorOf(room, AI_CID);
  if (room.turn !== aiColor) return;
  const token = ++room.aiToken;
  room.aiThinking = true;
  const started = Date.now();
  const id = ++aiJobSeq;
  aiJobs.set(id, (res) => {
    const wait = Math.max(0, AI_MIN_DELAY_MS - (Date.now() - started));
    setTimeout(() => {
      // 그사이 무르기·재대결·나가기로 상황이 바뀌었으면 버린다
      if (rooms.get(room.id) !== room || room.aiToken !== token || room.status !== 'playing' || room.turn !== aiColor) return;
      room.aiThinking = false;
      let mv = res && res.move;
      if (res && res.error) console.error('[AI] 계산 실패:', res.error);
      if (!mv || checkMove(room, mv.x, mv.y, aiColor)) mv = fallbackMove(room, aiColor);
      if (!mv) endGame(room, 0, 'AI가 둘 곳이 없어 무승부');
      else applyMove(room, mv.x, mv.y, aiColor);
      schedulePush();
    }, wait);
  });
  getAiWorker().postMessage({ id, board: room.board.slice(), color: aiColor, rules: room.rules, level: room.aiLevel });
}

// AI 계산이 실패했을 때 둘 자리 (가운데에서 가까운 빈칸)
function fallbackMove(room, color) {
  let best = null;
  for (let y = 0; y < R.SIZE; y++) {
    for (let x = 0; x < R.SIZE; x++) {
      if (checkMove(room, x, y, color)) continue;
      const d = Math.abs(x - 7) + Math.abs(y - 7);
      if (!best || d < best.d) best = { x, y, d };
    }
  }
  return best;
}

function leaveRoom(c) {
  const room = rooms.get(c.roomId);
  c.roomId = null;
  if (!room) return;
  if (room.spectators.delete(c.cid)) {
    sys(room, `${c.name}님이 관전을 그만두었습니다.`);
    return;
  }
  const color = colorOf(room, c.cid);
  room.players = room.players.filter((p) => p !== c.cid);
  room.rematch.delete(c.cid);
  if (room.status === 'playing' && color) endGame(room, 3 - color, `${c.name}님이 나가서 기권 처리`);
  sys(room, `${c.name}님이 나갔습니다.`);
  if (room.players.length === 0) {
    clearTimeout(room.timer);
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

// ---------- 사용자 동작 ----------

const actions = {
  setName(c, d) {
    const n = clip(d.name, 12);
    if (!n) fail('닉네임을 입력하세요.');
    c.name = n;
  },

  createRoom(c, d) {
    if (c.roomId) leaveRoom(c);
    const mode = d.mode === 'ai' ? 'ai' : 'pvp';
    const level = AI.getLevel(d.aiLevel);
    const room = {
      id: String(roomSeq++),
      title: clip(d.title, 30) || `${c.name}님의 방`,
      rules: R.normalizeRules(d.rules),
      timeLimit: TIME_LIMITS.includes(Number(d.timeLimit)) ? Number(d.timeLimit) : 0,
      colorMode: COLOR_MODES.includes(d.colorMode) ? d.colorMode : 'random',
      host: c.cid,
      players: [c.cid],
      spectators: new Set(),
      board: R.newBoard(),
      turn: R.BLACK,
      status: 'waiting',
      colors: {},
      moves: [],
      winner: 0,
      winLine: null,
      endReason: '',
      rematch: new Set(),
      chat: [],
      deadline: 0,
      timer: null,
      mode,
      aiLevel: level.id,
      aiName: `AI ${level.name}`,
      aiToken: 0,
      aiThinking: false,
    };
    rooms.set(room.id, room);
    c.roomId = room.id;
    if (mode === 'ai') {
      sys(room, `${c.name}님이 AI 대전(${level.name}: ${level.desc})을 시작했습니다.`);
      startGame(room, false);
    } else {
      sys(room, `${c.name}님이 방을 만들었습니다. 상대가 들어오면 바로 시작합니다.`);
    }
  },

  joinRoom(c, d) {
    const room = rooms.get(String(d.roomId));
    if (!room) fail('이미 없어진 방입니다.');
    const asSpectator = d.as === 'spectator';
    if (isAiRoom(room) && !asSpectator) fail('AI 대전 방은 관전만 할 수 있습니다.');
    if (c.roomId === room.id) {
      // 관전 중에 빈자리로 참가
      if (!asSpectator && room.spectators.has(c.cid)) {
        if (room.players.length >= 2) fail('빈자리가 없습니다.');
        room.spectators.delete(c.cid);
        room.players.push(c.cid);
        sys(room, `${c.name}님이 대국에 참가했습니다.`);
        startGame(room, false);
      }
      return;
    }
    if (!asSpectator && room.players.length >= 2) fail('이미 두 명이 있는 방입니다. 관전으로 들어갈 수 있습니다.');
    if (c.roomId) leaveRoom(c);
    c.roomId = room.id;
    if (asSpectator) {
      room.spectators.add(c.cid);
      sys(room, `${c.name}님이 관전을 시작했습니다.`);
    } else {
      room.players.push(c.cid);
      sys(room, `${c.name}님이 들어왔습니다.`);
      startGame(room, false);
    }
  },

  leaveRoom(c) { leaveRoom(c); },

  move(c, d) {
    const room = myRoom(c);
    if (room.status !== 'playing') fail('대국 중이 아닙니다.');
    const color = colorOf(room, c.cid);
    if (!color) fail('관전 중에는 둘 수 없습니다.');
    if (room.turn !== color) fail('상대 차례입니다.');
    const x = Number(d.x), y = Number(d.y);
    const err = checkMove(room, x, y, color);
    if (err) fail(err);
    applyMove(room, x, y, color);
  },

  // 무르기 (AI 대전 전용): 내 마지막 수와 그 뒤 AI 수를 되돌린다. 진 뒤에도 가능.
  undo(c) {
    const room = myRoom(c);
    if (!isAiRoom(room)) fail('무르기는 AI 대전에서만 할 수 있습니다.');
    const color = colorOf(room, c.cid);
    if (!color || room.host !== c.cid) fail('관전 중에는 무를 수 없습니다.');
    if (room.status !== 'playing' && room.status !== 'ended') fail('지금은 무를 수 없습니다.');
    let k = room.moves.length - 1;
    while (k >= 0 && room.moves[k][2] !== color) k--;
    if (k < 0) fail('무를 수가 없습니다.');
    for (let i = room.moves.length - 1; i >= k; i--) {
      const [x, y] = room.moves[i];
      room.board[R.idx(x, y)] = R.EMPTY;
    }
    room.moves.length = k;
    room.aiToken++;
    room.aiThinking = false;
    room.status = 'playing';
    room.winner = 0;
    room.winLine = null;
    room.endReason = '';
    room.turn = color;
    room.undoCount = (room.undoCount || 0) + 1;
    sys(room, `${c.name}님이 한 수 물렀습니다.`);
    armTimer(room);
  },

  resign(c) {
    const room = myRoom(c);
    const color = colorOf(room, c.cid);
    if (room.status !== 'playing' || !color) fail('기권할 대국이 없습니다.');
    endGame(room, 3 - color, `${c.name}님 기권`);
  },

  rematch(c) {
    const room = myRoom(c);
    if (isAiRoom(room)) {
      if (room.status !== 'ended' || room.host !== c.cid) fail('지금은 재대결을 할 수 없습니다.');
      room.undoCount = 0;
      return startGame(room, true);
    }
    if (room.status !== 'ended' || room.players.length < 2 || !room.players.includes(c.cid)) fail('지금은 재대결을 할 수 없습니다.');
    room.rematch.add(c.cid);
    if (room.rematch.size >= 2) startGame(room, true);
    else sys(room, `${c.name}님이 재대결을 원합니다.`);
  },

  chat(c, d) {
    const room = myRoom(c);
    const text = clip(d.text, 200);
    if (!text) return;
    room.chat.push({ name: c.name, text, t: Date.now() });
    if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
  },
};

// ---------- 화면에 보낼 상태 ----------

function roomSummary(r) {
  return {
    id: r.id,
    title: r.title,
    rules: r.rules,
    timeLimit: r.timeLimit,
    colorMode: r.colorMode,
    host: nameOf(r.host),
    players: seats(r).map((p) => who(r, p)),
    spectators: r.spectators.size,
    mode: r.mode,
    aiLevel: isAiRoom(r) ? r.aiLevel : null,
    joinable: !isAiRoom(r) && r.players.length < 2,
    status: !isAiRoom(r) && r.players.length < 2 ? 'waiting' : r.status,
  };
}

function snapshot(c) {
  const port = PORT;
  const snap = {
    version: VERSION,
    me: { name: c.name, ip: c.ip },
    aiLevels: AI.publicLevels(),
    shareUrls: lanAddresses().map((a) => `http://${a}:${port}`),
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
    snap.room = {
      ...roomSummary(r),
      status: r.status,
      role: r.players.includes(c.cid) ? 'player' : 'spectator',
      myColor: r.players.includes(c.cid) ? colorOf(r, c.cid) : 0,
      players: seats(r).map((p) => {
        if (p === AI_CID) {
          const lv = AI.getLevel(r.aiLevel);
          return { name: r.aiName, ip: lv.desc, color: colorOf(r, p), host: false, me: false, online: true, rematch: false, ai: true };
        }
        const pc = clients.get(p);
        return {
          name: nameOf(p), ip: ipOf(p), color: colorOf(r, p), host: p === r.host,
          me: p === c.cid, online: !!(pc && pc.res), rematch: r.rematch.has(p),
        };
      }),
      aiThinking: !!r.aiThinking,
      undoCount: r.undoCount || 0,
      canUndo: isAiRoom(r) && r.host === c.cid && (r.status === 'playing' || r.status === 'ended') &&
        r.moves.some((m) => m[2] === colorOf(r, c.cid)),
      spectatorNames: [...r.spectators].map(nameOf),
      board: r.board.join(''),
      turn: r.turn,
      last: r.moves.length ? r.moves[r.moves.length - 1] : null,
      moveCount: r.moves.length,
      winner: r.winner,
      winLine: r.winLine,
      endReason: r.endReason,
      remainingMs: r.status === 'playing' && r.deadline ? Math.max(0, r.deadline - Date.now()) : null,
      chat: r.chat,
    };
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
    if (body.length > 10000) req.destroy();
  });
  req.on('end', () => {
    let d;
    try { d = JSON.parse(body || '{}'); } catch (e) { return sendJson(res, 400, { ok: false, error: '잘못된 요청입니다.' }); }
    const c = clients.get(String(d.cid || ''));
    if (!c) return sendJson(res, 409, { ok: false, error: '서버와 다시 연결하는 중입니다. 잠시 후 다시 해주세요.' });
    const fn = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : null;
    if (!fn) return sendJson(res, 404, { ok: false, error: '알 수 없는 동작입니다.' });
    try {
      fn(c, d);
      schedulePush();
      sendJson(res, 200, { ok: true });
    } catch (e) {
      if (e instanceof UserError) return sendJson(res, 200, { ok: false, error: e.message });
      console.error(e);
      sendJson(res, 500, { ok: false, error: '서버 오류가 났습니다.' });
    }
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && STATIC_FILES[p]) {
    const [file, type] = STATIC_FILES[p];
    return fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
      if (err) { res.writeHead(500); return res.end(); }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  if (req.method === 'GET' && p === '/events') return handleEvents(req, res, url);
  if (req.method === 'POST' && p.startsWith('/api/')) return handleApi(req, res, p.slice(5));

  // 자동 업데이트(run.js)가 대국 중인지 확인할 때 쓴다. 서버 PC 자신만 접근 가능.
  if (req.method === 'GET' && p === '/internal/status') {
    if (cleanIp(req.socket.remoteAddress) !== '127.0.0.1') { res.writeHead(403); return res.end(); }
    const playing = [...rooms.values()].filter((r) => r.status === 'playing').length;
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
    console.error(`[오목] ${PORT}번 포트를 이미 다른 프로그램이 쓰고 있습니다.`);
    console.error('[오목] 오목 폴더의 .env.example을 복사해 .env로 이름을 바꾸고, PORT 값을 다른 번호로 바꾼 뒤 다시 실행하세요.');
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[오목] 서버 시작 (버전 ${VERSION}, 포트 ${PORT})`);
  console.log('[오목] 다른 사람에게 아래 주소를 공유하세요:');
  for (const a of lanAddresses()) console.log(`        http://${a}:${PORT}`);
  console.log(`[오목] 이 PC에서는 http://localhost:${PORT} 로도 접속할 수 있습니다.`);
});
