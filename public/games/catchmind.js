/* 캐치마인드 화면 */
(function () {
  'use strict';
  const { h, api, fill } = window.GameUI;

  const COLORS = ['#222222', '#e53935', '#fb8c00', '#fdd835', '#43a047', '#1e88e5', '#8e24aa', '#8d6e63'];
  const ERASER = -1;
  const WIDTHS = [3, 8, 18];          // 그림 좌표(가로 1000) 기준 굵기
  const ASPECT = 0.75;                // 세로/가로

  // 지금 라운드의 그림 (서버와 같은 순서로 쌓는다)
  let local = { roundId: -1, seq: 0, strokes: [] };
  let syncing = false;
  let els = null;
  let tool = { c: 0, w: 1 };
  let drawing = null;   // 그리는 중인 획
  let pending = [];     // 아직 안 보낸 좌표
  let flushTimer = null;
  let sendChain = Promise.resolve();
  let overlayKey = null;

  const room = () => window.GameUI.state && window.GameUI.state.room;
  const canDraw = () => { const r = room(); return !!(r && r.game === 'catchmind' && r.isDrawer && r.phase === 'draw'); };

  // ---------- 그림 상태 맞추기 ----------
  function resync() {
    if (syncing) return;
    syncing = true;
    api('strokes').then((j) => {
      syncing = false;
      if (j && j.ok && j.data) {
        local = { roundId: j.data.roundId, seq: j.data.seq, strokes: j.data.strokes };
        redraw();
      }
    });
  }

  function apply(op) {
    if (op.t === 'line') local.strokes.push({ c: op.c, w: op.w, pts: op.pts.slice() });
    else if (op.t === 'more') { const s = local.strokes[local.strokes.length - 1]; if (s) s.pts.push(...op.pts); }
    else if (op.t === 'undo') local.strokes.pop();
    else if (op.t === 'clear') local.strokes = [];
  }

  function onDraw(ev) {
    const r = room();
    if (!r || r.game !== 'catchmind') return;
    if (ev.roundId !== local.roundId) return resync();
    if (canDraw()) { local.seq = ev.seq; return; } // 출제자는 이미 자기 화면에 그렸다
    if (ev.seq !== local.seq + 1) return resync();
    apply(ev.op);
    local.seq = ev.seq;
    redraw();
  }

  // ---------- 그리기 ----------
  function redraw() {
    if (!els) return;
    const cv = els.canvas;
    const g = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);
    const sx = W / 1000, sy = H / 1000;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const s of local.strokes) {
      const color = s.c === ERASER ? '#ffffff' : COLORS[s.c] || '#222';
      const lw = WIDTHS[s.w] * (s.c === ERASER ? 2 : 1) * sx;
      g.strokeStyle = color;
      g.fillStyle = color;
      g.lineWidth = lw;
      const p = s.pts;
      if (p.length === 2) {
        g.beginPath();
        g.arc(p[0] * sx, p[1] * sy, lw / 2, 0, Math.PI * 2);
        g.fill();
        continue;
      }
      g.beginPath();
      g.moveTo(p[0] * sx, p[1] * sy);
      for (let i = 2; i < p.length; i += 2) g.lineTo(p[i] * sx, p[i + 1] * sy);
      g.stroke();
    }
  }

  function sizeCanvas() {
    if (!els) return;
    const cv = els.canvas;
    const avail = Math.min(els.main.clientWidth - 40, (window.innerHeight - 260) / ASPECT, 860);
    const css = Math.max(320, Math.floor(avail));
    const dpr = window.devicePixelRatio || 1;
    cv.style.width = css + 'px';
    cv.style.height = Math.round(css * ASPECT) + 'px';
    cv.width = Math.round(css * dpr);
    cv.height = Math.round(css * ASPECT * dpr);
    redraw();
  }
  window.addEventListener('resize', () => { const r = room(); if (r && r.game === 'catchmind') sizeCanvas(); });

  function send(op) {
    sendChain = sendChain.then(() => api('draw', { op }));
  }
  function pointFrom(e) {
    const rect = els.canvas.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000);
    return [Math.max(0, Math.min(1000, x)), Math.max(0, Math.min(1000, y))];
  }
  function flush() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!pending.length) return;
    // 한 번에 보내는 좌표 수 제한 (서버 상한 800)
    while (pending.length) send({ t: 'more', pts: pending.splice(0, 600) });
  }

  function bindCanvas(cv) {
    cv.addEventListener('pointerdown', (e) => {
      if (!canDraw()) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      const [x, y] = pointFrom(e);
      drawing = { c: tool.c, w: tool.w, pts: [x, y] };
      local.strokes.push(drawing);
      pending = [];
      send({ t: 'line', c: tool.c, w: tool.w, pts: [x, y] });
      redraw();
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const [x, y] = pointFrom(e);
      const p = drawing.pts;
      if (Math.abs(p[p.length - 2] - x) + Math.abs(p[p.length - 1] - y) < 3) return;
      p.push(x, y);
      pending.push(x, y);
      if (!flushTimer) flushTimer = setTimeout(flush, 50);
      redraw();
    });
    const end = () => { if (drawing) { flush(); drawing = null; } };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', end);
  }

  // ---------- 도구 ----------
  function buildTools() {
    const box = h('div', { class: 'cm-tools' });
    const sw = COLORS.map((c, i) => h('button', { class: 'sw', title: '색', style: `background:${c}`, onclick: () => { tool.c = i; paintTools(); } }));
    const er = h('button', { class: 'er', title: '지우개', onclick: () => { tool.c = ERASER; paintTools(); } }, '지우개');
    const wd = WIDTHS.map((w, i) => h('button', { class: 'wd', title: '굵기', onclick: () => { tool.w = i; paintTools(); } },
      h('i', { style: `width:${[5, 10, 18][i]}px;height:${[5, 10, 18][i]}px` })));
    const undo = h('button', { onclick: () => { if (!canDraw()) return; local.strokes.pop(); redraw(); send({ t: 'undo' }); } }, '되돌리기');
    const clear = h('button', { onclick: () => { if (!canDraw()) return; local.strokes = []; redraw(); send({ t: 'clear' }); } }, '전체 지우기');
    box.append(...sw, er, h('span', { class: 'sep' }), ...wd, h('span', { class: 'sep' }), undo, clear);
    function paintTools() {
      sw.forEach((b, i) => b.classList.toggle('on', tool.c === i));
      er.classList.toggle('on', tool.c === ERASER);
      wd.forEach((b, i) => b.classList.toggle('on', tool.w === i));
    }
    paintTools();
    return box;
  }

  function skeleton(main) {
    const head = h('div', { class: 'p-head' });
    const info = h('div', { class: 'p-head' });
    const canvas = h('canvas', {});
    const overlay = h('div', { class: 'cm-overlay hidden' });
    const stage = h('div', { class: 'cm-stage' }, canvas, overlay);
    const tools = buildTools();
    fill(main, head, info, stage, tools);
    els = { main, head, info, canvas, overlay, stage, tools };
    overlayKey = null;
    bindCanvas(canvas);
    requestAnimationFrame(sizeCanvas);
  }

  // ---------- 화면 ----------
  function renderOverlay(r) {
    const key = [r.phase, r.roundId, r.isDrawer, r.isHost, r.members.length, (r.scoreboard || []).map((x) => x.score).join(',')].join('|');
    if (key === overlayKey) return;
    overlayKey = key;
    const ov = els.overlay;
    let kids = null;
    if (r.phase === 'lobby') {
      kids = [h('div', { class: 'big' }, '캐치마인드'),
        h('div', { class: 'help' },
          h('div', {}, '돌아가며 한 명이 제시어를 그림으로 그리고, 나머지는 채팅으로 정답을 맞힙니다.'),
          h('div', {}, h('b', {}, '점수'), ' - 맞힌 순서대로 10·8·6·5점, 그린 사람은 맞힌 사람 1명당 3점'),
          h('div', {}, h('b', {}, '힌트'), ' - 시간이 절반 지나면 글자 수, 3/4이 지나면 초성을 보여줍니다')),
        h('div', { class: 'muted' }, `${r.minPlayers}명 이상 모이면 방장이 "게임 시작"을 누르세요. (지금 ${r.members.length}명)`)];
    } else if (r.phase === 'choose') {
      kids = r.isDrawer && r.choices
        ? [h('div', { class: 'big' }, '그릴 제시어를 고르세요'),
          h('div', { class: 'cm-choices' }, r.choices.map((c, i) => h('button', { onclick: () => api('choose', { idx: i }) }, c.word, h('small', {}, c.cat)))),
          h('div', { class: 'muted' }, '시간 안에 안 고르면 무작위로 정해집니다')]
        : [h('div', { class: 'big' }, `${r.drawer}님이 제시어를 고르는 중…`)];
    } else if (r.phase === 'reveal' && r.result && r.solo) {
      const got = r.result.solved.length > 0;
      kids = [h('div', { class: 'big' }, `정답: ${r.result.word}`),
        h('div', { style: `font-weight:700;color:var(${got ? '--ok' : '--sub'})` }, got ? `맞혔어요! +${r.result.points}점` : r.result.why === '넘김' ? '넘겼어요' : '시간이 다 됐어요'),
        r.isHost ? h('button', { class: 'primary', onclick: () => api('next') }, r.q >= r.total ? '결과 보기' : '다음 그림') : null];
    } else if (r.phase === 'final' && r.solo) {
      kids = [h('div', { class: 'big' }, '게임 끝!'),
        h('div', { style: 'font-size:20px;font-weight:700' }, `${r.total}문제 중 ${r.soloCorrect}개 맞힘 · ${r.soloScore}점`),
        h('div', { class: 'muted' }, '"한 판 더"를 누르면 다시 시작합니다'),
        h('div', { class: 'muted', style: 'font-size:11px' }, '그림: Google Quick, Draw! Dataset (CC BY 4.0)')];
    } else if (r.phase === 'reveal' && r.result) {
      kids = [h('div', { class: 'muted' }, `${r.result.drawer}님의 그림`),
        h('div', { class: 'big' }, `정답: ${r.result.word || '-'}`),
        h('div', {}, r.result.solved.length ? `맞힌 사람: ${r.result.solved.join(', ')}` : '아무도 못 맞혔습니다'),
        r.isHost ? h('button', { class: 'primary', onclick: () => api('next') }, '다음 차례') : h('div', { class: 'muted' }, '잠시 뒤 다음 차례로 넘어갑니다')];
    } else if (r.phase === 'final') {
      kids = [h('div', { class: 'big' }, '게임 끝!'), h('div', { style: 'min-width:280px' }, window.GameUI.rankList(r.scoreboard)),
        h('div', { class: 'muted' }, '방장이 "한 판 더"를 누르면 다시 시작합니다')];
    }
    ov.classList.toggle('hidden', !kids);
    // 공개 단계는 그림이 보이도록 반투명 위쪽에
    ov.style.justifyContent = r.phase === 'reveal' ? 'flex-start' : 'center';
    ov.style.background = r.phase === 'reveal' ? 'rgba(250,248,244,.75)' : '';
    if (kids) fill(ov, ...kids.filter(Boolean));
  }

  window.PartyViews.catchmind = {
    onDraw,
    render(main, r, entered) {
      if (entered || !els || els.main !== main || !main.contains(els.canvas)) {
        skeleton(main);
        local = { roundId: -1, seq: 0, strokes: [] };
      }
      // 라운드가 바뀌었거나 처음 들어왔으면 그림을 서버와 맞춘다
      if (r.phase !== 'lobby' && r.roundId !== local.roundId) {
        local = { roundId: r.roundId, seq: 0, strokes: [] };
        redraw();
        if (r.phase === 'draw' || r.phase === 'reveal' || r.seq > 0) resync();
      }

      // 위쪽: 진행 상황과 제시어/힌트
      const phaseText = r.phase === 'lobby' ? '준비' : r.phase === 'final' ? (r.solo ? '결과' : '최종 순위')
        : r.solo ? `${r.q}/${r.total}번째 그림 · ${r.phase === 'draw' ? 'AI가 그리는 중' : '정답 공개'}`
          : `${r.lap}/${r.laps}바퀴 · ${r.drawer}님 ${r.phase === 'choose' ? '제시어 고르는 중' : r.phase === 'draw' ? '그리는 중' : '차례 끝'}`;
      fill(els.head, h('span', { class: 'phase' }, phaseText), h('span', { class: 'spacer' }), h('span', { class: 'countdown' }));

      let wordEl = null;
      if (r.phase === 'draw') {
        if (r.isDrawer) wordEl = h('span', { class: 'cm-word' }, `제시어: ${r.word}`);
        else if (r.iSolved) wordEl = h('span', { class: 'cm-word ok' }, `정답: ${r.word} ✓`);
        else if (!r.inGame) wordEl = h('span', { class: 'cm-word' }, r.hint || '관전 중');
        else wordEl = h('span', { class: 'cm-word' }, r.hint || '???');
      }
      fill(els.info,
        r.category ? h('span', { class: 'chip' }, r.category) : null,
        wordEl,
        h('span', { class: 'spacer' }),
        r.solo ? h('span', { class: 'muted' }, `점수 ${r.soloScore} · 맞힌 그림 ${r.soloCorrect}`) : null,
        r.solo && r.phase === 'draw' && r.isHost ? h('button', { onclick: () => api('skip') }, '넘기기') : null,
        r.phase === 'draw' && !r.solo ? h('span', { class: 'muted' }, `맞힌 사람 ${r.solvedNames.length}/${r.guesserCount}${r.solvedNames.length ? ` (${r.solvedNames.join(', ')})` : ''}`) : null,
        r.phase === 'draw' && r.inGame && !r.isDrawer && !r.iSolved ? h('span', { class: 'muted' }, '오른쪽 채팅창에 정답을 입력하세요') : null);

      els.tools.style.visibility = canDraw() ? 'visible' : 'hidden';
      els.canvas.classList.toggle('can-draw', canDraw());
      renderOverlay(r);
    },
  };
})();
