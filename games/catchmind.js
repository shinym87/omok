'use strict';
/*
 * 캐치마인드 (그림 맞히기)
 * 진행: 출제자가 제시어 3개 중 하나 고르기 → 그리기(나머지는 채팅으로 맞히기, 시간이 지나면 힌트) → 정답 공개 → 다음 출제자
 * 그림은 획 단위로 보내고, 서버는 받은 획을 그대로 다른 사람에게 이벤트('draw')로 전달한다.
 * 늦게 들어오거나 순서가 어긋난 화면은 strokes 동작으로 지금까지의 그림 전체를 받아간다.
 */
const P = require('./party.js');

let ctx = null;

const MIN = 3, MAX = 8;
const CHOOSE_SEC = 10, REVEAL_SEC = 6;
const GUESS_POINTS = [10, 8, 6];          // 1·2·3등, 그 뒤는 5점
const DRAWER_POINTS = 3;                  // 맞힌 사람 1명당
const MAX_POINTS_PER_ROUND = 80000;       // 한 라운드 그림 좌표 수 상한 (메모리 보호)
const COLORS = 8, WIDTHS = 3;

const CATEGORIES = Object.keys(require('../data/catchmind-words.json'));
const opt = (value, label) => ({ value, label });
const SETTINGS = [
  { key: 'category', label: '카테고리', options: [opt('random', '전체 무작위'), ...CATEGORIES.map((c) => opt(c, c))], default: 'random' },
  { key: 'drawSec', label: '그리기 제한 시간', options: [opt(60, '60초'), opt(80, '80초'), opt(100, '100초')], default: 80 },
  { key: 'laps', label: '바퀴 수', options: [opt(1, '1바퀴'), opt(2, '2바퀴'), opt(3, '3바퀴')], default: 2 },
  { key: 'hint', label: '힌트', options: [opt('on', '켜기 (글자 수 → 초성)'), opt('off', '끄기')], default: 'on' },
];

const nm = (room, cid) => (room.g && room.g.names[cid]) || ctx.nameOf(cid);

// ---------- 진행 ----------

function pickChoices(room) {
  const data = P.loadJson('catchmind-words.json');
  const s = room.settings;
  const pool = [];
  const cats = s.category === 'random' || !data[s.category] ? Object.keys(data) : [s.category];
  for (const cat of cats) for (const w of data[cat]) if (!room.g.used.has(w)) pool.push({ word: w, cat });
  const out = [];
  const shuffled = P.shuffle(pool.length >= 3 ? pool : cats.flatMap((cat) => data[cat].map((w) => ({ word: w, cat }))));
  for (const item of shuffled) {
    if (out.length >= 3) break;
    if (!out.some((o) => o.word === item.word)) out.push(item);
  }
  return out;
}

function startTurn(room) {
  const g = room.g;
  g.drawer = g.order[g.drawerIdx];
  g.roundId++;
  g.turnNo++;
  g.strokes = [];
  g.points = 0;
  g.seq = 0;
  g.solved = [];
  g.word = null;
  g.category = null;
  g.hint = 0;
  g.result = null;
  g.choices = pickChoices(room);
  ctx.sys(room, `${nm(room, g.drawer)}님이 그릴 차례입니다. (${g.lap}/${room.settings.laps}바퀴)`);
  P.setPhase(room, 'choose', CHOOSE_SEC, () => chooseWord(room, Math.floor(Math.random() * g.choices.length)));
}

function chooseWord(room, i) {
  const g = room.g;
  const ch = g.choices[i] || g.choices[0];
  g.word = ch.word;
  g.category = ch.cat;
  g.used.add(ch.word);
  g.choices = null;
  const sec = room.settings.drawSec;
  P.setPhase(room, 'draw', sec, () => endTurn(room, '시간 종료'));
  if (room.settings.hint === 'on') {
    P.later(room, sec * 500, () => {
      if (g.phase !== 'draw') return;
      g.hint = 1;
      ctx.sys(room, `힌트: ${P.maskWord(g.word)} (${[...g.word.replace(/\s/g, '')].length}글자)`);
    });
    P.later(room, sec * 750, () => {
      if (g.phase !== 'draw') return;
      g.hint = 2;
      ctx.sys(room, `힌트: 초성 ${P.choseong(g.word)}`);
    });
  }
}

function guessers(room) {
  return room.g.order.filter((p) => p !== room.g.drawer);
}

