// 사이드 패널. 저장된 상태를 읽어 탭 네 개를 그린다. 계산은 src/ 의 순수 함수에 맡긴다.

import * as store from '../src/store.js';
import { computeTaste, describeType } from '../src/taste.js';
import { computeMetrics } from '../src/metrics.js';
import { daysSince, MIN_PLAY_SECONDS } from '../src/nudge.js';

const view = document.getElementById('view');
let currentTab = 'ranking';

// ── 작은 도우미 ──────────────────────────────────────

// 작품 이름과 대사는 외부에서 온 글이라 innerHTML 대신 textContent 로만 넣는다.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const send = (type, payload = {}) => chrome.runtime.sendMessage({ type, ...payload });

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h) return `${h}시간 ${m}분`;
  if (m) return `${m}분`;
  return `${seconds}초`;
}

const formatRate = (r) => (r == null ? '아직 없음' : `${Math.round(r * 100)}%`);

function formatAgo(ts) {
  const days = daysSince(ts, Date.now());
  return days === 0 ? '오늘' : `${days}일 전`;
}

const empty = (text) => el('p', { className: 'empty' }, text);

function plotCard(plot, { leading, trailing, onclick } = {}) {
  const tag = onclick ? 'button' : 'div';
  return el(
    tag,
    { className: 'card', onclick },
    leading,
    el('img', { src: plot.imageUrl ?? '', alt: '', loading: 'lazy' }),
    el(
      'div',
      { className: 'body' },
      el('div', { className: 'title' }, plot.characterName ?? '불러오는 중'),
      el('div', { className: 'muted' }, plot.name ?? ''),
    ),
    trailing,
  );
}

// ── 탭: 순위 ─────────────────────────────────────────

function renderRanking(state) {
  const plays = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.seconds - a.seconds);
  const pendingRooms = Object.keys(state.plays).length - plays.length;

  if (!plays.length) {
    return [
      empty('제타에서 대화를 시작하면 여기에 쌓여요.'),
      pendingRooms ? el('p', { className: 'muted' }, `작품을 확인하는 중인 대화방 ${pendingRooms}개`) : null,
    ];
  }

  return [
    el('h2', {}, '가장 오래 함께한 캐릭터'),
    el('p', { className: 'muted' }, '화면을 보고 있을 때만 셉니다. 90초 동안 움직임이 없으면 멈춰요.'),
    el(
      'ol',
      { className: 'list' },
      plays.map(([plotId, play], i) =>
        el(
          'li',
          {},
          plotCard(state.plots[plotId] ?? {}, {
            leading: el('span', { className: 'rank' }, String(i + 1)),
            trailing: el(
              'div',
              { className: 'time' },
              formatDuration(play.seconds),
              el('div', { className: 'muted' }, formatAgo(play.lastAt)),
            ),
          }),
        ),
      ),
    ),
    pendingRooms ? el('p', { className: 'muted' }, `작품을 확인하는 중인 대화방 ${pendingRooms}개`) : null,
  ];
}

// ── 탭: 취향 ─────────────────────────────────────────

function renderTaste(state) {
  const taste = computeTaste(store.resolvedPlays(state), state.plots, store.tagCountMap(state));
  const type = describeType(taste);
  if (!type) return empty('대화 기록이 쌓이면 취향 타입을 알려 드려요.');

  return [
    el(
      'div',
      { className: 'type' },
      el('div', { className: 'label' }, '당신은'),
      el('div', { className: 'name' }, type.name),
      el('div', { className: 'label' }, type.focus),
    ),
    el('h2', {}, '취향 태그'),
    el('p', { className: 'muted' }, '머문 시간만큼 점수를 주고, 제타에 흔한 태그(hl, 로맨스 같은)는 덜 셉니다.'),
    type.top.map((t) =>
      el(
        'div',
        { className: 'bar' },
        el('div', { className: 'row' }, el('span', {}, `#${t.tag}`), el('span', { className: 'muted' }, formatRate(t.share))),
        el('div', { className: 'track' }, el('div', { className: 'fill', style: `width:${Math.round(t.share * 100)}%` })),
      ),
    ),
  ];
}

// ── 탭: 추천 ─────────────────────────────────────────

