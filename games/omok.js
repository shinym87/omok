'use strict';
/*
 * 오목 게임 모듈
 * - 2명 대국(+관전), AI 대전(무르기 포함)
 * - 공통 부분(접속자, 방 목록, 입장·퇴장, 채팅)은 server.js가 맡고, 여기서는 오목 진행만 다룬다.
 */
const path = require('path');
const { Worker } = require('worker_threads');
const R = require('../public/rules.js');
const AI = require('../ai.js');

const TIME_LIMITS = [0, 15, 30, 60];
const COLOR_MODES = ['random', 'hostBlack', 'hostWhite'];
const AI_CID = '__AI__';          // AI 대전에서 AI 자리를 나타내는 가상 참가자
const AI_MIN_DELAY_MS = 600;      // AI가 너무 빨리 두지 않도록 최소 대기

let ctx = null; // server.js가 init()으로 넣어준다: { fail, sys, nameOf, ipOf, isOnline, rooms, schedulePush }

const who = (room, cid) => (cid === AI_CID ? room.aiName : ctx.nameOf(cid));
const isAiRoom = (room) => room.mode === 'ai';
// 대국에 참여하는 두 자리 (AI 대전이면 사람 + AI)
const seats = (room) => (isAiRoom(room) ? [room.host, AI_CID] : room.players);

function colorOf(room, cid) {
  if (room.colors.black === cid) return R.BLACK;
  if (room.colors.white === cid) return R.WHITE;
  return 0;
}

// ---------- 진행 ----------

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
  ctx.sys(room, `대국 시작! 흑: ${who(room, room.colors.black)} / 백: ${who(room, room.colors.white)}`);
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
    ctx.schedulePush();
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
  ctx.sys(room, winnerColor ? `${winnerName} 승리 - ${reason}` : `대국 종료 - ${reason}`);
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
  aiWorker = new Worker(path.join(__dirname, '..', 'ai-worker.js'));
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
      if (ctx.rooms.get(room.id) !== room || room.aiToken !== token || room.status !== 'playing' || room.turn !== aiColor) return;
      room.aiThinking = false;
      let mv = res && res.move;
      if (res && res.error) console.error('[AI] 계산 실패:', res.error);
      if (!mv || checkMove(room, mv.x, mv.y, aiColor)) mv = fallbackMove(room, aiColor);
      if (!mv) endGame(room, 0, 'AI가 둘 곳이 없어 무승부');
      else applyMove(room, mv.x, mv.y, aiColor);
      ctx.schedulePush();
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

// ---------- 모듈 인터페이스 ----------

