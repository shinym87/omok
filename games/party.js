'use strict';
/*
 * 여럿이 하는 게임(라이어 게임, 캐치마인드, 끝말잇기)이 같이 쓰는 도우미
 * - 단계(phase) 타이머, 점수판, 설정 정리, 제시어 파일 읽기, 초성 변환 등
 */
const fs = require('fs');
const path = require('path');

let ctx = null;
function init(c) { ctx = c; }

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// 정답 비교용: 공백 제거, 영문 소문자
const normalize = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
function choseong(word) {
  return [...String(word)].map((ch) => {
    const code = ch.charCodeAt(0) - 0xac00;
    if (code < 0 || code > 11171) return ch;
    return CHO[Math.floor(code / 588)];
  }).join('');
}
const maskWord = (word) => [...String(word)].map((ch) => (ch === ' ' ? ' ' : '○')).join('');

// 글자 하나만 다른가 (캐치마인드 "거의 맞았어요")
function oneCharOff(a, b) {
  a = [...normalize(a)]; b = [...normalize(b)];
  if (a.length !== b.length || a.length < 2) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff === 1;
}

// ---------- 설정 ----------

/**
 * 설정 목록(schema)에 맞게 값을 정리한다. 목록에 없는 값이면 기본값.
 * schema: [{ key, label, options: [{ value, label }], default }]
 */
function normalizeSettings(schema, input) {
  const out = {};
  for (const s of schema) {
    const v = input ? input[s.key] : undefined;
    const hit = s.options.find((o) => String(o.value) === String(v));
    out[s.key] = hit ? hit.value : s.default;
  }
  return out;
}
// 방 목록·입장 확인 창에 보여줄 "설정 이름: 값" 목록
function describeSettings(schema, settings) {
  return schema.filter((s) => settingShown(s, settings)).map((s) => {
    const o = s.options.find((x) => x.value === settings[s.key]);
    return { label: s.label, value: o ? o.label : String(settings[s.key]) };
  });
}

// showIf: { key: value } 조건이 맞을 때만 쓰는 설정 (예: 혼자 하기일 때만 봇 수)
function settingShown(s, settings) {
  return !s.showIf || Object.entries(s.showIf).every(([k, v]) => settings[k] === v);
}

// ---------- 데이터 ----------

const dataCache = new Map();
function loadJson(file) {
  if (!dataCache.has(file)) {
    dataCache.set(file, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', file), 'utf8')));
  }
  return dataCache.get(file);
}

// ---------- 단계 타이머 ----------

// 단계를 바꾸고, sec초 뒤 onEnd를 부른다 (sec가 0이면 타이머 없음)
function setPhase(room, phase, sec, onEnd) {
  clearPhase(room);
  room.g.phase = phase;
  room.g.phaseSec = sec || 0;
  if (!sec) return;
  room.phaseDeadline = Date.now() + sec * 1000;
  room.phaseTimer = setTimeout(() => {
    room.phaseTimer = null;
    room.phaseDeadline = 0;
    if (ctx.rooms.get(room.id) !== room) return;
    onEnd();
    ctx.schedulePush();
  }, sec * 1000);
}
function clearPhase(room) {
  clearTimeout(room.phaseTimer);
  room.phaseTimer = null;
  room.phaseDeadline = 0;
}
// 단계와 별개로 예약하는 일 (캐치마인드 힌트 등). clearLater로 한꺼번에 취소
function later(room, ms, fn) {
  room.extraTimers = room.extraTimers || [];
  const t = setTimeout(() => {
    if (ctx.rooms.get(room.id) !== room) return;
    fn();
    ctx.schedulePush();
  }, ms);
  room.extraTimers.push(t);
}
function clearLater(room) {
  for (const t of room.extraTimers || []) clearTimeout(t);
  room.extraTimers = [];
}
const remainingMs = (room) => (room.phaseDeadline ? Math.max(0, room.phaseDeadline - Date.now()) : null);

// ---------- 판 시작·끝 ----------

// 지금 방 인원으로 새 판 상태를 만든다
function newGame(room, extra) {
  clearPhase(room);
  clearLater(room);
  room.status = 'playing';
  const order = shuffle(room.players);
  room.g = Object.assign({ order, scores: Object.fromEntries(order.map((p) => [p, 0])), names: {}, phase: 'start' }, extra || {});
  for (const p of order) room.g.names[p] = ctx.nameOf(p);
}

function finish(room, text) {
  clearPhase(room);
  clearLater(room);
  room.status = 'ended';
  room.g.phase = 'final';
  const board = scoreboard(room);
  const top = board.filter((r) => r.rank === 1).map((r) => r.name);
  ctx.sys(room, text || `게임 끝! 1등: ${top.join(', ')} (${board.length ? board[0].score : 0}점)`);
}

// 점수판: 이번 판 참가자 전체 (나간 사람도 이름은 남김), 점수순 + 공동 순위
function scoreboard(room, viewer) {
  const g = room.g;
  if (!g || !g.scores) return [];
  const rows = Object.keys(g.scores).map((cid) => ({
    name: g.names[cid] || ctx.nameOf(cid),
    score: g.scores[cid],
    me: cid === viewer,
    left: !g.order.includes(cid),
  }));
  rows.sort((a, b) => b.score - a.score);
  let rank = 0, prev = null;
  rows.forEach((r, i) => {
    if (r.score !== prev) { rank = i + 1; prev = r.score; }
    r.rank = rank;
  });
  return rows;
}

const inGame = (room, cid) => !!(room.g && room.g.order && room.g.order.includes(cid));

// 판 도중 참가자가 나갔을 때 공통 처리. 인원이 최소보다 적어지면 판을 끝내고 true
function removeFromOrder(room, cid, minPlayers) {
  const g = room.g;
  if (!g || !g.order) return false;
  g.order = g.order.filter((p) => p !== cid);
  if (room.status === 'playing' && g.order.length < minPlayers) {
    finish(room, `인원이 ${minPlayers}명보다 적어져 게임을 끝냅니다.`);
    return true;
  }
  return false;
}

module.exports = {
  init, shuffle, pick, normalize, choseong, maskWord, oneCharOff,
  normalizeSettings, describeSettings, settingShown, loadJson,
  setPhase, clearPhase, later, clearLater, remainingMs,
  newGame, finish, scoreboard, inGame, removeFromOrder,
};
