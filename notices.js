'use strict';
/*
 * 특정 IP에 한 번만 띄우는 공지 팝업
 * - data/notices.json에 공지를 적는다: { id, ip, notBefore, title, message, lockSec }
 * - notBefore(시각) 이후 그 IP로 접속한 화면에 한 번 띄운다. lockSec 동안은 닫을 수 없다.
 * - 잠금 시간 안에 새로고침하면 남은 시간만큼 다시 띄우고, 잠금이 끝난 뒤에는 다시 띄우지 않는다.
 * - 띄운 기록은 .local/notices-shown.json에 남겨 서버를 다시 켜도(자동 업데이트 포함) 유지한다.
 */
const fs = require('fs');
const path = require('path');

const NOTICE_FILE = process.env.NOTICES_FILE || path.join(__dirname, 'data', 'notices.json');
const STATE_FILE = process.env.NOTICES_STATE || path.join(__dirname, '.local', 'notices-shown.json');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

const notices = (readJson(NOTICE_FILE, { notices: [] }).notices || []).filter((n) => n.id && n.ip && n.message);
const shown = readJson(STATE_FILE, {}); // id -> 처음 띄운 시각(ms)

function save() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(shown, null, 1));
  } catch (e) {
    console.error('[공지] 기록 저장 실패:', e.message);
  }
}

/**
 * 이 IP의 화면에 지금 띄울 공지. 없으면 null
 * @returns {{ id, title, message, lockMs } | null}
 */
function dueFor(ip) {
  const now = Date.now();
  for (const n of notices) {
    if (n.ip !== ip) continue;
    if (n.notBefore && now < Date.parse(n.notBefore)) continue;
    const lockMs = (Number(n.lockSec) || 0) * 1000;
    if (!shown[n.id]) {
      shown[n.id] = now;
      save();
      return { id: n.id, title: n.title || '알림', message: n.message, lockMs };
    }
    const left = shown[n.id] + lockMs - now;
    if (left > 1000) return { id: n.id, title: n.title || '알림', message: n.message, lockMs: left };
  }
  return null;
}

module.exports = { dueFor, count: notices.length };
