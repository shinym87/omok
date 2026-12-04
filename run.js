'use strict';
/*
 * 오목 서버 실행기 (자동 업데이트)
 * - server.js를 띄우고, 꺼지면 다시 띄운다.
 * - 주기적으로 GitHub(origin)의 main을 확인해 새 버전이 있으면 git pull 후 서버를 다시 시작한다.
 * - 진행 중인 대국이 있으면 끝날 때까지 업데이트를 미룬다.
 *
 * - 실행기 자신(run.js, config.js)이 바뀐 업데이트면 종료 코드 3으로 끝내고, start.bat이 실행기를 다시 띄운다.
 *
 * 설정은 config.js 참고 (환경 변수 또는 .env 파일의 PORT, UPDATE_INTERVAL_SEC, UPDATE_BRANCH)
 */
const { spawn, execFile } = require('child_process');
const http = require('http');
const path = require('path');

const config = require('./config.js');

const DIR = __dirname;
const PORT = config.PORT;
const INTERVAL = config.UPDATE_INTERVAL_SEC;
const BRANCH = config.UPDATE_BRANCH;
const EXIT_PORT_BUSY = 2;     // server.js: 포트를 다른 프로그램이 쓰는 중
const EXIT_RELAUNCH = 3;      // start.bat에 실행기를 다시 띄워 달라는 신호
const SELF_FILES = ['run.js', 'config.js'];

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
    if (code === EXIT_PORT_BUSY) {
      log(`${PORT}번 포트를 쓸 수 없어 30초 뒤 다시 시도합니다. (.env에서 PORT를 바꿨다면 이 창을 닫고 start.bat을 다시 실행하세요)`);
      setTimeout(startServer, 30000);
      return;
    }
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

async function checkUpdate(startup) {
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
    const playing = startup ? 0 : await playingGames();
    if (playing > 0) {
      log(`새 버전이 있지만 대국 ${playing}판이 진행 중이라 끝난 뒤 업데이트합니다.`);
      return;
    }
    log(`새 버전 발견 (${local.slice(0, 7)} → ${remote.slice(0, 7)}). 내려받는 중...`);
    await git(['pull', '--ff-only', '--quiet', 'origin', BRANCH]);
    const changed = (await git(['diff', '--name-only', local, remote])).split('\n');
    restarting = true;
    await stopServer();
    if (changed.some((f) => SELF_FILES.includes(f.trim()))) {
      log('업데이트 완료. 실행기도 바뀌어서 실행기째 다시 시작합니다.');
      process.exit(EXIT_RELAUNCH);
    }
    restarting = false;
    if (startup) { log('업데이트 완료.'); return; }
    log('업데이트 완료. 서버를 다시 시작합니다.');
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

  // 켤 때 먼저 최신 버전을 받아둔다 (창을 닫았다 다시 켜면 항상 최신)
  if (gitOk && INTERVAL > 0) await checkUpdate(true);
  startServer();

  if (!gitOk) {
    log('Git 저장소가 아니거나 Git이 설치되어 있지 않아 자동 업데이트 없이 실행합니다.');
  } else if (INTERVAL > 0) {
    log(`자동 업데이트 켜짐: ${INTERVAL}초마다 origin/${BRANCH} 확인`);
    setInterval(() => checkUpdate(false), INTERVAL * 1000);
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