async function renderRecommend(state, { force = false } = {}) {
  view.replaceChildren(empty('취향에 맞는 작품을 찾는 중이에요...'));
  const res = await send('get-recommendations', { force });
  if (!res?.ok) return empty(`추천을 불러오지 못했어요. ${res?.error ?? ''}`);

  const { items, searches } = res.result;
  if (!searches) return empty('대화 기록이 쌓이면 비슷한 작품을 추천해 드려요.');

  return [
    el('h2', {}, '이런 작품은 어때요?'),
    el('p', { className: 'muted' }, '취향 태그를 겹쳐서 찾고, 이미 대화한 작품은 뺐어요.'),
    el(
      'ul',
      { className: 'muted searches' },
      searches.map((s) =>
        el('li', {}, `${s.tags.map((t) => `#${t}`).join(' ')}: ${s.count.toLocaleString()}개 중 ${s.fetched}개 확인`),
      ),
    ),
    items.length
      ? el(
          'ul',
          { className: 'list' },
          items.map((plot) =>
            el(
              'li',
              {},
              plotCard(plot, {
                onclick: () => send('open-recommendation', { plotId: plot.id }),
                trailing: null,
              }),
              el('div', { className: 'chips' }, plot.matched.slice(0, 4).map((t) => el('span', { className: 'chip' }, `#${t}`))),
            ),
          ),
        )
      : empty('겹치는 작품을 찾지 못했어요.'),
    el('div', { className: 'actions' }, el('button', { className: 'button', onclick: () => render({ force: true }) }, '다시 찾기')),
  ];
}

// ── 탭: 말 걸기 ──────────────────────────────────────

function renderNudge(state) {
  const { settings } = state;
  const now = Date.now();
  const metrics = computeMetrics(state.nudges, state.recClicks, state.plays, now);
  const updateSetting = (patch) => send('update-settings', { settings: patch });

  // 말 걸기 대상과 같은 기준: 1분 넘게 대화했고, 설정한 일수 넘게 안 들어간 작품
  const paused = Object.entries(store.resolvedPlays(state))
    .filter(([, p]) => p.seconds >= MIN_PLAY_SECONDS && daysSince(p.lastAt, now) >= settings.idleDays)
    .sort(([, a], [, b]) => a.lastAt - b.lastAt)
    .slice(0, 5);

  let resetArmed = false;
  const resetButton = el('button', {
    className: 'button danger',
    textContent: '기록 지우기',
    onclick: async () => {
      if (!resetArmed) {
        resetArmed = true;
        resetButton.textContent = '한 번 더 누르면 지워져요';
        return;
      }
      await send('reset');
    },
  });

  return [
    el('h2', {}, '하다가 멈춘 작품'),
    el('p', { className: 'muted' }, `${settings.idleDays}일 넘게 안 들어간 작품의 캐릭터가 하루 한 번까지 먼저 말을 걸어요.`),
    paused.length
      ? el(
          'ul',
          { className: 'list' },
          paused.map(([plotId, play]) =>
            el(
              'li',
              {},
              plotCard(state.plots[plotId] ?? {}, {
                trailing: el('div', { className: 'muted' }, formatAgo(play.lastAt)),
              }),
            ),
          ),
        )
      : empty('아직 멈춘 작품이 없어요.'),
    el(
      'div',
      { className: 'actions' },
      el('button', { className: 'button primary', onclick: () => send('nudge-preview') }, '지금 말 걸기 미리보기'),
    ),

    el('h2', {}, '설정'),
    el(
      'label',
      { className: 'setting' },
      el('span', {}, '말 걸기 받기'),
      el('input', { type: 'checkbox', checked: settings.nudgeEnabled, onchange: (e) => updateSetting({ nudgeEnabled: e.target.checked }) }),
    ),
    el(
      'label',
      { className: 'setting' },
      el('span', {}, '며칠 쉬면 말을 걸까요'),
      el(
        'select',
        { onchange: (e) => updateSetting({ idleDays: Number(e.target.value) }) },
        [1, 3, 5, 7].map((d) => el('option', { value: String(d), selected: d === settings.idleDays }, `${d}일`)),
      ),
    ),
    el(
      'label',
      { className: 'setting' },
      el('span', {}, '말을 걸 캐릭터', el('div', { className: 'muted' }, '성별을 알 수 없는 캐릭터는 그대로 둬요')),
      el(
        'select',
        { onchange: (e) => updateSetting({ characterGender: e.target.value }) },
        [
          ['any', '상관없음'],
          ['male', '남자'],
          ['female', '여자'],
        ].map(([value, label]) => el('option', { value, selected: value === settings.characterGender }, label)),
      ),
    ),
    el(
      'label',
      { className: 'setting' },
      el('span', {}, '알림에 캐릭터 숨기기', el('div', { className: 'muted' }, '다른 사람이 화면을 볼 수 있을 때')),
      el('input', { type: 'checkbox', checked: settings.discreet, onchange: (e) => updateSetting({ discreet: e.target.checked }) }),
    ),

    el('h2', {}, '리텐션 지표'),
    el('p', { className: 'muted' }, '미리보기는 빼고 셉니다. 기록은 이 브라우저에만 있어요.'),
    el(
      'div',
      { className: 'stats' },
      stat('보낸 말 걸기', `${metrics.nudgeSent}번`),
      stat('알림 클릭률', formatRate(metrics.nudgeClickRate)),
      stat('24시간 안 복귀율', formatRate(metrics.returnRate)),
      stat('추천 전환율', formatRate(metrics.recConversionRate), `추천 클릭 ${metrics.recClicked}번 중 5분 넘게 대화`),
    ),
    el('div', { className: 'actions' }, resetButton),
  ];
}

function stat(label, value, hint) {
  return el(
    'div',
    { className: 'stat' },
    el('div', { className: 'muted' }, label),
    el('div', { className: 'value' }, value),
    hint ? el('div', { className: 'muted' }, hint) : null,
  );
}

// ── 그리기 ──────────────────────────────────────────

const renderers = {
  ranking: renderRanking,
  taste: renderTaste,
  recommend: renderRecommend,
  nudge: renderNudge,
};

async function render(options) {
  const tab = currentTab;
  const state = await store.load();
  const content = await renderers[tab](state, options);
  // 기다리는 사이 다른 탭으로 옮겼으면 그리지 않는다.
  if (tab === currentTab) view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
}

for (const button of document.querySelectorAll('[role="tab"]')) {
  button.addEventListener('click', () => {
    currentTab = button.dataset.tab;
    for (const b of document.querySelectorAll('[role="tab"]')) {
      b.setAttribute('aria-selected', String(b === button));
    }
    render();
  });
}

// 대화 중에 시간이 쌓이면 화면도 따라 바뀐다. 추천 탭은 검색을 다시 하지 않도록 직접 누를 때만 바꾼다.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.state && currentTab !== 'recommend') render();
});

render();
