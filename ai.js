'use strict';
/*
 * 오목 AI
 * - 알파베타 가지치기를 쓴 미니맥스(negamax) 탐색 + 반복 심화(시간 안에서 1수, 2수, ... 순서로 깊게)
 * - 판 평가: 가로·세로·대각선의 모든 "5칸 창" 중 한 색만 들어 있는 창에 돌 개수별 점수를 준다.
 *   돌을 놓고 뺄 때 그 자리가 포함된 창(최대 20개)만 다시 계산한다.
 * - 고급 이상은 연속 4로 이기는 수순(VCF)을 먼저 찾는다.
 * - 금수 판정은 public/rules.js를 그대로 쓴다.
 * 이 파일은 ai-worker.js(작업 스레드)에서 실행된다.
 */
const R = require('./public/rules.js');

const N = R.SIZE;
const CELLS = N * N;
const EMPTY = R.EMPTY;
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

// "N수"는 한 사람이 한 번 두는 것(반수) 기준. depth 2 = AI의 수 + 사람의 응수까지 본다.
const LEVELS = [
  { id: 1, name: '입문', desc: '1수 앞을 보는 AI · 실수가 잦음', depth: 1, width: 10, pick: 5, tolerance: 400, vcf: 0, timeMs: 1500 },
  { id: 2, name: '초급', desc: '2수 앞을 보는 AI · 가끔 덜 좋은 수', depth: 2, width: 10, pick: 3, tolerance: 120, vcf: 0, timeMs: 2000 },
  { id: 3, name: '중급', desc: '4수 앞을 보는 AI', depth: 4, width: 12, pick: 1, tolerance: 0, vcf: 0, timeMs: 2500 },
  { id: 4, name: '고급', desc: '6수 앞 + 연속 4 공격(VCF)', depth: 6, width: 12, pick: 1, tolerance: 0, vcf: 10, timeMs: 3500 },
  { id: 5, name: '최상급', desc: '최대 8수 앞 + 긴 연속 4 공격', depth: 8, width: 14, pick: 1, tolerance: 0, vcf: 16, timeMs: 5000 },
];
const DEFAULT_LEVEL = 3;
function getLevel(id) {
  return LEVELS.find((l) => l.id === Number(id)) || LEVELS.find((l) => l.id === DEFAULT_LEVEL);
}

// ---------- 5칸 창 ----------
const WIN_CELLS = [];
const CELL_WINS = Array.from({ length: CELLS }, () => []);
for (const [dx, dy] of DIRS) {
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!R.inBounds(x + dx * 4, y + dy * 4)) continue;
      const cells = [];
      for (let k = 0; k < 5; k++) cells.push(R.idx(x + dx * k, y + dy * k));
      const id = WIN_CELLS.length;
      WIN_CELLS.push(cells);
      for (const c of cells) CELL_WINS[c].push(id);
    }
  }
}
const W = WIN_CELLS.length;

// 창 안 돌 개수별 점수 (5개는 승리로 따로 처리)
const V = [0, 1, 10, 100, 1000, 0];
// 후보 정렬용: 내 돌을 늘리는 가치(공격), 상대 창을 막는 가치(수비)
const ATT = [1, 9, 90, 900, 1000000];
const DEF = [0, 1, 9, 85, 500000];
const WIN_SCORE = 10000000;
const TIMEOUT = new Error('timeout');

// ---------- 판 상태 ----------
class Pos {
  constructor(board, rules) {
    this.b = Int8Array.from(board);
    this.rules = rules;
    this.cnt = [null, new Int8Array(W), new Int8Array(W)];
    this.sum = [0, 0, 0];
    this.fours = [0, 0, 0]; // 한 수만 더 두면 5가 되는 창 개수
    this.stones = 0;
    for (let i = 0; i < CELLS; i++) {
      const c = this.b[i];
      if (!c) continue;
      this.stones++;
      for (const w of CELL_WINS[i]) this.cnt[c][w]++;
    }
    for (let w = 0; w < W; w++) this._acc(w, 1);
  }

  _acc(w, sign) {
    const b = this.cnt[1][w], wh = this.cnt[2][w];
    if (wh === 0) {
      this.sum[1] += sign * V[b];
      if (b === 4) this.fours[1] += sign;
    }
    if (b === 0) {
      this.sum[2] += sign * V[wh];
      if (wh === 4) this.fours[2] += sign;
    }
  }

  place(i, c) {
    const ws = CELL_WINS[i];
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k];
      this._acc(w, -1);
      this.cnt[c][w]++;
      this._acc(w, 1);
    }
    this.b[i] = c;
    this.stones++;
  }

  remove(i, c) {
    const ws = CELL_WINS[i];
    for (let k = 0; k < ws.length; k++) {
      const w = ws[k];
      this._acc(w, -1);
      this.cnt[c][w]--;
      this._acc(w, 1);
    }
    this.b[i] = EMPTY;
    this.stones--;
  }
}

const xyOf = (i) => ({ x: i % N, y: (i / N) | 0 });

