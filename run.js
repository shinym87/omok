'use strict';
/*
 * 오목 서버 실행기 (자동 업데이트)
 * - server.js를 띄우고, 꺼지면 다시 띄운다.
 * - 주기적으로 GitHub(origin)의 main을 확인해 새 버전이 있으면 git pull 후 서버를 다시 시작한다.
 * - 진행 중인 대국이 있으면 끝날 때까지 업데이트를 미룬다.
 *
 * 환경 변수
 *   PORT                    서버 포트 (기본 3000)
 *   UPDATE_INTERVAL_SEC     업데이트 확인 주기, 초 (기본 60, 0이면 자동 업데이트 끔)
 *   UPDATE_BRANCH           따라갈 브랜치 (기본 main)
 */
const { spawn, execFile } = require('child_process');
const http = require('http');
const path = require('path');

const DIR = __dirname;
const PORT = Number(process.env.PORT || 3000);
const INTERVAL = Number(process.env.UPDATE_INTERVAL_SEC ?? 60);
const BRANCH = process.env.UPDATE_BRANCH || 'main';

let child = null;
let restarting = false;
let checking = false;

function log(msg) {
  const t = new Date().toLocaleTimeString('ko-KR', { hour12: false });
  console.log(`[실행기 ${t}] ${msg}`);
}

function git(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: DIR, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).trim()));
      resolve(stdout.trim());
    });
  });
}

function startServer() {
  child = spawn(process.execPath, [path.join(DIR, 'server.js')], {
    cwd: DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    child = null;
    if (restarting) return;
    log(`서버가 종료되었습니다 (code=${code}, signal=${signal}). 3초 뒤 다시 시작합니다.`);
    setTimeout(startServer, 3000);
  });
}

function stopServer() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    const c = child;
    const timer = setTimeout(() => { try { c.kill('SIGKILL'); } catch (e) { /* 무시 */ } }, 5000);
    c.once('exit', () => { clearTimeout(timer); resolve(); });
    c.kill();
  });
}

function playingGames() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/internal/status', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(body).playing || 0); } catch (e) { resolve(0); }
      });
    });
    req.on('error', () => resolve(0));
    req.on('timeout', () => { req.destroy(); resolve(0); });
  });
}

async function checkUpdate() {
  if (checking) return;
  checking = true;
  try {
    await git(['fetch', '--quiet', 'origin', BRANCH]);
    const local = await git(['rev-parse', 'HEAD']);
    const remote = await git(['rev-parse', `origin/${BRANCH}`]);
    if (local === remote) return;
    // 원격이 로컬보다 앞서 있을 때만 (로컬에만 있는 변경은 건드리지 않음)
    const base = await git(['merge-base', 'HEAD', `origin/${BRANCH}`]);
    if (base !== local) {
      log(`이 PC의 저장소가 origin/${BRANCH}와 갈라져 있어 자동 업데이트를 건너뜁니다. (직접 확인 필요)`);
      return;
    }
    const playing = await playingGames();
    if (playing > 0) {
      log(`새 버전이 있지만 대국 ${playing}판이 진행 중이라 끝난 뒤 업데이트합니다.`);
      return;
    }
    log(`새 버전 발견 (${local.slice(0, 7)} → ${remote.slice(0, 7)}). 내려받는 중...`);
    await git(['pull', '--ff-only', '--quiet', 'origin', BRANCH]);
    log('업데이트 완료. 서버를 다시 시작합니다.');
    restarting = true;
    await stopServer();
    restarting = false;
    startServer();
  } catch (e) {
    log(`업데이트 확인 실패: ${e.message.split('\n')[0]}`);
  } finally {
    checking = false;
  }
}

async function main() {
  let gitOk = true;
  try { await git(['rev-parse', '--is-inside-work-tree']); } catch (e) { gitOk = false; }

  startServer();

  if (!gitOk) {
    log('Git 저장소가 아니거나 Git이 설치되어 있지 않아 자동 업데이트 없이 실행합니다.');
  } else if (INTERVAL > 0) {
    log(`자동 업데이트 켜짐: ${INTERVAL}초마다 origin/${BRANCH} 확인`);
    setTimeout(checkUpdate, 5000);
    setInterval(checkUpdate, INTERVAL * 1000);
  } else {
    log('자동 업데이트 꺼짐 (UPDATE_INTERVAL_SEC=0)');
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    restarting = true;
    await stopServer();
    process.exit(0);
  });
}

main();
