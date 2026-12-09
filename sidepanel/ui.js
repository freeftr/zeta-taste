// 사이드 패널의 탭들이 함께 쓰는 화면 조각과 도우미.

import * as store from '../src/platform/store.js';
import { tagLabel } from '../src/core/taste.js';
import { calendarDaysSince } from '../src/core/nudge.js';

// 작품 이름과 대사는 외부에서 온 글이라 innerHTML 대신 textContent 로만 넣는다.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

// 서비스 워커가 답하지 않거나 연결이 끊겨도 화면이 멈추지 않게 실패를 값으로 돌려준다.
export async function send(type, payload = {}) {
  try {
    return (await chrome.runtime.sendMessage({ type, ...payload })) ?? { ok: false, error: '응답이 없어요.' };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

export function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h) return m ? `${h}시간 ${m}분` : `${h}시간`;
  if (m) return `${m}분`;
  return `${seconds}초`;
}

export const formatRate = (r) => (r == null ? '아직 없음' : `${Math.round(r * 100)}%`);

// 자정 기준 날짜 차이로 보여 준다. 어젯밤 대화는 "어제"다.
export function formatAgo(ts) {
  const days = calendarDaysSince(ts, Date.now());
  if (days === 0) return '오늘';
  return days === 1 ? '어제' : `${days}일 전`;
}

export const empty = (text) => el('p', { className: 'empty' }, text);

export const displayTag = (tag) => `#${tagLabel(tag)}`;

export const retryButton = (onclick) => el('div', { className: 'actions' }, el('button', { className: 'button', onclick }, '다시 시도'));

// 작품을 찾은 기록을 오래 머문 순으로 늘어놓는다.
export const playsByTime = (state) => Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.seconds - a.seconds);

// 작품 정보를 아직 못 받았거나 제타에서 지워진 작품의 이름 자리에 보여 줄 말
function fallbackName(plot) {
  if (plot.gone) return '지워진 작품';
  return plot.missing ? '정보를 불러오지 못했어요' : '불러오는 중';
}

// 작품 한 줄. byPlot 이 참이면 작품 이름을 제목으로, 캐릭터 이름을 아래 줄로 둔다(작품 추천용).
export function plotCard(plot, { leading, trailing, onclick, byPlot = false } = {}) {
  const tag = onclick ? 'button' : 'div';
  const title = (byPlot ? plot.name : plot.characterName) ?? fallbackName(plot);
  const sub = (byPlot ? plot.characterName : plot.name) ?? '';
  const image = plot.characterImageUrl || plot.imageUrl;
  // 작품 이름과 캐릭터 이름이 같은 작품이 많다. 같으면 아래 줄을 그리지 않는다.
  const same = sub.replace(/\s/g, '') === title.replace(/\s/g, '');
  return el(
    tag,
    { className: 'card', onclick },
    leading,
    // 사진 주소가 없으면 깨진 이미지 표시 대신 빈 칸을 둔다.
    image ? el('img', { src: image, alt: '', loading: 'lazy' }) : el('div', { className: 'noimg' }),
    el('div', { className: 'body' }, el('div', { className: 'title', title }, title), same ? null : el('div', { className: 'muted', title: sub }, sub)),
    trailing,
  );
}

const roomListButton = () => el('button', { className: 'button', onclick: () => send('open-room-list') }, '제타 대화 목록 열기');

// 작품을 아직 모르는 대화방이 있다는 안내
export const pendingNote = (count) =>
  count
    ? el(
        'div',
        { className: 'notice' },
        el('div', { className: 'title' }, `아직 작품을 찾지 못한 대화방이 ${count}개 있어요`),
        el('p', { className: 'muted' }, '제타의 대화 목록을 한 번 열면 어떤 작품인지 찾아서 순위에 넣어요.'),
        el('div', { className: 'actions' }, roomListButton()),
      )
    : null;

// 처음 설치한 사람에게 무엇을 하면 되는지 순서대로 알려 준다.
export const firstGuide = () =>
  el(
    'div',
    { className: 'guide' },
    el('div', { className: 'title' }, '이렇게 시작해요'),
    el(
      'ol',
      {},
      el('li', {}, '제타의 대화 목록을 한 번 열어요. 지금까지 하던 대화방이 어떤 작품인지 알게 돼요.'),
      el('li', {}, '평소처럼 캐릭터와 대화해요. 머문 시간이 여기에 쌓여요.'),
      el('li', {}, '시간이 쌓이면 Zeta MBTI와 추천이 채워져요.'),
    ),
    el('div', { className: 'actions' }, roomListButton()),
  );