function endTurn(room, why) {
  const g = room.g;
  P.clearLater(room);
  if (g.order.includes(g.drawer)) g.scores[g.drawer] += DRAWER_POINTS * g.solved.length;
  g.result = {
    word: g.word,
    drawer: nm(room, g.drawer),
    solved: g.solved.map((p) => nm(room, p)),
    why,
  };
  ctx.sys(room, g.word ? `정답은 "${g.word}"! (${why}, 맞힌 사람 ${g.solved.length}명)` : `이번 차례는 넘어갑니다. (${why})`);
  P.setPhase(room, 'reveal', REVEAL_SEC, () => advanceTurn(room));
}

function advanceTurn(room) {
  const g = room.g;
  g.drawerIdx++;
  if (g.drawerIdx >= g.order.length) {
    g.lap++;
    g.drawerIdx = 0;
  }
  if (g.lap > room.settings.laps) return P.finish(room);
  startTurn(room);
}

// 그림 동작 검사
function cleanPoints(pts) {
  if (!Array.isArray(pts) || pts.length < 2 || pts.length > 800 || pts.length % 2) return null;
  const out = [];
  for (const v of pts) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return null;
    out.push(Math.max(0, Math.min(1000, n)));
  }
  return out;
}

// ---------- 모듈 인터페이스 ----------

