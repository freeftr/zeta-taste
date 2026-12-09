// Zeta MBTI 탭. 머문 시간으로 계산한 취향 타입과 태그 비율, 같은 취향의 사람들, 그리고 공유 카드 구역을 보여 준다.

import * as store from '../../src/platform/store.js';
import { computeTaste, describeType } from '../../src/core/taste.js';
import { STATS_SERVER_URL, cohortStale, statsProfile, tagsKey } from '../../src/core/stats.js';
import { displayTag, el, firstGuide, formatRate, plotCard, send } from '../ui.js';
import * as shareSection from '../share-section.js';

const COHORT_TAGS = 3;
const COHORT_PLOTS = 5;

// 같은 태그를 즐겨 보는 사람들의 집계. 참여를 켠 사람에게만 보인다.
// 집계는 서비스 워커가 받아 계정 기록(state.stats)에 적어 둔다. 여기서는 그것을 읽어 그리고, 낡았으면 새로 받아 달라고만 한다.
function cohortSection(state, settings) {
  if (!STATS_SERVER_URL) return null;
  const heading = el('h2', {}, '같은 취향의 사람들');
  if (!settings.shareStats) {
    return [heading, el('p', { className: 'muted' }, '설정 탭에서 "취향 통계에 참여"를 켜면, 같은 태그를 즐겨 보는 사람들이 오래 본 작품을 볼 수 있어요.')];
  }
  const profile = statsProfile(store.resolvedPlays(state), state.plots, store.tagCountMap(state));
  if (!profile) return null;
  // 결과가 저장소에 적히면 화면이 다시 그려진다.
  if (cohortStale(state.stats, tagsKey(profile), Date.now())) send('sync-stats');

  const cohort = state.stats?.cohort;
  if (!cohort) return [heading, el('p', { className: 'muted' }, state.stats?.failed ? '통계를 불러오지 못했어요. 잠시 뒤 다시 불러와요.' : '통계를 불러오는 중이에요...')];
  if (!cohort.ready || !cohort.tags.length) {
    return [heading, el('p', { className: 'muted' }, '아직 참여한 사람이 적어서 보여 드릴 수 없어요. 사람이 모이면 여기에 나타나요.')];
  }
  // 이미 대화한 작품과 지워진 작품은 뺀다.
  const plots = cohort.plots.filter((p) => !state.plays[p.id] && state.plots[p.id]?.name && !state.plots[p.id].gone).slice(0, COHORT_PLOTS);
  return [
    heading,
    cohort.tags.slice(0, COHORT_TAGS).map((t) => el('p', { className: 'cohort' }, `참여자의 ${formatRate(t.share)}가 `, el('b', {}, displayTag(t.tag)), ' 작품을 즐겨 봐요')),
    plots.length
      ? [
          el('h3', {}, `${displayTag(cohort.plotsTag)} 취향인 사람들이 오래 본 작품`),
          el(
            'ul',
            { className: 'list' },
            plots.map((p) =>
              el(
                'li',
                {},
                plotCard(state.plots[p.id], {
                  byPlot: true,
                  onclick: () => send('open-recommendation', { plotId: p.id }),
                  trailing: el('span', { className: 'muted', title: '이 태그를 즐겨 보는 사람 가운데 이 작품을 오래 본 사람의 비율' }, `${formatRate(p.rate)}가 봤어요`),
                }),
              ),
            ),
          ),
        ]
      : null,
  ];
}

export async function render(state, _options, ctx) {
  const type = describeType(computeTaste(store.resolvedPlays(state), state.plots, store.tagCountMap(state)));
  // 처음 여는 탭이라, 기록이 없으면 무엇을 하면 되는지부터 알려 준다.
  if (!type) return firstGuide();
  const settings = await store.loadSettings();

  return [
    el('div', { className: 'type' }, el('div', { className: 'label' }, '당신은'), el('div', { className: 'name' }, type.name), el('div', { className: 'label' }, type.focus)),
    el('h2', {}, '취향 태그'),
    type.top.map((t) =>
      el(
        'div',
        { className: 'bar' },
        el('div', { className: 'row' }, el('span', {}, displayTag(t.tag)), el('span', { className: 'muted' }, formatRate(t.share))),
        el('div', { className: 'track' }, el('div', { className: 'fill', style: `width:${Math.round(t.share * 100)}%` })),
      ),
    ),
    cohortSection(state, settings),
    shareSection.render(state, type, ctx),
  ];
}

export const forget = shareSection.forget;
