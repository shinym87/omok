'use strict';
// 실행: npm test  (Node.js 기본 테스트 기능 사용)
const test = require('node:test');
const assert = require('node:assert');
const R = require('../public/rules.js');

const B = R.BLACK, W = R.WHITE;
const OFFICIAL = R.normalizeRules({});
const FREE = R.normalizeRules({ black33: false, black44: false, blackOverline: false, whiteOverlineWins: true, whiteForbidden: false });

function board(stones) {
  const b = R.newBoard();
  for (const [x, y, c] of stones) b[R.idx(x, y)] = c;
  return b;
}

test('흑 삼삼: 두 방향 열린 3은 금수', () => {
  // 가로 (6,7)(7,7) + 세로 (8,5)(8,6), (8,7)에 두면 삼삼
  const b = board([[6, 7, B], [7, 7, B], [8, 5, B], [8, 6, B]]);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, B, OFFICIAL), '33');
  assert.strictEqual(R.forbiddenReason(b, 8, 7, B, FREE), null);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, W, OFFICIAL), null, '백은 기본적으로 금수 없음');
});

test('흑 삼삼: 한쪽이 막힌 3은 열린 3이 아니므로 금수 아님', () => {
  const b = board([[6, 7, B], [7, 7, B], [5, 7, W], [8, 5, B], [8, 6, B]]);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, B, OFFICIAL), null);
});

test('흑 사사: 두 방향 4는 금수', () => {
  const b = board([[5, 7, B], [6, 7, B], [7, 7, B], [8, 4, B], [8, 5, B], [8, 6, B], [4, 7, W], [8, 3, W]]);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, B, OFFICIAL), '44');
});

test('흑 사사: 한 줄 안의 두 4 (X.XXX.X 모양)도 금수', () => {
  // x: 3 . 5 6 7 . 9  → 가운데(7)를 두는 상황을 만들기 위해 5,6 두고 7에 착수
  const b = board([[3, 7, B], [5, 7, B], [6, 7, B], [9, 7, B]]);
  assert.strictEqual(R.forbiddenReason(b, 7, 7, B, OFFICIAL), '44');
});

test('사삼은 금수 아님', () => {
  const b = board([[5, 7, B], [6, 7, B], [7, 7, B], [4, 7, W], [8, 5, B], [8, 6, B]]);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, B, OFFICIAL), null);
});

test('흑 장목: 6목은 금수, 규칙 해제 시 승리', () => {
  const b = board([[2, 7, B], [3, 7, B], [4, 7, B], [6, 7, B], [7, 7, B]]);
  assert.strictEqual(R.forbiddenReason(b, 5, 7, B, OFFICIAL), 'overline');
  assert.strictEqual(R.forbiddenReason(b, 5, 7, B, FREE), null);
  b[R.idx(5, 7)] = B;
  assert.strictEqual(R.winLine(b, 5, 7, B, FREE).length, 6);
  assert.strictEqual(R.winLine(b, 5, 7, B, OFFICIAL), null);
});

test('5목 완성은 금수보다 우선', () => {
  // 가로로 5목이 되면서 동시에 삼삼 모양이어도 승리
  const b = board([[3, 7, B], [4, 7, B], [5, 7, B], [6, 7, B], [7, 5, B], [7, 6, B], [8, 8, B], [9, 9, B]]);
  assert.strictEqual(R.forbiddenReason(b, 7, 7, B, OFFICIAL), null);
  b[R.idx(7, 7)] = B;
  assert.ok(R.winLine(b, 7, 7, B, OFFICIAL));
});

test('백 장목 승리 옵션', () => {
  const b = board([[2, 7, W], [3, 7, W], [4, 7, W], [5, 7, W], [6, 7, W], [7, 7, W]]);
  assert.strictEqual(R.winLine(b, 7, 7, W, OFFICIAL).length, 6);
  assert.strictEqual(R.winLine(b, 7, 7, W, R.normalizeRules({ whiteOverlineWins: false })), null);
});

test('백도 금수 적용 옵션', () => {
  const b = board([[6, 7, W], [7, 7, W], [8, 5, W], [8, 6, W]]);
  assert.strictEqual(R.forbiddenReason(b, 8, 7, W, R.normalizeRules({ whiteForbidden: true })), '33');
});

test('규칙 기본값은 렌주 공식룰', () => {
  assert.deepStrictEqual(R.normalizeRules(undefined), {
    black33: true, black44: true, blackOverline: true, whiteOverlineWins: true, whiteForbidden: false,
  });
  assert.ok(R.isOfficial(R.normalizeRules({})));
});
