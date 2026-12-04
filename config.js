'use strict';
/*
 * 설정 읽기
 * 우선순위: 환경 변수 > .env 파일 > 기본값
 * .env는 Git에 올라가지 않으므로 서버 PC마다 따로 설정할 수 있고, 자동 업데이트(git pull)와 부딪히지 않는다.
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  PORT: '7777',
  UPDATE_INTERVAL_SEC: '60',
  UPDATE_BRANCH: 'main',
};

function readEnvFile(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return out; }
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    out[key] = value;
  }
  return out;
}

const fileValues = readEnvFile(path.join(__dirname, '.env'));
function pick(key) {
  const v = process.env[key];
  if (v != null && v !== '') return v;
  if (fileValues[key] != null && fileValues[key] !== '') return fileValues[key];
  return DEFAULTS[key];
}

module.exports = {
  PORT: Number(pick('PORT')),
  UPDATE_INTERVAL_SEC: Number(pick('UPDATE_INTERVAL_SEC')),
  UPDATE_BRANCH: pick('UPDATE_BRANCH'),
};
