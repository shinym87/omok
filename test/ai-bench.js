'use strict';
/*
 * 난이도별 AI끼리 대결시켜 높은 난이도가 실제로 더 이기는지 확인한다.
 * 실행: npm run bench            (기본: 인접 난이도끼리 2판씩, 흑백 교대)
 *       node test/ai-bench.js 3 1 4   (3단계 vs 1단계 4판)
 */
const R = require('../public/rules.js');
const AI = require('../ai.js');

const rules = R.normalizeRules({});

function play(blackLv, whiteLv) {
  const b = R.newBoard();
  let turn = R.BLACK;
  const stats = { [R.BLACK]: { ms: 0, n: 0, maxMs: 0, depth: 0 }, [R.WHITE]: { ms: 0, n: 0, maxMs: 0, depth: 0 } };
  for (let n = 0; n < 225; n++) {
    const lv = turn === R.BLACK ? blackLv : whiteLv;
    const r = AI.chooseMove(b, turn, rules, lv);
    const st = stats[turn];
    st.ms += r.ms; st.n++; st.maxMs = Math.max(st.maxMs, r.ms); st.depth = Math.max(st.depth, r.depth);
    if (!r.move) return { winner: 0, moves: n, stats };
    const { x, y } = r.move;
    if (b[R.idx(x, y)] || R.forbiddenReason(b, x, y, turn, rules)) {
      return { winner: 3 - turn, moves: n, stats, foul: `${turn === 1 ? '흑' : '백'} 반칙 (${x},${y})` };
    }
    b[R.idx(x, y)] = turn;
    if (R.winLine(b, x, y, turn, rules)) return { winner: turn, moves: n + 1, stats };
    turn = 3 - turn;
  }
  return { winner: 0, moves: 225, stats };
}

function match(a, bLv, games) {
  let winA = 0, winB = 0, draw = 0;
  for (let g = 0; g < games; g++) {
    const aBlack = g % 2 === 0;
    const res = aBlack ? play(a, bLv) : play(bLv, a);
    const aColor = aBlack ? R.BLACK : R.WHITE;
    if (!res.winner) draw++; else if (res.winner === aColor) winA++; else winB++;
    const sa = res.stats[aColor], sb = res.stats[3 - aColor];
    console.log(`  ${g + 1}판: ${aBlack ? 'A흑' : 'A백'} → ${res.winner ? (res.winner === aColor ? 'A 승' : 'B 승') : '무승부'} (${res.moves}수)${res.foul ? ' ' + res.foul : ''}` +
      ` | A 평균 ${Math.round(sa.ms / Math.max(1, sa.n))}ms 최대 ${sa.maxMs}ms 깊이 ${sa.depth}` +
      ` | B 평균 ${Math.round(sb.ms / Math.max(1, sb.n))}ms 최대 ${sb.maxMs}ms 깊이 ${sb.depth}`);
  }
  const na = AI.getLevel(a).name, nb = AI.getLevel(bLv).name;
  console.log(`${na}(A) vs ${nb}(B): ${winA}승 ${winB}패 ${draw}무\n`);
}

const args = process.argv.slice(2).map(Number);
if (args.length >= 2) {
  match(args[0], args[1], args[2] || 4);
} else {
  for (const [a, b] of [[2, 1], [3, 2], [4, 3], [5, 4]]) match(a, b, 2);
}
