'use strict';
/*
 * 라이어 게임
 * 진행: 제시어 확인 → 돌아가며 설명 → 토론 → 투표(동점이면 한 번 더) → 라이어 지목 시 정답 맞히기 → 결과 → 다음 라운드
 */
const P = require('./party.js');

let ctx = null;

const MIN = 3, MAX = 8;
const VOTE_SEC = 30, GUESS_SEC = 30, REVEAL_SEC = 12;

const CATEGORIES = Object.keys(require('../data/liar-words.json'));
const opt = (value, label) => ({ value, label });
const SETTINGS = [
  { key: 'category', label: '카테고리', options: [opt('random', '전체 무작위'), ...CATEGORIES.map((c) => opt(c, c))], default: 'random' },
  { key: 'mode', label: '모드', options: [opt('normal', '기본 (라이어가 자신을 앎)'), opt('fool', '바보 모드 (라이어도 다른 제시어를 받음)')], default: 'normal' },
  { key: 'describe', label: '설명 방식', options: [opt('chat', '채팅으로 적기'), opt('voice', '말로 하고 "다음" 누르기')], default: 'chat' },
  { key: 'laps', label: '설명 바퀴 수', options: [opt(1, '1바퀴'), opt(2, '2바퀴')], default: 1 },
  { key: 'describeSec', label: '설명 제한 시간', options: [opt(20, '20초'), opt(30, '30초'), opt(45, '45초')], default: 30 },
  { key: 'discussSec', label: '토론 시간', options: [opt(60, '60초'), opt(90, '90초'), opt(120, '120초')], default: 90 },
  { key: 'rounds', label: '라운드 수', options: [opt(3, '3라운드'), opt(5, '5라운드'), opt(7, '7라운드')], default: 5 },
];

const nm = (room, cid) => (room.g && room.g.names[cid]) || ctx.nameOf(cid);

// ---------- 라운드 진행 ----------

function startRound(room) {
  const g = room.g, s = room.settings;
  g.round++;
  if (g.round > s.rounds) return P.finish(room);
  const data = P.loadJson('liar-words.json');
  const cat = s.category === 'random' || !data[s.category] ? P.pick(Object.keys(data)) : s.category;
  const words = data[cat];
  g.category = cat;
  g.word = P.pick(words);
  g.liar = P.pick(g.order);
  g.liarWord = s.mode === 'fool' ? P.pick(words.filter((w) => w !== g.word)) : null;
  // 설명 순서: 라운드마다 시작하는 사람을 바꾼다
  const k = (g.round - 1) % g.order.length;
  g.speakOrder = [...g.order.slice(k), ...g.order.slice(0, k)];
  g.turnIdx = 0;
  g.lap = 1;
  g.descriptions = [];
  g.votes = {};
  g.candidates = [];
  g.revote = false;
  g.voteCounts = null;
  g.accused = null;
  g.guess = null;
  g.result = null;
  ctx.sys(room, `${g.round}라운드 시작! 카테고리: ${cat}`);
  beginTurn(room);
}

const speaker = (room) => room.g.speakOrder[room.g.turnIdx];

function beginTurn(room) {
  const g = room.g;
  const cid = speaker(room);
  P.setPhase(room, 'describe', room.settings.describeSec, () => recordDescription(room, cid, null, true));
}

function recordDescription(room, cid, text, timeout) {
  const g = room.g;
  const voice = room.settings.describe === 'voice';
  g.descriptions.push({
    cid,
    lap: g.lap,
    text: text || (timeout ? '(시간 초과)' : voice ? '(말로 설명)' : '(설명 없음)'),
  });
  g.turnIdx++;
  nextSpeakerOrDiscuss(room);
}

function nextSpeakerOrDiscuss(room) {
  const g = room.g;
  if (g.turnIdx >= g.speakOrder.length) {
    g.lap++;
    g.turnIdx = 0;
    if (g.lap > room.settings.laps) return startDiscuss(room);
  }
  beginTurn(room);
}

function startDiscuss(room) {
  ctx.sys(room, '설명 끝! 토론 시간입니다. 누가 라이어일까요?');
  P.setPhase(room, 'discuss', room.settings.discussSec, () => startVote(room, null));
}

function startVote(room, candidates) {
  const g = room.g;
  g.votes = {};
  g.candidates = candidates || g.order.slice();
  g.revote = !!candidates;
  ctx.sys(room, g.revote ? `동점입니다. ${g.candidates.map((p) => nm(room, p)).join(', ')} 중에서 다시 투표하세요.` : '투표 시간입니다. 라이어라고 생각하는 사람을 고르세요.');
  P.setPhase(room, g.revote ? 'revote' : 'vote', VOTE_SEC, () => tally(room));
}

