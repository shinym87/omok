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

test('자동 업데이트용 상태 확인은 서버 PC에서만', async () => {
  const r = await fetch(BASE + '/internal/status');
  assert.strictEqual(r.status, 200);
  const j = await r.json();
  assert.ok('playing' in j);
});
