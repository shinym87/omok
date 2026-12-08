'use strict';
// 특정 IP 공지 팝업. 실행: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { wait, until, startServer, makeClient } = require('./helpers.js');

function setup(notBefore) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-'));
  const file = path.join(dir, 'notices.json');
  fs.writeFileSync(file, JSON.stringify({ notices: [
    { id: 'n1', ip: '127.0.0.1', notBefore, title: '알림', message: '테스트 공지', lockSec: 60 },
    { id: 'n2', ip: '10.9.9.9', title: '다른 사람', message: '안 보여야 함', lockSec: 60 },
  ] }));
  return { NOTICES_FILE: file, NOTICES_STATE: path.join(dir, 'state', 'shown.json'), dir };
}
const notices = (c) => c.events.filter((e) => e.ev === 'notice');

test('시간이 된 뒤 해당 IP에 한 번 띄우고, 잠금 시간 안에 다시 접속하면 남은 시간만큼, 기록은 파일에 남음', async () => {
  const env = setup('2000-01-01T00:00:00+09:00');
  const srv = await startServer(env);
  try {
    const A = makeClient(srv.base, '대상');
    assert.ok(await until(() => notices(A).length === 1, 3000));
    const n = notices(A)[0].data;
    assert.strictEqual(n.message, '테스트 공지');
    assert.ok(n.lockMs > 55000 && n.lockMs <= 60000);
    await wait(700);
    assert.strictEqual(notices(A).length, 1, '같은 연결에는 한 번만');
    // 새로고침(다시 접속): 남은 시간만큼 다시
    const B = makeClient(srv.base, '대상2');
    assert.ok(await until(() => notices(B).length === 1, 3000));
    assert.ok(notices(B)[0].data.lockMs < n.lockMs);
    const st = JSON.parse(fs.readFileSync(env.NOTICES_STATE, 'utf8'));
    assert.ok(st.n1, '띄운 기록 저장');
    A.close(); B.close();
  } finally { srv.proc.kill(); }

  // 서버를 다시 켜도 기록이 남아 있고, 잠금이 끝났으면 다시 안 뜸
  const st = JSON.parse(fs.readFileSync(env.NOTICES_STATE, 'utf8'));
  st.n1 = Date.now() - 120000;
  fs.writeFileSync(env.NOTICES_STATE, JSON.stringify(st));
  const srv2 = await startServer(env);
  try {
    const C = makeClient(srv2.base, '다음날');
    await wait(1200);
    assert.strictEqual(notices(C).length, 0, '한 번 다 본 뒤에는 다시 안 뜸');
    C.close();
  } finally { srv2.proc.kill(); }
});

test('정한 시각 전에는 띄우지 않음', async () => {
  const env = setup('2999-01-01T06:00:00+09:00');
  const srv = await startServer(env);
  try {
    const A = makeClient(srv.base, '아직');
    await wait(1200);
    assert.strictEqual(notices(A).length, 0);
    A.close();
  } finally { srv.proc.kill(); }
});
