/* 라이어 게임 화면 */
(function () {
  'use strict';
  const { h, api, fill } = window.GameUI;

  const PHASE_NAME = {
    lobby: '준비', describe: '설명', discuss: '토론', vote: '투표', revote: '재투표',
    guess: '라이어 정답 맞히기', reveal: '결과', final: '최종 순위',
  };

  // 입력창이 있는 영역은 단계가 바뀔 때만 다시 그린다 (입력 중인 글자가 지워지지 않게)
  let actKey = null;
  let els = null;

  function skeleton(main) {
    const head = h('div', { class: 'p-head' });
    const body = h('div', { style: 'display:flex;flex-direction:column;gap:14px' });
    const act = h('div', { class: 'act' });
    fill(main, head, body, act);
    els = { main, head, body, act };
    actKey = null;
  }

  function input(placeholder, max, onSubmit, btnText, primary) {
    const inp = h('input', { type: 'text', maxlength: String(max), placeholder, autocomplete: 'off' });
    const send = async () => {
      const v = inp.value.trim();
      const j = await onSubmit(v);
      if (j && j.ok) inp.value = '';
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } });
    const btn = h('button', { class: primary === false ? '' : 'primary', onclick: send }, btnText);
    setTimeout(() => inp.focus(), 0);
    return [inp, btn];
  }

  function descList(r) {
    if (!r.descriptions.length) return null;
    return h('ul', { class: 'desc-list' }, r.descriptions.map((d) => h('li', {},
      h('b', {}, d.name + (d.me ? ' (나)' : '')), h('span', {}, d.text), r.laps > 1 ? h('span', { class: 'lap' }, `${d.lap}바퀴`) : null)));
  }

  function wordCard(r) {
    if (r.phase === 'lobby') return null;
    if (r.phase === 'final') return null;
    if (!r.inGame) {
      return h('div', { class: 'bigcard' }, h('div', { class: 'lbl' }, r.role === 'player' ? '다음 판부터 참가합니다' : '관전 중'),
        h('div', { class: 'big', style: 'font-size:20px' }, `카테고리: ${r.category || '-'}`),
        h('div', { class: 'lbl', style: 'margin-top:6px' }, '제시어는 라운드가 끝나면 공개됩니다'));
    }
    if (r.iAmLiar) {
      return h('div', { class: 'bigcard liar' }, h('div', { class: 'lbl' }, `카테고리: ${r.category}`),
        h('div', { class: 'big' }, '당신은 라이어입니다'),
        h('div', { class: 'lbl', style: 'margin-top:6px' }, '제시어를 아는 척하며 들키지 마세요. 지목되면 제시어를 맞혀 역전할 수 있습니다.'));
    }
    return h('div', { class: 'bigcard' }, h('div', { class: 'lbl' }, `카테고리: ${r.category}`),
      h('div', { class: 'big' }, `제시어: ${r.myWord}`),
      r.settings.mode === 'fool' ? h('div', { class: 'lbl', style: 'margin-top:6px' }, '바보 모드: 라이어도 다른 제시어를 받습니다. 나도 라이어일 수 있어요!') : null);
  }

  function renderBody(r) {
    const out = [];
    if (r.phase === 'lobby') {
      out.push(h('div', { class: 'bigcard' }, h('div', { class: 'big', style: 'font-size:22px' }, '라이어 게임'),
        h('div', { class: 'lbl', style: 'margin-top:8px' }, `${r.minPlayers}명 이상 모이면 방장이 "게임 시작"을 누르세요. (지금 ${r.members.length}명)`)));
      out.push(h('div', { class: 'help' },
        h('div', {}, h('b', {}, '1. 제시어 확인'), ' - 한 명(라이어)만 제시어를 모르고 카테고리만 봅니다.'),
        h('div', {}, h('b', {}, '2. 설명'), ' - 순서대로 제시어를 한 마디씩 설명합니다. 너무 쉽게 말하면 라이어가 눈치챕니다.'),
        h('div', {}, h('b', {}, '3. 토론·투표'), ' - 누가 라이어인지 이야기하고 투표합니다. 동점이면 한 번 더 투표합니다.'),
        h('div', {}, h('b', {}, '4. 역전 기회'), ' - 라이어가 지목되면 제시어를 맞혀 역전할 수 있습니다.'),
        h('div', {}, h('b', {}, '점수'), ' - 시민 승리: 시민 전원 +1 · 라이어 승리: +3 · 라이어 역전승: +2')));
      return out;
    }
    if (r.phase === 'final') {
      out.push(h('div', { class: 'bigcard' }, h('div', { class: 'big' }, '게임 끝!'),
        h('div', { class: 'lbl', style: 'margin-top:6px' }, '방장이 "한 판 더"를 누르면 다시 시작합니다.')));
      out.push(window.GameUI.rankList(r.scoreboard));
      if (r.result) out.push(resultCard(r));
      return out;
    }
    out.push(wordCard(r));

    if (r.phase === 'describe') {
      out.push(h('div', { class: 'order-chips' }, r.speakOrder.map((p) => h('span', { class: p.current ? 'cur' : p.done ? 'done' : '' }, p.name + (p.me ? ' (나)' : '')))));
      out.push(h('div', { style: 'font-weight:700' }, r.isSpeaker ? '내 차례입니다! 제시어를 한 마디로 설명하세요.' : `${r.speaker}님이 설명하는 중…`));
      out.push(descList(r));
    } else if (r.phase === 'discuss') {
      out.push(h('div', { style: 'font-weight:700' }, r.solo ? '토론 시간 - 봇들도 채팅으로 의견을 말해요. 다 들었으면 "토론 끝내고 투표하기"를 누르세요.' : '토론 시간 - 오른쪽 채팅으로 누가 라이어인지 이야기하세요.'));
      out.push(descList(r));
    } else if (r.phase === 'vote' || r.phase === 'revote') {
      out.push(h('div', { style: 'font-weight:700' }, r.revote ? '동점입니다! 아래 사람 중에서 다시 투표하세요.' : '라이어라고 생각하는 사람을 고르세요.'));
      out.push(h('div', { class: 'vote-grid' }, r.candidates.map((c) => h('button', {
        class: r.myVote === c.idx ? 'sel' : '',
        disabled: !r.canVote || c.me,
        onclick: () => api('vote', { idx: c.idx }),
      }, c.name + (c.me ? ' (나)' : '')))));
      out.push(h('div', { class: 'muted' }, `투표 ${r.votedNames.length}/${r.voterCount}명${r.votedNames.length ? ` · 투표함: ${r.votedNames.join(', ')}` : ''}${r.canVote ? ' · 모두 투표하기 전까지 바꿀 수 있습니다' : ''}`));
      out.push(descList(r));
    } else if (r.phase === 'guess') {
      out.push(h('div', { class: 'bigcard' }, h('div', { class: 'lbl' }, '라이어로 지목된 사람'), h('div', { class: 'big' }, r.accused),
        h('div', { class: 'lbl', style: 'margin-top:6px' }, r.canGuess ? '당신이 라이어였습니다! 제시어를 맞히면 역전승입니다.' : '정답! 이제 라이어가 제시어를 맞히는 중입니다…')));
      if (r.voteCounts) out.push(voteResult(r));
    } else if (r.phase === 'reveal') {
      out.push(resultCard(r));
    }
    return out;
  }

  function voteResult(r) {
    return h('div', { class: 'muted' }, '투표 결과: ' + r.voteCounts.map((v) => `${v.name} ${v.count}표`).join(', '));
  }

  function resultCard(r) {
    const res = r.result;
    if (!res) return null;
    return h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
      h('div', { class: `bigcard win-${res.winner}` },
        h('div', { class: 'big' }, res.label),
        h('div', { class: 'lbl', style: 'margin-top:6px' }, res.reason)),
      h('div', { class: 'kv' },
        h('span', { class: 'k' }, '라이어'), h('span', { class: 'v' }, res.liar),
        h('span', { class: 'k' }, '제시어'), h('span', { class: 'v' }, res.word),
        res.liarWord ? h('span', { class: 'k' }, '라이어 제시어') : null, res.liarWord ? h('span', { class: 'v' }, res.liarWord) : null,
        res.accused ? h('span', { class: 'k' }, '지목된 사람') : null, res.accused ? h('span', { class: 'v' }, res.accused) : null,
        res.guess ? h('span', { class: 'k' }, '라이어의 답') : null, res.guess ? h('span', { class: 'v' }, res.guess) : null),
      r.voteCounts ? voteResult(r) : null);
  }

  function renderAct(r) {
    const key = [r.phase, r.round, r.lap, r.speaker, r.isSpeaker, r.canGuess, r.isHost, r.settings.describe].join('|');
    if (key === actKey) return;
    actKey = key;
    const act = els.act;
    fill(act, );
    if (r.phase === 'describe' && r.isSpeaker) {
      if (r.settings.describe === 'voice') {
        act.append(h('div', { class: 'note' }, '말로 설명한 뒤 "설명 끝"을 누르세요. 한 줄 메모를 남겨도 됩니다.'),
          ...input('메모 (선택)', 60, (v) => api('describe', { text: v }), '설명 끝 (다음)'));
      } else {
        act.append(...input('제시어를 한 마디로 설명 (예: 빨갛고 맵다)', 60, (v) => api('describe', { text: v }), '설명 등록'));
      }
    } else if (r.phase === 'discuss' && r.isHost) {
      act.append(h('button', { class: 'primary', onclick: () => api('skipDiscuss') }, '토론 끝내고 투표하기'),
        r.solo ? null : h('span', { class: 'muted' }, '방장만 보이는 버튼입니다'));
    } else if (r.phase === 'guess' && r.canGuess) {
      act.append(...input('제시어를 맞혀보세요', 30, (v) => api('guess', { text: v }), '정답 제출'));
    } else if (r.phase === 'reveal' && r.isHost) {
      act.append(h('button', { class: 'primary', onclick: () => api('next') }, r.round >= r.rounds ? '최종 순위 보기' : '다음 라운드'),
        h('span', { class: 'muted' }, '잠시 뒤 자동으로 넘어갑니다'));
    }
  }

  window.PartyViews.liar = {
    render(main, r, entered) {
      if (entered || !els || els.main !== main || !main.contains(els.head)) skeleton(main);
      const phase = PHASE_NAME[r.phase] || '';
      fill(els.head, 
        h('span', { class: 'phase' }, r.phase === 'lobby' || r.phase === 'final' ? phase : `${r.round}/${r.rounds} 라운드 · ${phase}`),
        r.phase === 'describe' && r.laps > 1 ? h('span', { class: 'chip' }, `${r.lap}/${r.laps}바퀴`) : null,
        h('span', { class: 'spacer' }),
        h('span', { class: 'countdown' }));
      // 채팅·남은 시간만 바뀐 경우에는 본문을 다시 그리지 않는다 (버튼 클릭이 사라지지 않게)
      const bodyKey = JSON.stringify(Object.assign({}, r, { chat: null, remainingMs: null, spectatorNames: null, members: r.members.length }));
      if (bodyKey !== els.bodyKey) {
        els.bodyKey = bodyKey;
        fill(els.body, ...renderBody(r));
      }
      renderAct(r);
    },
  };
})();
