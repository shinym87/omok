'use strict';
// 혼자 하기 모드 확인. 실행: npm test
const test = require('node:test');
const assert = require('node:assert');
const { wait, until, startServer, makeClient } = require('./helpers.js');
const liar = require('../games/liar.js');

test('라이어 봇: 설명 관련도 판단', () => {
  const { oddness } = liar._test;
  assert.strictEqual(oddness('빨갛고 얼큰한 국물', '김치찌개', '음식'), 0, '미리 써둔 설명은 관련 있음');
  assert.ok(oddness('국물이 칼칼해요', '김치찌개', '음식') < 0.3, '키워드가 있으면 관련 있음');
  assert.ok(oddness('자주 먹는 편이에요', '김치찌개', '음식') > 0.7, '애매한 말은 의심');
  assert.ok(oddness('하늘을 날아요', '김치찌개', '음식') > 0.7, '관련 없는 말은 의심');
  assert.ok(oddness('(시간 초과)', '김치찌개', '음식') > 0.8);
});

test('라이어 봇: 들은 설명으로 제시어 추측', () => {
  const { botGuessFor } = liar._test;
  assert.strictEqual(botGuessFor('동물', ['목이 아주 길다', '점박이 무늬가 있다']), '기린');
  assert.strictEqual(botGuessFor('음식', ['복날에 먹는다', '인삼이 들어간다']), '삼계탕');
});

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv.proc.kill());
const room = (c) => c.last && c.last.room;

test('라이어 혼자 하기: 바로 시작, 봇이 설명·투표, 라운드 결과', async () => {
  const A = makeClient(srv.base, '혼자');
  const S = makeClient(srv.base, '구경');
  await wait(250);
  assert.ok((await A.api('createRoom', { game: 'liar', settings: { play: 'solo', bots: 3, rounds: 3 } })).ok);
  const r0 = room(A);
  assert.strictEqual(r0.status, 'playing', '혼자 하기는 바로 시작');
  assert.strictEqual(r0.speakOrder.length, 4, '나 + 봇 3명');
  assert.strictEqual(r0.speakOrder.filter((p) => p.bot).length, 3);
  assert.ok(r0.settingsList.some((x) => x.label === '봇 수'));
  const summary = S.last.rooms.find((x) => x.id === r0.id);
  assert.strictEqual(summary.joinable, false);
  assert.strictEqual((await S.api('joinRoom', { roomId: r0.id, as: 'player' })).ok, false, '다른 사람은 관전만');

  // 설명 단계: 봇은 알아서, 내 차례엔 내가
  const ok = await until(() => {
    const r = room(A);
    if (r.phase !== 'describe') return true;
    if (r.isSpeaker && !A._sent) {
      A._sent = true;
      A.api('describe', { text: r.iAmLiar ? '자주 먹는 편이에요' : '맛있어요' }).then(() => { A._sent = false; });
    }
    return false;
  }, 25000);
  assert.ok(ok, '설명이 끝나야 함');
  const descs = room(A).descriptions;
  assert.strictEqual(descs.length, 4);
  assert.ok(descs.filter((d) => !d.me).every((d) => d.text && !d.text.startsWith('(')), '봇이 설명함');

  // 토론 건너뛰고 투표
  assert.ok((await A.api('skipDiscuss')).ok);
  // 내 투표 (동점이면 재투표에서도 다시 투표)
  assert.ok(await until(() => {
    const r = room(A);
    if ((r.phase === 'vote' || r.phase === 'revote') && r.canVote && r.myVote < 0 && !A._voting) {
      const c = r.candidates.find((x) => !x.me);
      A._voting = true;
      A.api('vote', { idx: c.idx }).then(() => { A._voting = false; });
    }
    return ['guess', 'reveal'].includes(r.phase);
  }, 15000), '봇도 투표해서 결과로');
  if (room(A).phase === 'guess' && room(A).canGuess) await A.api('guess', { text: '모름' });
  assert.ok(await until(() => room(A).phase === 'reveal', 8000));
  const res = room(A).result;
  assert.ok(['citizens', 'liar', 'liarGuess'].includes(res.winner));
  assert.ok(room(A).voteCounts.reduce((a, v) => a + v.count, 0) >= 3, '봇들도 투표함');
  assert.strictEqual(room(A).scoreboard.length, 4);

  // 사람이 나가면 방이 없어짐
  await A.api('leaveRoom');
  assert.ok(!S.last.rooms.some((x) => x.id === r0.id));
  A.close(); S.close();
});