// 6목 이상이 승리가 아닐 수 있는 색이면 5칸 창만으로 승리를 확신할 수 없다
function needExactFive(rules, c) {
  if (c === R.BLACK) return rules.blackOverline;
  return (rules.whiteForbidden && rules.blackOverline) || !rules.whiteOverlineWins;
}

// c가 지금 두면 바로 이기는 자리들
function fiveCells(pos, c) {
  const out = [];
  if (!pos.fours[c]) return out;
  const o = 3 - c;
  const exact = needExactFive(pos.rules, c);
  for (let w = 0; w < W; w++) {
    if (pos.cnt[c][w] !== 4 || pos.cnt[o][w] !== 0) continue;
    let e = -1;
    for (const i of WIN_CELLS[w]) if (!pos.b[i]) { e = i; break; }
    if (e < 0 || out.includes(e)) continue;
    if (exact) {
      pos.b[e] = c;
      const ok = R.winLine(pos.b, e % N, (e / N) | 0, c, pos.rules);
      pos.b[e] = EMPTY;
      if (!ok) continue;
    }
    out.push(e);
  }
  return out;
}

// c가 i에 둘 수 있는가 (금수 확인). 주변에 같은 색 돌이 적으면 금수가 될 수 없으므로 판정을 건너뛴다.
function legal(pos, i, c) {
  if (pos.b[i]) return false;
  if (!R.isSubject(pos.rules, c)) return true;
  const o = 3 - c;
  let risky = false;
  for (const w of CELL_WINS[i]) {
    if (pos.cnt[c][w] >= 2 && pos.cnt[o][w] === 0) { risky = true; break; }
  }
  if (!risky) return true;
  return R.forbiddenReason(pos.b, i % N, (i / N) | 0, c, pos.rules) === null;
}

function moveScore(pos, i, c) {
  const o = 3 - c;
  let s = 0;
  for (const w of CELL_WINS[i]) {
    const m = pos.cnt[c][w], t = pos.cnt[o][w];
    if (t === 0) s += ATT[m];
    if (m === 0) s += DEF[t];
  }
  // 가운데에 가까울수록 아주 약간 가산
  const x = i % N, y = (i / N) | 0;
  return s + (14 - Math.abs(x - 7) - Math.abs(y - 7)) * 0.01;
}

const mark = new Uint8Array(CELLS);
// 후보 수: 상대가 4를 만들었으면 막는 자리만, 아니면 기존 돌 2칸 이내를 점수순으로 width개
function candidates(pos, c, width) {
  const o = 3 - c;
  if (pos.fours[o]) {
    const f = fiveCells(pos, o);
    if (f.length) return f.filter((i) => legal(pos, i, c));
  }
  mark.fill(0);
  const list = [];
  for (let i = 0; i < CELLS; i++) {
    if (!pos.b[i]) continue;
    const x = i % N, y = (i / N) | 0;
    for (let dy = -2; dy <= 2; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= N) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= N) continue;
        const j = ny * N + nx;
        if (pos.b[j] || mark[j]) continue;
        mark[j] = 1;
        list.push({ i: j, s: moveScore(pos, j, c) });
      }
    }
  }
  list.sort((a, b) => b.s - a.s);
  const out = [];
  for (const m of list) {
    if (out.length >= width) break;
    if (legal(pos, m.i, c)) out.push(m.i);
  }
  return out;
}

function evaluate(pos, c, ply) {
  const o = 3 - c;
  if (pos.fours[o] >= 2 && fiveCells(pos, o).length >= 2) return -(WIN_SCORE - ply - 1); // 막을 수 없는 4
  return pos.sum[c] * 1.2 - pos.sum[o];
}

function negamax(pos, c, depth, alpha, beta, ply, ctx) {
  if ((++ctx.nodes & 511) === 0 && Date.now() > ctx.deadline) throw TIMEOUT;
  const o = 3 - c;
  if (pos.fours[c] && fiveCells(pos, c).length) return WIN_SCORE - ply; // 지금 두면 이김
  if (depth === 0) return evaluate(pos, c, ply);
  const moves = candidates(pos, c, ctx.width);
  if (!moves.length) return pos.fours[o] ? -(WIN_SCORE - ply - 1) : 0;
  let best = -Infinity;
  for (const m of moves) {
    pos.place(m, c);
    let s;
    try {
      s = -negamax(pos, o, depth - 1, -beta, -alpha, ply + 1, ctx);
    } finally {
      pos.remove(m, c);
    }
    if (s > best) best = s;
    if (s > alpha) alpha = s;
    if (alpha >= beta) break;
  }
  return best;
}