module.exports = {
  id: 'omok',
  name: '오목',
  desc: '2명이 번갈아 돌을 놓아 5개를 먼저 잇는 게임. AI 대전 가능',
  minPlayers: 2,
  maxPlayers: 2,
  partyGame: false,
  settings: [], // 오목 설정 화면은 화면 쪽에 따로 있다 (규칙 체크박스 등)

  init(c) { ctx = c; },

  defaultTitle(c, d) {
    const level = AI.getLevel(d.aiLevel);
    return d.mode === 'ai' ? `${c.name}님 vs AI ${level.name}` : `${c.name}님의 방`;
  },

  createRoom(room, c, d) {
    const mode = d.mode === 'ai' ? 'ai' : 'pvp';
    const level = AI.getLevel(d.aiLevel);
    Object.assign(room, {
      rules: R.normalizeRules(d.rules),
      timeLimit: TIME_LIMITS.includes(Number(d.timeLimit)) ? Number(d.timeLimit) : 0,
      colorMode: COLOR_MODES.includes(d.colorMode) ? d.colorMode : 'random',
      board: R.newBoard(),
      turn: R.BLACK,
      colors: {},
      moves: [],
      winner: 0,
      winLine: null,
      endReason: '',
      rematch: new Set(),
      deadline: 0,
      timer: null,
      mode,
      aiLevel: level.id,
      aiName: `AI ${level.name}`,
      aiToken: 0,
      aiThinking: false,
      undoCount: 0,
    });
    if (mode === 'ai') {
      ctx.sys(room, `${c.name}님이 AI 대전(${level.name}: ${level.desc})을 시작했습니다.`);
      startGame(room, false);
    } else {
      ctx.sys(room, `${c.name}님이 방을 만들었습니다. 상대가 들어오면 바로 시작합니다.`);
    }
  },

  // 대국 참가가 가능한지. 안 되면 이유 문자열
  joinBlocked(room) {
    if (isAiRoom(room)) return 'AI 대전 방은 관전만 할 수 있습니다.';
    if (room.players.length >= 2) return '이미 두 명이 있는 방입니다. 관전으로 들어갈 수 있습니다.';
    return null;
  },

  onJoin(room) { startGame(room, false); },

  // 공통 부분이 players에서 c를 뺀 뒤 부른다
  onLeave(room, c) {
    room.rematch.delete(c.cid);
    const color = colorOf(room, c.cid);
    if (room.status === 'playing' && color) endGame(room, 3 - color, `${c.name}님이 나가서 기권 처리`);
  },

  dispose(room) {
    clearTimeout(room.timer);
    room.aiToken++;
  },

  isPlaying(room) { return room.status === 'playing'; },

  summary(room) {
    return {
      players: seats(room).map((p) => who(room, p)),
      rules: room.rules,
      timeLimit: room.timeLimit,
      colorMode: room.colorMode,
      mode: room.mode,
      aiLevel: isAiRoom(room) ? room.aiLevel : null,
      joinable: !isAiRoom(room) && room.players.length < 2,
      status: !isAiRoom(room) && room.players.length < 2 ? 'waiting' : room.status,
    };
  },

  view(room, cid) {
    const isPlayer = room.players.includes(cid);
    return {
      status: room.status,
      myColor: isPlayer ? colorOf(room, cid) : 0,
      players: seats(room).map((p) => {
        if (p === AI_CID) {
          const lv = AI.getLevel(room.aiLevel);
          return { name: room.aiName, ip: lv.desc, color: colorOf(room, p), host: false, me: false, online: true, rematch: false, ai: true };
        }
        return {
          name: ctx.nameOf(p), ip: ctx.ipOf(p), color: colorOf(room, p), host: p === room.host,
          me: p === cid, online: ctx.isOnline(p), rematch: room.rematch.has(p),
        };
      }),
      board: room.board.join(''),
      turn: room.turn,
      last: room.moves.length ? room.moves[room.moves.length - 1] : null,
      moveCount: room.moves.length,
      winner: room.winner,
      winLine: room.winLine,
      endReason: room.endReason,
      remainingMs: room.status === 'playing' && room.deadline ? Math.max(0, room.deadline - Date.now()) : null,
      aiThinking: !!room.aiThinking,
      undoCount: room.undoCount || 0,
      canUndo: isAiRoom(room) && room.host === cid && (room.status === 'playing' || room.status === 'ended') &&
        room.moves.some((m) => m[2] === colorOf(room, cid)),
    };
  },

  catalog() {
    return { aiLevels: AI.publicLevels() };
  },

  actions: {
    move(room, c, d) {
      if (room.status !== 'playing') ctx.fail('대국 중이 아닙니다.');
      const color = colorOf(room, c.cid);
      if (!color) ctx.fail('관전 중에는 둘 수 없습니다.');
      if (room.turn !== color) ctx.fail('상대 차례입니다.');
      const x = Number(d.x), y = Number(d.y);
      const err = checkMove(room, x, y, color);
      if (err) ctx.fail(err);
      applyMove(room, x, y, color);
    },

    // 무르기 (AI 대전 전용): 내 마지막 수와 그 뒤 AI 수를 되돌린다. 진 뒤에도 가능.
    undo(room, c) {
      if (!isAiRoom(room)) ctx.fail('무르기는 AI 대전에서만 할 수 있습니다.');
      const color = colorOf(room, c.cid);
      if (!color || room.host !== c.cid) ctx.fail('관전 중에는 무를 수 없습니다.');
      if (room.status !== 'playing' && room.status !== 'ended') ctx.fail('지금은 무를 수 없습니다.');
      let k = room.moves.length - 1;
      while (k >= 0 && room.moves[k][2] !== color) k--;
      if (k < 0) ctx.fail('무를 수가 없습니다.');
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
      ctx.sys(room, `${c.name}님이 한 수 물렀습니다.`);
      armTimer(room);
    },

    resign(room, c) {
      const color = colorOf(room, c.cid);
      if (room.status !== 'playing' || !color) ctx.fail('기권할 대국이 없습니다.');
      endGame(room, 3 - color, `${c.name}님 기권`);
    },

    rematch(room, c) {
      if (isAiRoom(room)) {
        if (room.status !== 'ended' || room.host !== c.cid) ctx.fail('지금은 재대결을 할 수 없습니다.');
        room.undoCount = 0;
        return startGame(room, true);
      }
      if (room.status !== 'ended' || room.players.length < 2 || !room.players.includes(c.cid)) ctx.fail('지금은 재대결을 할 수 없습니다.');
      room.rematch.add(c.cid);
      if (room.rematch.size >= 2) startGame(room, true);
      else ctx.sys(room, `${c.name}님이 재대결을 원합니다.`);
    },
  },
};