module.exports = {
  id: 'catchmind',
  name: '캐치마인드',
  desc: '한 명이 그림을 그리고, 나머지가 채팅으로 맞히는 게임',
  minPlayers: MIN,
  maxPlayers: MAX,
  partyGame: true,
  settings: SETTINGS,

  init(c) { ctx = c; },

  defaultTitle(c) { return `${c.name}님의 캐치마인드`; },

  createRoom(room, c, d) {
    room.settings = P.normalizeSettings(SETTINGS, d.settings);
    room.g = null;
    ctx.sys(room, `${c.name}님이 방을 만들었습니다. ${MIN}명 이상 모이면 방장이 "시작"을 누르세요.`);
  },

  joinBlocked(room) {
    if (room.players.length >= MAX) return `자리가 없습니다 (최대 ${MAX}명). 관전으로 들어갈 수 있습니다.`;
    return null;
  },

  onJoin(room, c) {
    if (room.status === 'playing') ctx.sys(room, `${c.name}님은 다음 판부터 참가합니다.`);
  },

  onLeave(room, c) {
    const g = room.g;
    if (room.status !== 'playing' || !P.inGame(room, c.cid)) return;
    const cid = c.cid;
    const i = g.order.indexOf(cid);
    if (P.removeFromOrder(room, cid, 2)) return;
    if (i < g.drawerIdx) g.drawerIdx--;
    else if (i === g.drawerIdx) {
      g.drawerIdx--; // 다음 사람이 이 자리로 당겨지므로, 넘길 때 건너뛰지 않게
      if (g.phase === 'choose' || g.phase === 'draw') return endTurn(room, '출제자가 나감');
      return;
    }
    if (g.phase === 'draw' && guessers(room).every((p) => g.solved.includes(p))) endTurn(room, '모두 맞힘');
  },

  dispose(room) { P.clearPhase(room); P.clearLater(room); },

  isPlaying(room) { return room.status === 'playing'; },

  start(room) {
    P.newGame(room, { lap: 1, drawerIdx: 0, roundId: 0, turnNo: 0, used: new Set() });
    ctx.sys(room, `캐치마인드 시작! 참가자 ${room.g.order.length}명, ${room.settings.laps}바퀴`);
    startTurn(room);
  },

  // 채팅 = 정답 입력
  onChat(room, c, text) {
    const g = room.g;
    if (room.status !== 'playing' || !g || g.phase !== 'draw' || !g.word) return null;
    const cid = c.cid;
    const answer = P.normalize(g.word);
    if (cid === g.drawer) {
      if (P.normalize(text).includes(answer)) ctx.fail('출제자는 채팅에 정답을 쓸 수 없습니다.');
      return null;
    }
    if (g.solved.includes(cid)) return { to: [g.drawer, ...g.solved] }; // 맞힌 사람끼리만 보이게
    const hit = P.normalize(text) === answer;
    if (!P.inGame(room, cid)) return hit ? { to: [cid] } : null; // 관전자가 정답을 치면 본인에게만 보이게
    if (hit) {
      g.solved.push(cid);
      const pts = GUESS_POINTS[g.solved.length - 1] || 5;
      g.scores[cid] += pts;
      ctx.sys(room, `${c.name}님 정답! (+${pts}점)`, { kind: 'correct' });
      if (guessers(room).every((p) => g.solved.includes(p))) endTurn(room, '모두 맞힘');
      return { consumed: true };
    }
    if (P.oneCharOff(text, g.word)) ctx.sys(room, `"${text}" 거의 맞았어요!`, { to: [cid], kind: 'warn' });
    return null;
  },

  summary(room) {
    return {
      joinable: room.players.length < MAX,
      maxPlayers: MAX,
      minPlayers: MIN,
      settingsList: P.describeSettings(SETTINGS, room.settings),
    };
  },

  view(room, cid) {
    const g = room.g;
    const s = room.settings;
    const base = { settings: s, colors: COLORS, widths: WIDTHS };
    if (!g) return Object.assign(base, { phase: 'lobby', scoreboard: [] });
    const inGame = P.inGame(room, cid);
    const isDrawer = g.drawer === cid && (g.phase === 'choose' || g.phase === 'draw');
    const solved = g.solved.includes(cid);
    const open = isDrawer || solved || g.phase === 'reveal' || g.phase === 'final';
    let hint = null;
    if (g.word && !open) hint = g.hint >= 2 ? P.choseong(g.word) : g.hint >= 1 ? P.maskWord(g.word) : null;
    return Object.assign(base, {
      phase: g.phase,
      lap: g.lap,
      laps: s.laps,
      inGame,
      drawer: g.drawer ? nm(room, g.drawer) : null,
      isDrawer,
      choices: isDrawer && g.phase === 'choose' ? g.choices : null,
      word: open ? g.word : null,
      category: g.phase === 'draw' || g.phase === 'reveal' ? g.category : null,
      hint,
      iSolved: solved,
      solvedNames: g.solved.map((p) => nm(room, p)),
      guesserCount: guessers(room).length,
      roundId: g.roundId,
      seq: g.seq,
      result: g.phase === 'reveal' || g.phase === 'final' ? g.result : null,
      order: g.order.map((p) => ({ name: nm(room, p), me: p === cid, drawer: p === g.drawer, solved: g.solved.includes(p) })),
      scoreboard: P.scoreboard(room, cid),
    });
  },

  actions: {
    choose(room, c, d) {
      const g = room.g;
      if (room.status !== 'playing' || g.phase !== 'choose' || g.drawer !== c.cid) ctx.fail('지금은 제시어를 고를 수 없습니다.');
      const i = Number(d.idx);
      if (!Number.isInteger(i) || !g.choices[i]) ctx.fail('잘못된 선택입니다.');
      chooseWord(room, i);
    },

    // 그림 그리기: op = {t:'line', c, w, pts} | {t:'more', pts} | {t:'undo'} | {t:'clear'}
    draw(room, c, d) {
      const g = room.g;
      if (room.status !== 'playing' || g.phase !== 'draw' || g.drawer !== c.cid) ctx.fail('지금은 그릴 수 없습니다.');
      const op = d.op || {};
      let clean;
      if (op.t === 'line') {
        const pts = cleanPoints(op.pts);
        const col = Number(op.c), w = Number(op.w);
        if (!pts || !Number.isInteger(col) || col < -1 || col >= COLORS || !Number.isInteger(w) || w < 0 || w >= WIDTHS) ctx.fail('잘못된 그림 데이터입니다.');
        clean = { t: 'line', c: col, w, pts };
        g.strokes.push({ c: col, w, pts: pts.slice() });
        g.points += pts.length;
      } else if (op.t === 'more') {
        const pts = cleanPoints(op.pts);
        const last = g.strokes[g.strokes.length - 1];
        if (!pts || !last) return { noPush: true };
        clean = { t: 'more', pts };
        last.pts.push(...pts);
        g.points += pts.length;
      } else if (op.t === 'undo') {
        clean = { t: 'undo' };
        g.strokes.pop();
      } else if (op.t === 'clear') {
        clean = { t: 'clear' };
        g.strokes = [];
      } else {
        ctx.fail('잘못된 그림 동작입니다.');
      }
      if (g.points > MAX_POINTS_PER_ROUND) {
        g.strokes.pop();
        ctx.fail('그림이 너무 복잡합니다. 일부를 지우고 다시 그려주세요.');
      }
      g.seq++;
      ctx.broadcast(room, 'draw', { roundId: g.roundId, seq: g.seq, op: clean });
      return { noPush: true };
    },

    // 방장이 정답 공개 화면을 넘김
    next(room, c) {
      if (room.host !== c.cid) ctx.fail('방장만 넘길 수 있습니다.');
      if (room.status !== 'playing' || room.g.phase !== 'reveal') ctx.fail('지금은 넘길 수 없습니다.');
      advanceTurn(room);
    },

    // 지금까지의 그림 전체 (늦게 들어왔거나 이벤트를 놓친 화면용)
    strokes(room) {
      const g = room.g;
      if (!g) return { noPush: true, data: { roundId: 0, seq: 0, strokes: [] } };
      return { noPush: true, data: { roundId: g.roundId, seq: g.seq, strokes: g.phase === 'choose' ? [] : g.strokes } };
    },
  },
};
