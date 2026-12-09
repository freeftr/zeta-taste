// Zeta MBTI 탭. 머문 시간으로 계산한 취향 타입과 태그 비율, 그리고 공유 카드 구역을 보여 준다.

import * as store from '../../src/platform/store.js';
import { computeTaste, describeType } from '../../src/core/taste.js';
import { displayTag, el, firstGuide, formatRate } from '../ui.js';
import * as shareSection from '../share-section.js';

export function render(state, _options, ctx) {
  const type = describeType(computeTaste(store.resolvedPlays(state), state.plots, store.tagCountMap(state)));
  // 처음 여는 탭이라, 기록이 없으면 무엇을 하면 되는지부터 알려 준다.
  if (!type) return firstGuide();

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
    shareSection.render(state, type, ctx),
  ];
}

export const forget = shareSection.forget;
