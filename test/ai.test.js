'use strict';
// AI 동작 확인. 실행: npm test
const test = require('node:test');
const assert = require('node:assert');
const R = require('../public/rules.js');
const AI = require('../ai.js');

const B = R.BLACK, W = R.WHITE;
const OFFICIAL = R.normalizeRules({});

function board(stones) {
  const b = R.newBoard();
  for (const [x, y, c] of stones) b[R.idx(x, y)] = c;
  return b;
}
const at = (m) => `${m.x},${m.y}`;

test('빈 판에서는 가운데에 둔다', () => {
  for (const lv of AI.LEVELS) assert.strictEqual(at(AI.chooseMove(R.newBoard(), B, OFFICIAL, lv.id).move), '7,7');
});

test('이길 수 있으면 바로 오목을 완성한다 (모든 난이도)', () => {
  const b = board([[3, 7, W], [4, 7, W], [5, 7, W], [6, 7, W], [3, 3, B], [4, 4, B], [9, 9, B], [10, 3, B]]);
  for (const lv of AI.LEVELS) {
    const r = AI.chooseMove(b, W, OFFICIAL, lv.id);
    assert.ok(['2,7', '7,7'].includes(at(r.move)), `${lv.name}: ${at(r.move)}`);
  }
});

test('상대 4는 반드시 막는다 (모든 난이도)', () => {
  const b = board([[3, 7, B], [4, 7, B], [5, 7, B], [6, 7, B], [2, 7, W], [9, 9, W], [10, 10, W]]);
  for (const lv of AI.LEVELS) {
    assert.strictEqual(at(AI.chooseMove(b, W, OFFICIAL, lv.id).move), '7,7', lv.name);
  }
});

test('중급 이상은 상대의 열린 3을 막는다', () => {
  // 흑 열린 3: (5,7)(6,7)(7,7), 백은 떨어진 곳에 두 개
  const b = board([[5, 7, B], [6, 7, B], [7, 7, B], [7, 8, W], [6, 8, W]]);
  for (const id of [3, 4, 5]) {
    const m = AI.chooseMove(b, W, OFFICIAL, id).move;
    assert.ok(['4,7', '8,7', '3,7', '9,7'].includes(at(m)), `level ${id}: ${at(m)}`);
  }
});

test('흑 AI는 금수 자리에 두지 않는다', () => {
  // (8,7)은 흑 삼삼 금수. 다른 자리가 금수 판정으로 걸러지는지 여러 번 확인
  const b = board([[6, 7, B], [7, 7, B], [8, 5, B], [8, 6, B], [0, 0, W], [14, 14, W], [0, 14, W], [14, 0, W]]);
  for (const lv of AI.LEVELS) {
    for (let k = 0; k < 3; k++) {
      const m = AI.chooseMove(b, B, OFFICIAL, lv.id).move;
      assert.strictEqual(R.forbiddenReason(b, m.x, m.y, B, OFFICIAL), null, `${lv.name}: ${at(m)}`);
    }
  }
});

test('고급 이상은 연속 4로 이기는 수순을 찾는다', () => {
  // 백(AI)이 4-3 또는 연속 4로 이길 수 있는 모양
  const b = board([
    [5, 5, W], [6, 5, W], [7, 5, W], // 가로 3 (4,5)(8,5) 비어 있음, 한쪽 막힘
    [4, 5, B],
    [8, 6, W], [8, 7, W], [8, 8, W], // 세로 3, 아래쪽 막힘
    [8, 9, B],
    [1, 1, B], [2, 13, B], [13, 2, B], [12, 12, B],
  ]);
  const r = AI.chooseMove(b, W, OFFICIAL, 4);
  assert.ok(r.reason === '연속 4 공격' || r.reason === '오목 완성', r.reason);
});

test('난이도별 한 수 생각 시간이 상한 안에 들어온다', () => {
  // 중반 정도의 복잡한 판
  const stones = [[7, 7, B], [8, 8, W], [8, 6, B], [6, 8, W], [9, 7, B], [7, 9, W], [6, 6, B], [9, 9, W], [10, 8, B], [5, 9, W], [7, 5, B], [10, 10, W]];
  const b = board(stones);
  for (const lv of AI.LEVELS) {
    const r = AI.chooseMove(b, B, OFFICIAL, lv.id);
    assert.ok(r.ms <= lv.timeMs + 700, `${lv.name}: ${r.ms}ms (상한 ${lv.timeMs}ms)`);
    assert.ok(r.move && b[R.idx(r.move.x, r.move.y)] === 0);
  }
});