function voters(room) {
  const g = room.g;
  // 후보가 한 명뿐이면 그 사람은 투표하지 않는다 (자기 자신은 못 고르므로)
  return g.order.filter((p) => g.candidates.some((c) => c !== p));
}

function tally(room) {
  const g = room.g;
  const counts = new Map(g.candidates.map((p) => [p, 0]));
  for (const [voter, target] of Object.entries(g.votes)) {
    if (g.order.includes(voter) && counts.has(target)) counts.set(target, counts.get(target) + 1);
  }
  g.voteCounts = [...counts.entries()].map(([p, n]) => ({ name: nm(room, p), count: n })).sort((a, b) => b.count - a.count);
  const max = Math.max(0, ...counts.values());
  const leaders = [...counts.entries()].filter(([, n]) => n === max && n > 0).map(([p]) => p);
  if (leaders.length === 1) return accuse(room, leaders[0]);
  if (leaders.length > 1 && !g.revote) return startVote(room, leaders);
  return endRound(room, 'liar', max === 0 ? '아무도 투표하지 않아 라이어를 찾지 못했습니다.' : '다시 투표해도 동점이라 라이어를 찾지 못했습니다.');
}

function accuse(room, cid) {
  const g = room.g;
  g.accused = cid;
  if (cid !== g.liar) {
    return endRound(room, 'liar', `${nm(room, cid)}님은 라이어가 아니었습니다!`);
  }
  ctx.sys(room, `${nm(room, cid)}님이 라이어로 지목됐습니다. 라이어는 제시어를 맞히면 역전승!`);
  P.setPhase(room, 'guess', GUESS_SEC, () => endRound(room, 'citizens', '라이어가 시간 안에 제시어를 맞히지 못했습니다.'));
}

// winner: 'citizens' | 'liar' | 'liarGuess' | 'void'
function endRound(room, winner, reason) {
  const g = room.g;
  if (winner === 'citizens') {
    for (const p of g.order) if (p !== g.liar) g.scores[p] += 1;
  } else if (winner === 'liar' && g.order.includes(g.liar)) {
    g.scores[g.liar] += 3;
  } else if (winner === 'liarGuess' && g.order.includes(g.liar)) {
    g.scores[g.liar] += 2;
  }
  const label = { citizens: '시민 승리', liar: '라이어 승리', liarGuess: '라이어 역전승', void: '라운드 무효' }[winner];
  g.result = {
    winner, label, reason,
    liar: nm(room, g.liar),
    word: g.word,
    liarWord: g.liarWord,
    accused: g.accused ? nm(room, g.accused) : null,
    guess: g.guess,
  };
  ctx.sys(room, `${label} - ${reason} (라이어: ${g.result.liar}, 제시어: ${g.word})`);
  P.setPhase(room, 'reveal', REVEAL_SEC, () => startRound(room));
}

// ---------- 모듈 인터페이스 ----------

