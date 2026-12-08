'use strict';
// 라이어 게임, 캐치마인드 서버 흐름 확인. 실행: npm test
const test = require('node:test');
const assert = require('node:assert');
const { wait, until, startServer, makeClient } = require('./helpers.js');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(() => srv.proc.kill());

const room = (c) => c.last && c.last.room;
const chatTexts = (c) => room(c).chat.map((m) => m.text);

async function makeRoom(game, names, settings) {
  const cs = names.map((n) => makeClient(srv.base, n));
  await wait(250);
  const [host, ...rest] = cs;
  const title = `${game}-${Math.random().toString(16).slice(2, 6)}`;
  const j = await host.api('createRoom', { game, title, settings });
  assert.ok(j.ok, j.error);
  const id = room(host).id;
  for (const c of rest) assert.ok((await c.api('joinRoom', { roomId: id, as: 'player' })).ok);
  return cs;
}

test('라이어 게임: 시작 조건, 제시어 배분, 설명 순서, 투표, 정답 맞히기, 점수', async () => {
  const cs = await makeRoom('liar', ['가', '나', '다'], { rounds: 3, describe: 'chat', mode: 'normal' });
  const [A, B, C] = cs;
  const summary = A.last.rooms.find((r) => r.id === room(A).id);
  assert.strictEqual(summary.game, 'liar');
  assert.ok(summary.settingsList.some((s) => s.label === '라운드 수' && s.value === '3라운드'));

  assert.strictEqual((await B.api('start')).ok, false, '방장만 시작');
  assert.ok((await A.api('start')).ok);
  assert.strictEqual(room(A).status, 'playing');
  assert.strictEqual(room(A).phase, 'describe');

  // 라이어 1명, 나머지는 같은 제시어
  const liars = cs.filter((c) => room(c).iAmLiar);
  const citizens = cs.filter((c) => !room(c).iAmLiar);
  assert.strictEqual(liars.length, 1);
  assert.strictEqual(liars[0].last.room.myWord, null);
  assert.strictEqual(new Set(citizens.map((c) => room(c).myWord)).size, 1);
  const word = room(citizens[0]).myWord;
  const liar = liars[0];

  // 차례가 아닌 사람은 설명 불가
  const notSpeaker = cs.find((c) => !room(c).isSpeaker);
  assert.strictEqual((await notSpeaker.api('describe', { text: '아무말' })).ok, false);
  // 순서대로 설명
  for (let i = 0; i < 3; i++) {
    const sp = cs.find((c) => room(c).isSpeaker);
    assert.ok(sp, '설명할 사람이 있어야 함');
    assert.ok((await sp.api('describe', { text: `설명${i}` })).ok);
  }
  assert.strictEqual(room(A).phase, 'discuss');
  assert.strictEqual(room(A).descriptions.length, 3);

  assert.strictEqual((await B.api('skipDiscuss')).ok, false, '방장만 토론 종료');
  assert.ok((await A.api('skipDiscuss')).ok);
  assert.strictEqual(room(A).phase, 'vote');

  // 모두 라이어에게 투표 (라이어는 아무 시민에게)
  const liarName = liar.name;
  for (const c of cs) {
    const cands = room(c).candidates;
    const target = c === liar ? cands.find((x) => !x.me) : cands.find((x) => x.name === liarName);
    assert.strictEqual((await c.api('vote', { idx: cands.find((x) => x.me).idx })).ok, false, '자기 자신은 못 고름');
    assert.ok((await c.api('vote', { idx: target.idx })).ok);
  }
  assert.strictEqual(room(A).phase, 'guess');
  assert.ok(room(liar).canGuess);
  assert.strictEqual((await citizens[0].api('guess', { text: word })).ok, false, '시민은 정답 입력 불가');
  assert.ok((await liar.api('guess', { text: '틀린답' })).ok);
  assert.strictEqual(room(A).phase, 'reveal');
  assert.strictEqual(room(A).result.winner, 'citizens');
  assert.strictEqual(room(A).result.word, word);
  for (const c of citizens) assert.strictEqual(room(c).scoreboard.find((r) => r.me).score, 1);
  assert.strictEqual(room(liar).scoreboard.find((r) => r.me).score, 0);

  // 다음 라운드 → 시민을 지목하면 라이어 +3
  assert.ok((await A.api('next')).ok);
  assert.strictEqual(room(A).round, 2);
  const liar2 = cs.find((c) => room(c).iAmLiar);
  for (let i = 0; i < 3; i++) await cs.find((c) => room(c).isSpeaker).api('describe', { text: 'x' });
  await A.api('skipDiscuss');
  const victim = cs.find((c) => c !== liar2);
  for (const c of cs) {
    const cands = room(c).candidates;
    const target = c === victim ? cands.find((x) => !x.me && x.name !== liar2.name) : cands.find((x) => x.name === victim.name);
    await c.api('vote', { idx: target.idx });
  }
  assert.strictEqual(room(A).result.winner, 'liar');
  const liar2Score = room(liar2).scoreboard.find((r) => r.me).score;
  assert.ok(liar2Score >= 3);

  // 관전자는 제시어를 볼 수 없음
  const S = makeClient(srv.base, '구경');
  await wait(200);
  await S.api('joinRoom', { roomId: room(A).id, as: 'spectator' });
  await A.api('next');
  assert.strictEqual(room(S).myWord, null);
  assert.strictEqual(room(S).iAmLiar, false);

  // 판 도중 나가서 3명 미만이 되면 게임 종료
  await B.api('leaveRoom');
  assert.strictEqual(room(A).status, 'ended');
  assert.strictEqual(room(A).phase, 'final');
  // 한 판 더는 3명 이상이어야
  assert.strictEqual((await A.api('start')).ok, false);
  for (const c of [...cs, S]) c.close();
});

