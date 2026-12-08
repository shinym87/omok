'use strict';
/*
 * 캐치마인드 "혼자 하기"용 그림 데이터 받기
 *
 * 구글 Quick, Draw! 데이터셋(Google, CC BY 4.0)에서 카테고리마다 잘 인식된(recognized) 그림을
 * 몇 장씩 골라 하나의 파일로 만든다. 각 카테고리 파일의 앞부분만 받으므로 금방 끝난다.
 *
 * 실행 (인터넷이 되는 PC에서):
 *   node tools/fetch-quickdraw.js                 → 다운로드 폴더에 catchmind-drawings.json 생성
 *   node tools/fetch-quickdraw.js 결과파일경로    → 원하는 위치에 생성
 *   node tools/fetch-quickdraw.js --count 6       → 카테고리마다 6장 (기본 4장)
 *
 * 만들어진 파일을 개발 담당(Claude 대화)에 전달하면 data/catchmind-drawings.json으로 저장소에 넣는다.
 * 서버 PC의 저장소 폴더 안에 직접 만들면 자동 업데이트(git pull)와 부딪힐 수 있으므로 다운로드 폴더에 만든다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = process.env.QUICKDRAW_BASE || 'https://storage.googleapis.com/quickdraw_dataset/full/simplified/';
const RANGE_BYTES = 600 * 1024;   // 카테고리마다 앞부분 600KB만 받는다
const CONCURRENCY = 4;

const args = process.argv.slice(2);
let count = 4;
let out = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--count') count = Math.max(1, Math.min(20, Number(args[++i]) || 4));
  else out = args[i];
}
if (!out) {
  const dl = path.join(os.homedir(), 'Downloads');
  out = path.join(fs.existsSync(dl) ? dl : process.cwd(), 'catchmind-drawings.json');
}

const map = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'quickdraw-map.json'), 'utf8')).items;

// 그림 하나가 쓸 만한지: 잘 인식됐고, 획 수·점 수가 적당한 것
function usable(d) {
  if (!d.recognized || !Array.isArray(d.drawing)) return false;
  const strokes = d.drawing.length;
  const points = d.drawing.reduce((a, s) => a + (s[0] ? s[0].length : 0), 0);
  return strokes >= 2 && strokes <= 16 && points >= 15 && points <= 300;
}

// [[xs],[ys]] 획들을 [x0,y0,x1,y1,...] 획들로 바꾼다 (좌표 0~255)
const flatten = (drawing) => drawing.map(([xs, ys]) => xs.flatMap((x, i) => [x, ys[i]]));

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

async function fetchOne(item) {
  const url = BASE + encodeURIComponent(item.en) + '.ndjson';
  const res = await fetch(url, { headers: { Range: `bytes=0-${RANGE_BYTES - 1}` } });
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const lines = text.split('\n');
  lines.pop(); // 잘린 마지막 줄 버리기
  const good = [];
  for (const line of lines) {
    try {
      const d = JSON.parse(line);
      if (usable(d)) good.push(d);
    } catch (e) { /* 무시 */ }
  }
  if (!good.length) throw new Error('쓸 만한 그림 없음');
  return shuffle(good).slice(0, count).map((d) => flatten(d.drawing));
}

async function main() {
  console.log(`[그림 받기] 카테고리 ${map.length}개, 카테고리마다 ${count}장`);
  const result = [];
  const failed = [];
  let next = 0, done = 0;
  async function worker() {
    while (next < map.length) {
      const item = map[next++];
      try {
        const drawings = await fetchOne(item);
        result.push({ word: item.ko, cat: item.cat, en: item.en, drawings });
      } catch (e) {
        failed.push(`${item.en} (${e.message})`);
      }
      done++;
      if (done % 20 === 0 || done === map.length) console.log(`[그림 받기] ${done}/${map.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  result.sort((a, b) => map.findIndex((m) => m.en === a.en) - map.findIndex((m) => m.en === b.en));
  const data = {
    _source: 'Google, The Quick, Draw! Dataset (https://github.com/googlecreativelab/quickdraw-dataset), CC BY 4.0. 좌표 0~255, 획마다 [x0,y0,x1,y1,...]',
    _created: new Date().toISOString(),
    items: result,
  };
  fs.writeFileSync(out, JSON.stringify(data));
  const kb = Math.round(fs.statSync(out).size / 1024);
  console.log(`[그림 받기] 완료: ${result.length}개 카테고리 → ${out} (${kb}KB)`);
  if (failed.length) console.log(`[그림 받기] 실패 ${failed.length}개: ${failed.join(', ')}`);
}

main().catch((e) => {
  console.error('[그림 받기] 오류:', e.message);
  console.error('인터넷 연결이나 회사 프록시 설정을 확인하세요. (storage.googleapis.com 접속 필요)');
  process.exit(1);
});