test('캐치마인드 혼자 하기: 그림 데이터가 없으면 안내', async () => {
  const s0 = await startServer({ CATCHMIND_DRAWINGS: '/nonexistent/drawings.json' });
  try {
    const A = makeClient(s0.base, '데이터없음');
    await wait(200);
    const j = await A.api('createRoom', { game: 'catchmind', settings: { play: 'solo' } });
    assert.strictEqual(j.ok, false);
    assert.match(j.error, /그림 데이터/);
    A.close();
  } finally {
    s0.proc.kill();
  }
});

test('캐치마인드 혼자 하기: 저장소의 그림 데이터가 올바른 형식', () => {
  const data = require('../data/catchmind-drawings.json');
  const map = require('../data/quickdraw-map.json').items;
  assert.ok(data.items.length >= 150);
  for (const it of data.items) {
    assert.ok(map.some((m) => m.ko === it.word && m.cat === it.cat), `대응표에 있는 제시어: ${it.word}`);
    assert.ok(it.drawings.length >= 1);
    for (const dr of it.drawings) for (const s of dr) {
      assert.ok(s.length >= 2 && s.length % 2 === 0);
      assert.ok(s.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));
    }
  }
});

test('캐치마인드 혼자 하기: AI가 그림을 다시 그리고, 맞히면 점수, 넘기기, 게임 끝', async () => {
  const path = require('node:path');
  const s2 = await startServer({ CATCHMIND_DRAWINGS: path.join(__dirname, 'fixtures', 'drawings.json') });
  try {
    const A = makeClient(s2.base, '그림맞히기');
    const S = makeClient(s2.base, '구경꾼');
    await wait(250);
    assert.ok((await A.api('createRoom', { game: 'catchmind', settings: { play: 'solo', drawSec: 60, soloRounds: 10 } })).ok);
    let r = room(A);
    assert.strictEqual(r.status, 'playing');
    assert.strictEqual(r.phase, 'draw');
    assert.strictEqual(r.solo, true);
    assert.strictEqual(r.drawer, 'AI');
    assert.strictEqual(r.isDrawer, false);
    assert.strictEqual(r.word, null, '정답은 안 보임');
    assert.strictEqual(r.q, 1);
    assert.strictEqual((await A.api('draw', { op: { t: 'line', c: 0, w: 1, pts: [1, 1] } })).ok, false, '사람은 그릴 수 없음');
    assert.strictEqual((await S.api('joinRoom', { roomId: r.id, as: 'player' })).ok, false, '다른 사람은 관전만');

    // AI 그림이 이벤트로 조금씩 온다
    assert.ok(await until(() => A.events.filter((e) => e.ev === 'draw').length >= 3, 5000), '그림 이벤트');
    const st = await A.api('strokes');
    assert.ok(st.data.strokes.length >= 1);
    assert.ok(st.data.strokes[0].pts.every((v) => v >= 0 && v <= 1000), '캔버스 좌표로 변환');

    // 오답 → 정답
    await A.api('chat', { text: '전혀아님' });
    assert.strictEqual(room(A).phase, 'draw');
    const answer = ['해', '고양이', '집'];
    for (const w of answer) {
      if (room(A).phase !== 'draw') break;
      await A.api('chat', { text: w });
    }
    r = room(A);
    assert.strictEqual(r.phase, 'reveal');
    assert.ok(r.result.points >= 2 && r.result.points <= 10);
    assert.strictEqual(r.soloCorrect, 1);
    assert.ok(r.soloScore >= 2);
    assert.ok(r.word, '공개 단계에서는 정답이 보임');
    // 공개 단계에서는 그림이 끝까지 그려져 있다
    const full = await A.api('strokes');
    assert.ok(full.data.strokes.length >= 2);

    // 다음 문제 → 넘기기를 반복하면 10문제 뒤 끝
    for (let i = 0; i < 9; i++) {
      assert.ok((await A.api('next')).ok);
      assert.strictEqual(room(A).phase, 'draw');
      assert.ok((await A.api('skip')).ok);
      assert.strictEqual(room(A).phase, 'reveal');
      assert.strictEqual(room(A).result.why, '넘김');
    }
    assert.ok((await A.api('next')).ok);
    assert.strictEqual(room(A).status, 'ended');
    assert.strictEqual(room(A).soloCorrect, 1);
    // 한 판 더
    assert.ok((await A.api('start')).ok);
    assert.strictEqual(room(A).q, 1);
    A.close(); S.close();
  } finally {
    s2.proc.kill();
  }
});