test('라이어 게임: 동점이면 재투표, 그래도 동점이면 라이어 승리', async () => {
  const cs = await makeRoom('liar', ['일', '이', '삼', '사'], { rounds: 3 });
  const [A] = cs;
  await A.api('start');
  for (let i = 0; i < 4; i++) await cs.find((c) => room(c).isSpeaker).api('describe', { text: 'x' });
  await A.api('skipDiscuss');
  // 2:2 동점 만들기: 0,1 → 2번, 2,3 → 0번
  const names = cs.map((c) => c.name);
  const votePlan = [names[2], names[2], names[0], names[0]];
  for (let i = 0; i < 4; i++) {
    const cands = room(cs[i]).candidates;
    await cs[i].api('vote', { idx: cands.find((x) => x.name === votePlan[i]).idx });
  }
  assert.strictEqual(room(A).phase, 'revote');
  assert.strictEqual(room(A).candidates.length, 2);
  // 재투표도 동점
  for (let i = 0; i < 4; i++) {
    const cands = room(cs[i]).candidates;
    const t = cands.find((x) => !x.me && (i % 2 === 0 ? x.name === names[0] || x.name === names[2] : true));
    const pickName = i < 2 ? (cs[i].name === names[2] ? names[0] : names[2]) : (cs[i].name === names[0] ? names[2] : names[0]);
    await cs[i].api('vote', { idx: (cands.find((x) => x.name === pickName) || t).idx });
  }
  assert.strictEqual(room(A).phase, 'reveal');
  assert.strictEqual(room(A).result.winner, 'liar');
  for (const c of cs) c.close();
});

test('캐치마인드: 제시어 고르기, 그림 전달, 정답·근접 판정, 정답자 채팅 가림, 점수, 판 끝', async () => {
  const cs = await makeRoom('catchmind', ['빨강', '파랑', '초록'], { laps: 1, drawSec: 60 });
  const [A] = cs;
  assert.strictEqual((await A.api('start')).ok, true);
  assert.strictEqual(room(A).phase, 'choose');
  const drawer = cs.find((c) => room(c).isDrawer);
  const others = cs.filter((c) => c !== drawer);
  assert.strictEqual(room(drawer).choices.length, 3);
  for (const o of others) assert.strictEqual(room(o).choices, null, '출제자만 제시어 후보를 봄');
  assert.strictEqual((await others[0].api('choose', { idx: 0 })).ok, false);
  const word = room(drawer).choices[1].word;
  assert.ok((await drawer.api('choose', { idx: 1 })).ok);
  assert.strictEqual(room(A).phase, 'draw');
  assert.strictEqual(room(drawer).word, word);
  for (const o of others) assert.strictEqual(room(o).word, null, '맞히기 전에는 정답이 안 보임');

  // 그림: 출제자만, 다른 사람에게 이벤트로 전달
  assert.strictEqual((await others[0].api('draw', { op: { t: 'line', c: 0, w: 1, pts: [1, 2, 3, 4] } })).ok, false);
  assert.ok((await drawer.api('draw', { op: { t: 'line', c: 2, w: 1, pts: [100, 100, 200, 200] } })).ok);
  assert.ok((await drawer.api('draw', { op: { t: 'more', pts: [300, 300] } })).ok);
  assert.ok(await until(() => others[0].events.filter((e) => e.ev === 'draw').length >= 2), '그림 이벤트 수신');
  const st = await others[1].api('strokes');
  assert.strictEqual(st.data.strokes.length, 1);
  assert.deepStrictEqual(st.data.strokes[0].pts, [100, 100, 200, 200, 300, 300]);
  assert.strictEqual(st.data.seq, 2);

  // 출제자는 정답을 채팅에 못 씀
  assert.strictEqual((await drawer.api('chat', { text: `정답은 ${word}` })).ok, false);
  // 오답은 모두에게 보임
  await others[0].api('chat', { text: '전혀아닌단어' });
  assert.ok(chatTexts(others[1]).includes('전혀아닌단어'));

  // 정답: 채팅에 단어가 안 보이고 "정답!" 안내, 10점
  await others[0].api('chat', { text: ` ${word} ` });
  assert.ok(!chatTexts(others[1]).some((t) => t.trim() === word), '정답 단어는 다른 사람 채팅에 안 보임');
  assert.ok(chatTexts(others[1]).some((t) => t.includes('정답!')));
  assert.strictEqual(room(others[0]).iSolved, true);
  assert.strictEqual(room(others[0]).word, word, '맞힌 사람은 정답을 봄');
  assert.strictEqual(room(others[0]).scoreboard.find((r) => r.me).score, 10);
  // 맞힌 사람의 채팅은 아직 못 맞힌 사람에게 안 보임
  await others[0].api('chat', { text: '맞힌사람끼리비밀' });
  assert.ok(!chatTexts(others[1]).includes('맞힌사람끼리비밀'));
  assert.ok(chatTexts(drawer).includes('맞힌사람끼리비밀'));

  // 두 번째 사람도 맞히면 모두 맞혀서 공개 단계로, 출제자 3점 × 2
  await others[1].api('chat', { text: word });
  assert.strictEqual(room(A).phase, 'reveal');
  assert.strictEqual(room(others[1]).scoreboard.find((r) => r.me).score, 8);
  assert.strictEqual(room(drawer).scoreboard.find((r) => r.me).score, 6);

  // 남은 두 차례를 넘기면 판 끝 (1바퀴)
  for (let t = 0; t < 2; t++) {
    assert.ok((await A.api('next')).ok);
    assert.strictEqual(room(A).phase, 'choose');
    const d = cs.find((c) => room(c).isDrawer);
    assert.notStrictEqual(d, undefined);
    await d.api('choose', { idx: 0 });
    // 아무도 못 맞힌 채로 출제자가 나가지 않고 공개로: 남은 두 명이 맞힘
    const w = room(d).word;
    for (const o of cs.filter((c) => c !== d)) await o.api('chat', { text: w });
    assert.strictEqual(room(A).phase, 'reveal');
  }
  assert.ok((await A.api('next')).ok);
  assert.strictEqual(room(A).status, 'ended');
  assert.strictEqual(room(A).phase, 'final');
  assert.strictEqual(room(A).scoreboard.length, 3);
  // 한 판 더
  assert.ok((await A.api('start')).ok);
  assert.strictEqual(room(A).phase, 'choose');
  for (const c of cs) c.close();
});

