// 추천 탭. 취향에 맞는 작품을 서비스 워커에 받아 보여 준다. 검색이 오래 걸려서 저장소가 바뀌어도 저절로 다시 그리지 않는다.

import { displayTag, el, empty, plotCard, retryButton, send } from '../ui.js';

export async function render(_state, { force = false } = {}, ctx) {
  // 다시 찾을 때는 보던 목록을 지우지 않는다. 화면 높이가 출렁이지 않고, 끝나면 맨 위로 올려 바뀐 목록을 처음부터 보여 준다.
  if (force) ctx.view.classList.add('busy');
  else ctx.view.replaceChildren(empty('취향에 맞는 작품을 찾는 중이에요...'));
  const res = await send('get-recommendations', { force });
  if (!res.ok) return [empty(`추천을 불러오지 못했어요. ${res.error ?? ''}`), retryButton(() => ctx.rerender())];

  const { items, noTaste } = res.result;
  // 대화 기록이 없어 취향을 모를 때는 찾지 못했다는 말 대신 안내를 보여 준다.
  if (noTaste) return empty('대화 기록이 쌓이면 취향에 맞는 작품을 추천해 드려요.');

  const refind = el('button', {
    className: 'button small',
    textContent: '다시 찾기',
    onclick: () => {
      refind.disabled = true;
      refind.textContent = '찾는 중...';
      ctx.rerender({ force: true });
    },
  });

  return [
    el('div', { className: 'heading' }, el('h2', {}, '이런 작품은 어때요?'), refind),
    items.length
      ? el(
          'ul',
          { className: 'list' },
          items.map((plot) =>
            el(
              'li',
              {},
              plotCard(plot, { onclick: () => send('open-recommendation', { plotId: plot.id }), byPlot: true }),
              el('div', { className: 'chips' }, plot.matched.slice(0, 4).map((t) => el('span', { className: 'chip' }, displayTag(t)))),
            ),
          ),
        )
      : empty('취향에 맞는 작품을 찾지 못했어요.'),
  ];
}
