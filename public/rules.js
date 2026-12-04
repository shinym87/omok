/*
 * 오목 규칙 판정 모듈
 * 서버(server.js)와 브라우저(index.html)가 같은 파일을 함께 쓴다.
 * 서버가 최종 판정하고, 브라우저는 금수 자리 × 표시에만 쓴다.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OmokRules = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIZE = 15;
  const EMPTY = 0, BLACK = 1, WHITE = 2;
  const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

  // 방 만들기 화면의 체크박스 목록. default가 렌주 공식룰.
  const RULE_DEFS = [
    { key: 'black33', label: '흑 삼삼 금지', desc: '흑이 열린 3을 동시에 두 개 만드는 수 금지', default: true },
    { key: 'black44', label: '흑 사사 금지', desc: '흑이 4를 동시에 두 개 만드는 수 금지', default: true },
    { key: 'blackOverline', label: '흑 장목 금지', desc: '흑은 6목 이상을 만들 수 없음 (해제하면 6목 이상도 흑 승리)', default: true },
    { key: 'whiteOverlineWins', label: '백 장목 승리 인정', desc: '백은 6목 이상도 승리 (해제하면 정확히 5개만 승리)', default: true },
    { key: 'whiteForbidden', label: '백도 금수 적용', desc: '위의 흑 금수 규칙을 백에게도 똑같이 적용', default: false },
  ];
  const DEFAULT_RULES = {};
  for (const d of RULE_DEFS) DEFAULT_RULES[d.key] = d.default;

  const FORBID_LABEL = { '33': '삼삼', '44': '사사', overline: '장목' };

  function normalizeRules(input) {
    const out = {};
    for (const d of RULE_DEFS) {
      out[d.key] = input && typeof input[d.key] === 'boolean' ? input[d.key] : d.default;
    }
    return out;
  }

  function isOfficial(rules) {
    return RULE_DEFS.every((d) => rules[d.key] === d.default);
  }

  function newBoard() { return new Array(SIZE * SIZE).fill(EMPTY); }
  function inBounds(x, y) { return x >= 0 && y >= 0 && x < SIZE && y < SIZE; }
  function idx(x, y) { return y * SIZE + x; }
  function get(b, x, y) { return inBounds(x, y) ? b[idx(x, y)] : -1; }

  // 이 색에 금수 규칙이 적용되는가
  function bans(rules, c) {
    const subject = c === BLACK || (c === WHITE && rules.whiteForbidden);
    return {
      s33: subject && rules.black33,
      s44: subject && rules.black44,
      overline: subject && rules.blackOverline,
    };
  }
  function isSubject(rules, c) {
    const b = bans(rules, c);
    return b.s33 || b.s44 || b.overline;
  }

  // 연속 len개가 이 색에게 승리인가
  function isFive(len, c, rules) {
    if (len === 5) return true;
    if (len < 5) return false;
    if (bans(rules, c).overline) return false;
    return c === BLACK ? true : rules.whiteOverlineWins;
  }

  // (x,y)에 c가 놓여 있다고 보고, 그 방향으로 이어진 돌 수
  function runLen(b, x, y, dx, dy, c) {
    let n = 1;
    for (let i = 1; get(b, x + dx * i, y + dy * i) === c; i++) n++;
    for (let i = 1; get(b, x - dx * i, y - dy * i) === c; i++) n++;
    return n;
  }

  // p(x,y)가 포함된 5목을 완성시키는 빈 자리들 (p 기준 오프셋 목록)
  function completionPoints(b, x, y, dx, dy, c, rules) {
    const pts = [];
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const ex = x + dx * k, ey = y + dy * k;
      if (get(b, ex, ey) !== EMPTY) continue;
      b[idx(ex, ey)] = c;
      let back = 0, fwd = 0;
      while (get(b, ex - dx * (back + 1), ey - dy * (back + 1)) === c) back++;
      while (get(b, ex + dx * (fwd + 1), ey + dy * (fwd + 1)) === c) fwd++;
      b[idx(ex, ey)] = EMPTY;
      const containsP = -k >= -back && -k <= fwd;
      if (containsP && isFive(back + fwd + 1, c, rules)) pts.push(k);
    }
    return pts;
  }

  // 그 방향의 4 개수 (열린 4 .XXXX. 는 1개, X.XXX.X 처럼 한 줄 두 개의 4는 2개)
  function foursInDir(b, x, y, dx, dy, c, rules) {
    const p = completionPoints(b, x, y, dx, dy, c, rules);
    if (p.length === 2 && Math.abs(p[0] - p[1]) === 5) return 1;
    return Math.min(p.length, 2);
  }

  function isStraightFour(b, x, y, dx, dy, c, rules) {
    const p = completionPoints(b, x, y, dx, dy, c, rules);
    return p.length === 2 && Math.abs(p[0] - p[1]) === 5;
  }

  // 그 방향이 열린 3인가: 한 수 더 두면 열린 4가 되고, 그 한 수가 금수가 아닌 자리가 있어야 함
  function isOpenThreeDir(b, x, y, dx, dy, c, rules, depth) {
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      const qx = x + dx * k, qy = y + dy * k;
      if (get(b, qx, qy) !== EMPTY) continue;
      b[idx(qx, qy)] = c;
      let ok = isStraightFour(b, x, y, dx, dy, c, rules);
      b[idx(qx, qy)] = EMPTY;
      if (ok && depth > 0) ok = !forbiddenReason(b, qx, qy, c, rules, depth - 1);
      if (ok) return true;
    }
    return false;
  }

  /**
   * (x,y)에 c를 두면 금수인지 판정한다. b는 잠시 바꿨다가 원래대로 돌려놓는다.
   * @returns {null|'33'|'44'|'overline'}
   */
  function forbiddenReason(b, x, y, c, rules, depth) {
    if (depth === undefined) depth = 2;
    const bn = bans(rules, c);
    if (!bn.s33 && !bn.s44 && !bn.overline) return null;
    if (get(b, x, y) !== EMPTY) return null;
    const i = idx(x, y);
    b[i] = c;
    try {
      let over = false;
      for (const [dx, dy] of DIRS) {
        const len = runLen(b, x, y, dx, dy, c);
        if (isFive(len, c, rules)) return null; // 5목 완성이 금수보다 우선
        if (len > 5) over = true;
      }
      if (over && bn.overline) return 'overline';
      let fours = 0, threes = 0;
      for (const [dx, dy] of DIRS) {
        const f = foursInDir(b, x, y, dx, dy, c, rules);
        fours += f;
        if (f === 0 && bn.s33 && isOpenThreeDir(b, x, y, dx, dy, c, rules, depth)) threes++;
      }
      if (bn.s44 && fours >= 2) return '44';
      if (bn.s33 && threes >= 2) return '33';
      return null;
    } finally {
      b[i] = EMPTY;
    }
  }

  // (x,y)에 이미 c가 놓인 상태에서 승리 줄이 있으면 그 좌표 목록, 없으면 null
  function winLine(b, x, y, c, rules) {
    for (const [dx, dy] of DIRS) {
      const len = runLen(b, x, y, dx, dy, c);
      if (!isFive(len, c, rules)) continue;
      let sx = x, sy = y;
      while (get(b, sx - dx, sy - dy) === c) { sx -= dx; sy -= dy; }
      const line = [];
      for (let n = 0; n < len; n++) line.push([sx + dx * n, sy + dy * n]);
      return line;
    }
    return null;
  }

  return {
    SIZE, EMPTY, BLACK, WHITE,
    RULE_DEFS, DEFAULT_RULES, FORBID_LABEL,
    normalizeRules, isOfficial, isSubject,
    newBoard, inBounds, idx,
    forbiddenReason, winLine,
  };
});