// 연속 4(상대가 반드시 막아야 하는 수)만으로 이기는 수순이 있으면 첫 수를 돌려준다
function vcf(pos, c, depth, ctx) {
  if (depth <= 0 || ++ctx.nodes > ctx.maxNodes || Date.now() > ctx.deadline) return -1;
  const o = 3 - c;
  const seen = new Set();
  for (let w = 0; w < W; w++) {
    if (pos.cnt[c][w] !== 3 || pos.cnt[o][w] !== 0) continue;
    for (const e of WIN_CELLS[w]) {
      if (pos.b[e] || seen.has(e)) continue;
      seen.add(e);
      if (!legal(pos, e, c)) continue;
      pos.place(e, c);
      let ok = false;
      const comps = fiveCells(pos, c);
      if (comps.length >= 2) {
        ok = true; // 열린 4 또는 4-4: 한쪽만 막을 수 있다
      } else if (comps.length === 1) {
        const q = comps[0];
        if (!legal(pos, q, o)) {
          ok = true; // 상대가 막아야 할 자리가 금수
        } else {
          pos.place(q, o);
          const qx = q % N, qy = (q / N) | 0;
          const oppWins = R.winLine(pos.b, qx, qy, o, pos.rules);
          // 막은 수로 상대가 이기거나 4를 만들면 이 수순은 버린다
          if (!oppWins && !fiveCells(pos, o).length) ok = vcf(pos, c, depth - 1, ctx) >= 0;
          pos.remove(q, o);
        }
      }
      pos.remove(e, c);
      if (ok) return e;
    }
  }
  return -1;
}

function searchRoot(pos, c, level, ctx) {
  const o = 3 - c;
  let order = candidates(pos, c, level.width);
  if (order.length <= 1) return order.length ? [{ m: order[0], s: 0 }] : [];
  let result = null;
  for (let d = 1; d <= level.depth; d++) {
    try {
      const res = [];
      let alpha = -Infinity;
      for (const m of order) {
        pos.place(m, c);
        let s;
        try {
          // 랜덤 선택을 하는 난이도는 후보마다 정확한 점수가 필요하다
          s = level.pick > 1
            ? -negamax(pos, o, d - 1, -Infinity, Infinity, 1, ctx)
            : -negamax(pos, o, d - 1, -Infinity, -alpha, 1, ctx);
        } finally {
          pos.remove(m, c);
        }
        res.push({ m, s });
        if (s > alpha) alpha = s;
      }
      res.sort((a, b) => b.s - a.s);
      result = res;
      ctx.depthDone = d;
      order = res.map((r) => r.m);
      if (res[0].s >= WIN_SCORE / 2 || res.every((r) => r.s <= -WIN_SCORE / 2)) break; // 승패가 보이면 더 볼 필요 없음
    } catch (e) {
      if (e !== TIMEOUT) throw e;
      break;
    }
  }
  return result || order.map((m) => ({ m, s: 0 }));
}

function anyLegal(pos, c) {
  const moves = candidates(pos, c, 1);
  if (moves.length) return moves[0];
  for (let i = 0; i < CELLS; i++) if (legal(pos, i, c)) return i;
  return -1;
}

/**
 * AI가 둘 자리를 고른다.
 * @param {number[]} board 15x15 판 (0 빈칸, 1 흑, 2 백)
 * @param {number} color AI 돌 색
 * @param {object} rules 방 규칙
 * @param {number} levelId 난이도 1~5
 * @returns {{move: {x:number,y:number}|null, reason: string, depth: number, ms: number}}
 */
function chooseMove(board, color, rules, levelId) {
  const level = getLevel(levelId);
  const t0 = Date.now();
  const pos = new Pos(board, R.normalizeRules(rules));
  const o = 3 - color;
  const done = (i, reason, depth) => ({ move: i >= 0 ? xyOf(i) : null, reason, depth: depth || 0, ms: Date.now() - t0 });

  if (pos.stones === 0) return done(R.idx(7, 7), '첫 수');

  const mine = fiveCells(pos, color);
  if (mine.length) return done(mine[0], '오목 완성');

  const theirs = fiveCells(pos, o);
  if (theirs.length) {
    const blocks = theirs.filter((i) => legal(pos, i, color));
    return done(blocks.length ? blocks[0] : anyLegal(pos, color), '4 막기');
  }

  if (level.vcf) {
    const v = vcf(pos, color, level.vcf, { nodes: 0, maxNodes: 40000, deadline: t0 + level.timeMs * 0.35 });
    if (v >= 0) return done(v, '연속 4 공격');
  }

  const ctx = { nodes: 0, deadline: t0 + level.timeMs, width: level.width, depthDone: 0 };
  const scored = searchRoot(pos, color, level, ctx);
  if (!scored.length) return done(anyLegal(pos, color), '둘 곳 찾기');

  let pick = scored[0];
  if (level.pick > 1 && pick.s < WIN_SCORE / 2) {
    const pool = scored
      .filter((r) => r.s >= pick.s - level.tolerance && r.s > -WIN_SCORE / 2)
      .slice(0, level.pick);
    if (pool.length) pick = pool[Math.floor(Math.random() * pool.length)];
  }
  return done(pick.m, '탐색', ctx.depthDone);
}

function publicLevels() {
  return LEVELS.map((l) => ({ id: l.id, name: l.name, desc: l.desc }));
}

module.exports = { LEVELS, DEFAULT_LEVEL, getLevel, publicLevels, chooseMove };