test('캐치마인드: 근접 오답 안내는 본인에게만, 출제자가 나가면 다음 차례', async () => {
  const cs = await makeRoom('catchmind', ['하나', '둘', '셋', '넷'], { laps: 1 });
  const [A] = cs;
  await A.api('start');
  let drawer = cs.find((c) => room(c).isDrawer);
  // 2글자 이상인 후보 고르기
  const idx = room(drawer).choices.findIndex((ch) => [...ch.word].length >= 2);
  await drawer.api('choose', { idx: Math.max(0, idx) });
  const word = room(drawer).word;
  const others = cs.filter((c) => c !== drawer);
  if ([...word].length >= 2) {
    const near = [...word];
    near[0] = near[0] === '가' ? '나' : '가';
    await others[0].api('chat', { text: near.join('') });
    assert.ok(room(others[0]).chat.some((m) => m.text.includes('거의 맞았어요')));
    assert.ok(!room(others[1]).chat.some((m) => m.text.includes('거의 맞았어요')));
  }
  // 출제자가 나가면 공개 단계 → 다음 출제자
  const drawerName = drawer.name;
  if (drawer === A) {
    await A.api('leaveRoom');
  } else {
    await drawer.api('leaveRoom');
  }
  const host = cs.find((c) => c !== drawer && room(c) && room(c).isHost);
  assert.ok(host);
  assert.strictEqual(room(host).phase, 'reveal');
  assert.strictEqual(room(host).result.why, '출제자가 나감');
  await host.api('next');
  const next = cs.find((c) => c !== drawer && room(c).isDrawer);
  assert.ok(next, '다음 출제자');
  assert.notStrictEqual(next.name, drawerName);
  for (const c of cs) c.close();
});

test('여럿이 하는 게임: 정원 초과는 관전으로, 게임 중 입장은 다음 판부터', async () => {
  const names = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
  const cs = await makeRoom('liar', names, {});
  const extra = makeClient(srv.base, 'a9');
  await wait(200);
  const id = room(cs[0]).id;
  assert.strictEqual((await extra.api('joinRoom', { roomId: id, as: 'player' })).ok, false, '8명 초과');
  assert.ok((await extra.api('joinRoom', { roomId: id, as: 'spectator' })).ok);
  await cs[7].api('leaveRoom');
  await cs[0].api('start');
  assert.strictEqual(room(cs[0]).status, 'playing');
  // 게임 중 빈자리로 참가하면 이번 판은 관전, 다음 판부터
  assert.ok((await extra.api('joinRoom', { roomId: id, as: 'player' })).ok);
  assert.strictEqual(room(extra).role, 'player');
  assert.strictEqual(room(extra).inGame, false);
  assert.strictEqual(room(extra).myWord, null);
  for (const c of [...cs, extra]) c.close();
});
