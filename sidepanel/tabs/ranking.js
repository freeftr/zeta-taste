// 순위 탭. 가장 오래 함께한 캐릭터를 머문 시간 순으로 보여 준다. 누르면 하던 대화방으로 돌아간다.

import { ENSURE_PLOTS_MAX } from '../../src/core/protocol.js';
import { el, firstGuide, formatAgo, formatDuration, pendingNote, playsByTime, plotCard, send } from '../ui.js';

// 작품 정보가 없는 기록은 서비스 워커에 받아 달라고 한다. 받으면 저장소가 바뀌어 화면이 다시 그려진다.
// 같은 작품을 그릴 때마다 다시 부르지 않게 이 패널이 열려 있는 동안 한 번만 요청한다.
// 서비스 워커가 한 번에 받는 개수까지만 보내고, 나머지는 다음에 그릴 때 이어서 보낸다.
const requestedPlots = new Set();
const failedPlots = new Set();

async function requestPlots(state, plotIds, ctx) {
  const need = plotIds
    .filter((id) => !requestedPlots.has(id) && !state.plots[id]?.gone && state.plots[id]?.characterImageUrl === undefined)
    .slice(0, ENSURE_PLOTS_MAX);
  if (!need.length) return;
  need.forEach((id) => requestedPlots.add(id));
  const res = await send('ensure-plots', { plotIds: need });
  // 받지 못한 작품만 실패로 적는다. 요청이 통째로 실패했으면 보낸 것 전부다.
  const failed = res.ok ? res.result ?? [] : need;
  if (!failed.length) return;
  failed.forEach((id) => failedPlots.add(id));
  // 실패 표시는 이 탭에만 있다.
  if (ctx.isCurrent('ranking')) ctx.rerender();
}

// 받기에 실패한 작품은 "불러오는 중" 대신 못 불러왔다고 보여 준다.
const plotOf = (state, id) => state.plots[id] ?? (failedPlots.has(id) ? { missing: true } : {});

export function render(state, _options, ctx) {
  const plays = playsByTime(state);
  const pendingRooms = Object.keys(state.plays).length - plays.length;
  if (!plays.length) return pendingRooms ? [pendingNote(pendingRooms)] : [firstGuide()];
  requestPlots(state, plays.map(([id]) => id), ctx);

  return [
    el('h2', {}, '가장 오래 함께한 캐릭터'),
    el(
      'ol',
      { className: 'list' },
      plays.map(([plotId, play], i) =>
        el(
          'li',
          {},
          plotCard(plotOf(state, plotId), {
            onclick: state.plots[plotId]?.gone ? undefined : () => send('open-play', { plotId }),
            leading: el('span', { className: 'rank' }, String(i + 1)),
            trailing: el('div', { className: 'time' }, formatDuration(play.seconds), el('div', { className: 'muted' }, formatAgo(play.lastAt))),
          }),
        ),
      ),
    ),
    pendingNote(pendingRooms),
  ];
}

export function forget() {
  requestedPlots.clear();
  failedPlots.clear();
}