module.exports = {
  id: 'liar',
  name: '라이어 게임',
  desc: '한 명만 제시어를 모른다. 설명을 듣고 라이어를 찾아라',
  minPlayers: MIN,
  maxPlayers: MAX,
  partyGame: true,
  settings: SETTINGS,

  init(c) { ctx = c; },

  defaultTitle(c) { return `${c.name}님의 라이어 게임`; },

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
    if (P.removeFromOrder(room, cid, MIN)) return;
    if (g.phase === 'reveal') return;
    if (cid === g.liar) {
      g.order = g.order.filter((p) => p !== cid);
      return endRound(room, 'void', '라이어가 나가서 이번 라운드는 무효입니다.');
    }
    // 설명 순서에서 빼기
    const i = g.speakOrder.indexOf(cid);
    if (i >= 0) {
      const wasCurrent = g.phase === 'describe' && i === g.turnIdx;
      g.speakOrder.splice(i, 1);
      if (i < g.turnIdx) g.turnIdx--;
      if (wasCurrent) nextSpeakerOrDiscuss(room);
    }
    // 투표에서 빼기
    if (g.phase === 'vote' || g.phase === 'revote') {
      delete g.votes[cid];
      for (const [v, t] of Object.entries(g.votes)) if (t === cid) delete g.votes[v];
      g.candidates = g.candidates.filter((p) => p !== cid);
      if (voters(room).every((p) => g.votes[p])) tally(room);
    }
  },

  dispose(room) { P.clearPhase(room); P.clearLater(room); },

  isPlaying(room) { return room.status === 'playing'; },

  start(room) {
    P.newGame(room, { round: 0 });
    ctx.sys(room, `라이어 게임 시작! 참가자 ${room.g.order.length}명, ${room.settings.rounds}라운드`);
    startRound(room);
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
    const base = { settings: s };
    if (!g) return Object.assign(base, { phase: 'lobby', scoreboard: [] });
    const inGame = P.inGame(room, cid);
    let myWord = null, iAmLiar = false;
    if (inGame && g.word) {
      if (cid === g.liar && s.mode !== 'fool') iAmLiar = true;
      else myWord = cid === g.liar ? g.liarWord : g.word;
    }
    const voting = g.phase === 'vote' || g.phase === 'revote';
    const cur = g.phase === 'describe' ? speaker(room) : null;
    return Object.assign(base, {
      phase: g.phase,
      round: g.round,
      rounds: s.rounds,
      category: g.category || null,
      inGame,
      myWord,
      iAmLiar,
      speaker: cur ? nm(room, cur) : null,
      isSpeaker: !!cur && cur === cid,
      lap: g.lap,
      laps: s.laps,
      speakOrder: (g.speakOrder || []).map((p, i) => ({
        name: nm(room, p), me: p === cid, current: p === cur,
        done: g.phase !== 'describe' ? true : (i < g.turnIdx),
      })),
      descriptions: (g.descriptions || []).map((d) => ({ name: nm(room, d.cid), text: d.text, lap: d.lap, me: d.cid === cid })),
      candidates: voting ? g.candidates.map((p, i) => ({ idx: i, name: nm(room, p), me: p === cid })) : [],
      canVote: voting && inGame && voters(room).includes(cid),
      myVote: voting && g.votes[cid] ? g.candidates.indexOf(g.votes[cid]) : -1,
      votedNames: voting ? Object.keys(g.votes).filter((p) => g.order.includes(p)).map((p) => nm(room, p)) : [],
      voterCount: voting ? voters(room).length : 0,
      revote: !!g.revote,
      voteCounts: g.voteCounts,
      accused: g.accused ? nm(room, g.accused) : null,
      canGuess: g.phase === 'guess' && cid === g.liar,
      result: g.phase === 'reveal' || g.phase === 'final' ? g.result : null,
      scoreboard: P.scoreboard(room, cid),
    });
  },

  actions: {
    describe(room, c, d) {
      const g = room.g;
      if (room.status !== 'playing' || g.phase !== 'describe') ctx.fail('지금은 설명 차례가 아닙니다.');
      if (speaker(room) !== c.cid) ctx.fail('내 차례가 아닙니다.');
      const text = ctx.clip(d.text, 60);
      if (room.settings.describe === 'chat' && !text) ctx.fail('설명을 입력하세요.');
      recordDescription(room, c.cid, text, false);
    },

    skipDiscuss(room, c) {
      if (room.host !== c.cid) ctx.fail('방장만 토론을 끝낼 수 있습니다.');
      if (room.status !== 'playing' || room.g.phase !== 'discuss') ctx.fail('토론 중이 아닙니다.');
      startVote(room, null);
    },

    vote(room, c, d) {
      const g = room.g;
      if (room.status !== 'playing' || (g.phase !== 'vote' && g.phase !== 'revote')) ctx.fail('투표 시간이 아닙니다.');
      if (!voters(room).includes(c.cid)) ctx.fail('투표할 수 없습니다.');
      const target = g.candidates[Number(d.idx)];
      if (!target) ctx.fail('잘못된 선택입니다.');
      if (target === c.cid) ctx.fail('자기 자신은 고를 수 없습니다.');
      g.votes[c.cid] = target;
      if (voters(room).every((p) => g.votes[p])) tally(room);
    },

    guess(room, c, d) {
      const g = room.g;
      if (room.status !== 'playing' || g.phase !== 'guess' || c.cid !== g.liar) ctx.fail('지금은 정답을 말할 수 없습니다.');
      const text = ctx.clip(d.text, 30);
      if (!text) ctx.fail('제시어를 입력하세요.');
      g.guess = text;
      if (P.normalize(text) === P.normalize(g.word)) endRound(room, 'liarGuess', `라이어가 제시어 "${g.word}"를 맞혔습니다!`);
      else endRound(room, 'citizens', `라이어가 "${text}"라고 답했지만 틀렸습니다.`);
    },

    next(room, c) {
      if (room.host !== c.cid) ctx.fail('방장만 넘길 수 있습니다.');
      if (room.status !== 'playing' || room.g.phase !== 'reveal') ctx.fail('지금은 넘길 수 없습니다.');
      startRound(room);
    },
  },
};
