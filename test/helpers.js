'use strict';
// 테스트용: 서버 띄우기, SSE로 상태를 받는 가짜 브라우저
const { spawn } = require('node:child_process');
const path = require('node:path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await wait(40);
  }
  return false;
}

async function startServer(extraEnv) {
  const port = 39000 + Math.floor(Math.random() * 900);
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, ...(extraEnv || {}), PORT: String(port) }, stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { await fetch(base + '/'); return { proc, base }; } catch (e) { await wait(100); }
  }
  throw new Error('서버가 뜨지 않음');
}

function makeClient(base, name) {
  const cid = 'test' + Math.random().toString(16).slice(2, 14);
  const c = { cid, name, last: null, events: [], ctrl: new AbortController() };
  (async () => {
    const res = await fetch(`${base}/events?cid=${cid}&name=${encodeURIComponent(name)}`, { signal: c.ctrl.signal });
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const lines = block.split('\n');
          const ev = (lines.find((l) => l.startsWith('event: ')) || '').slice(7);
          const data = lines.find((l) => l.startsWith('data: '));
          if (!data) continue;
          const obj = JSON.parse(data.slice(6));
          if (ev) c.events.push({ ev, data: obj });
          else c.last = obj;
        }
      }
    } catch (e) { /* 연결 종료 */ }
  })();
  c.api = async (action, data) => {
    const r = await fetch(`${base}/api/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cid, ...data }),
    });
    const j = await r.json();
    await wait(60);
    return j;
  };
  c.close = () => c.ctrl.abort();
  return c;
}

module.exports = { wait, until, startServer, makeClient };
