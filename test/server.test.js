'use strict';
// 실제 서버를 띄워 두 사람이 방을 만들고 대국하는 흐름을 확인한다. 실행: npm test
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 38000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let server;

function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }

// SSE로 상태를 받아두는 가짜 브라우저
function makeClient(name) {
  const cid = 'test' + Math.random().toString(16).slice(2, 14);
  const c = { cid, name, last: null, ctrl: new AbortController() };
  (async () => {
    const res = await fetch(`${BASE}/events?cid=${cid}&name=${encodeURIComponent(name)}`, { signal: c.ctrl.signal });
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data: '));
          if (line) c.last = JSON.parse(line.slice(6));
        }
      }
    } catch (e) { /* 연결 종료 */ }
  })();
  c.api = async (action, data) => {
    const r = await fetch(`${BASE}/api/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid, ...data }),
    });
    const j = await r.json();
    await wait(60);
    return j;
  };
  return c;
}

test.before(async () => {
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE + '/'); return; } catch (e) { await wait(100); }
  }
  throw new Error('서버가 뜨지 않음');
});
test.after(() => { server.kill(); });

test('방 만들기 → 입장 → 금수 거부 → 오목 승리 → 재대결 흑백 교대', async () => {
  const A = makeClient('에이');
  const B = makeClient('비');
  await wait(200);

  let j = await A.api('createRoom', { title: '점심 내기', rules: { black33: true, black44: false }, colorMode: 'hostBlack', timeLimit: 0 });
  assert.ok(j.ok);
  const room = B.last.rooms.find((r) => r.title === '점심 내기');
  assert.ok(room, 'B의 방 목록에 보여야 함');
  assert.strictEqual(room.rules.black33, true);
  assert.strictEqual(room.rules.black44, false, '체크 해제한 규칙이 그대로 보여야 함');
  assert.strictEqual(room.rules.blackOverline, true, '보내지 않은 규칙은 공식룰 기본값');
  assert.strictEqual(room.joinable, true);

  j = await B.api('joinRoom', { roomId: room.id, as: 'player' });
  assert.ok(j.ok);
  assert.strictEqual(A.last.room.status, 'playing');
  assert.strictEqual(A.last.room.myColor, 1, '방장이 흑');
  assert.strictEqual(B.last.room.myColor, 2);

  // 순서 위반
  j = await B.api('move', { x: 0, y: 0 });
  assert.strictEqual(j.ok, false);

  // 흑 삼삼 만들기: 흑 (6,7)(7,7)(8,5)(8,6) 후 (8,7)은 금수
  const blackMoves = [[6, 7], [7, 7], [8, 5], [8, 6]];
  const whiteMoves = [[0, 0], [0, 2], [0, 4], [0, 6]];
  for (let i = 0; i < 4; i++) {
    assert.ok((await A.api('move', { x: blackMoves[i][0], y: blackMoves[i][1] })).ok);
    assert.ok((await B.api('move', { x: whiteMoves[i][0], y: whiteMoves[i][1] })).ok);
  }
  j = await A.api('move', { x: 8, y: 7 });
  assert.strictEqual(j.ok, false);
  assert.match(j.error, /삼삼/);

  // 흑이 가로 5목 완성: (5,7) (4,7)... 현재 6,7 / 7,7 있음 → 8,7은 금수이므로 5,7 4,7 3,7
  assert.ok((await A.api('move', { x: 5, y: 7 })).ok);
  assert.ok((await B.api('move', { x: 0, y: 8 })).ok);
  assert.ok((await A.api('move', { x: 4, y: 7 })).ok);
  assert.ok((await B.api('move', { x: 0, y: 10 })).ok);
  assert.ok((await A.api('move', { x: 3, y: 7 })).ok);
  assert.strictEqual(A.last.room.status, 'ended');
  assert.strictEqual(A.last.room.winner, 1);
  assert.strictEqual(A.last.room.winLine.length, 5);

  // 재대결: 둘 다 눌러야 시작, 흑백 교대
  await A.api('rematch');
  assert.strictEqual(A.last.room.status, 'ended');
  await B.api('rematch');
  assert.strictEqual(A.last.room.status, 'playing');
  assert.strictEqual(B.last.room.myColor, 1, '재대결은 흑백 교대');

  // 대국 중 나가면 상대 승리, 방은 남은 사람이 방장
  await B.api('leaveRoom');
  assert.strictEqual(A.last.room.status, 'ended');
  assert.strictEqual(A.last.room.winner, 2);
  assert.ok(A.last.room.players[0].host);
  assert.strictEqual(B.last.room, null);
  assert.strictEqual(B.last.rooms[0].joinable, true);

  A.ctrl.abort(); B.ctrl.abort();
});

test('관전자는 둘 수 없고, 꽉 찬 방에는 참가할 수 없음', async () => {
  const A = makeClient('가'); const B = makeClient('나'); const C = makeClient('다');
  await wait(200);
  await A.api('createRoom', { title: '관전 테스트' });
  const id = C.last.rooms.find((r) => r.title === '관전 테스트').id;
  await B.api('joinRoom', { roomId: id, as: 'player' });
  let j = await C.api('joinRoom', { roomId: id, as: 'player' });
  assert.strictEqual(j.ok, false);
  j = await C.api('joinRoom', { roomId: id, as: 'spectator' });
  assert.ok(j.ok);
  assert.strictEqual(C.last.room.role, 'spectator');
  j = await C.api('move', { x: 7, y: 7 });
  assert.strictEqual(j.ok, false);
  A.ctrl.abort(); B.ctrl.abort(); C.ctrl.abort();
});

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(50); }
  return false;
}
const stoneCount = (room) => [...room.board].filter((v) => v !== '0').length;

test('AI 대전: AI가 응수하고, 무르기로 내 수와 AI 수가 함께 되돌아감', async () => {
  const A = makeClient('사람'); const S = makeClient('구경꾼');
  await wait(200);
  let j = await A.api('createRoom', { mode: 'ai', aiLevel: 2, colorMode: 'hostBlack', title: 'AI 연습' });
  assert.ok(j.ok);
  let r = A.last.room;
  assert.strictEqual(r.mode, 'ai');
  assert.strictEqual(r.status, 'playing', 'AI 대전은 바로 시작');
  assert.strictEqual(r.myColor, 1);
  assert.strictEqual(r.players.length, 2);
  assert.ok(r.players.some((p) => p.ai && p.name.includes('초급')));
  assert.strictEqual(r.canUndo, false, '아직 둔 수가 없으면 무르기 불가');

  // 다른 사람은 관전만
  const summary = S.last.rooms.find((x) => x.title === 'AI 연습');
  assert.strictEqual(summary.joinable, false);
  assert.strictEqual((await S.api('joinRoom', { roomId: summary.id, as: 'player' })).ok, false);
  assert.ok((await S.api('joinRoom', { roomId: summary.id, as: 'spectator' })).ok);
  assert.strictEqual((await S.api('undo')).ok, false, '관전자는 무르기 불가');

  assert.ok((await A.api('move', { x: 7, y: 7 })).ok);
  assert.ok(A.last.room.aiThinking || stoneCount(A.last.room) === 2);
  assert.strictEqual((await A.api('move', { x: 8, y: 8 })).ok, false, 'AI 차례에는 둘 수 없음');
  assert.ok(await until(() => stoneCount(A.last.room) === 2 && A.last.room.turn === 1), 'AI가 한 수 둬야 함');
  assert.strictEqual(A.last.room.aiThinking, false);
  assert.ok(A.last.room.canUndo);

  assert.ok((await A.api('undo')).ok);
  r = A.last.room;
  assert.strictEqual(stoneCount(r), 0, '내 수 + AI 수가 같이 지워짐');
  assert.strictEqual(r.turn, 1);
  assert.strictEqual(r.undoCount, 1);

  // 두자마자 무르면(AI 생각 중) 내 수만 지워지고 AI 응답은 버려짐
  assert.ok((await A.api('move', { x: 7, y: 7 })).ok);
  assert.ok((await A.api('undo')).ok);
  await wait(1200);
  assert.strictEqual(stoneCount(A.last.room), 0, '취소된 AI 응답은 반영되지 않음');
  assert.strictEqual(A.last.room.turn, 1);

  // 기권 후 다시 하기: 흑백 교대 → AI가 흑으로 먼저 둠
  assert.ok((await A.api('resign')).ok);
  assert.strictEqual(A.last.room.status, 'ended');
  assert.ok((await A.api('rematch')).ok);
  assert.strictEqual(A.last.room.myColor, 2);
  assert.ok(await until(() => stoneCount(A.last.room) === 1 && A.last.room.turn === 2), 'AI가 흑으로 첫 수');

  await A.api('leaveRoom');
  assert.ok(!S.last.rooms.some((x) => x.title === 'AI 연습'), '사람이 나가면 방이 없어짐');
  assert.strictEqual(S.last.room, null);
  A.ctrl.abort(); S.ctrl.abort();
});

test('사람 대전에서는 무르기 불가', async () => {
  const A = makeClient('갑'); const B = makeClient('을');
  await wait(200);
  await A.api('createRoom', { title: '무르기 금지' });
  await B.api('joinRoom', { roomId: B.last.rooms.find((r) => r.title === '무르기 금지').id, as: 'player' });
  const black = A.last.room.myColor === 1 ? A : B;
  await black.api('move', { x: 7, y: 7 });
  const j = await black.api('undo');
  assert.strictEqual(j.ok, false);
  A.ctrl.abort(); B.ctrl.abort();
});

test('자동 업데이트용 상태 확인은 서버 PC에서만', async () => {
  const r = await fetch(BASE + '/internal/status');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.ok('playing' in j);
});
