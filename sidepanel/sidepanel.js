// 사이드 패널. 저장된 상태를 읽어 탭 네 개를 그린다. 계산은 src/ 의 순수 함수에 맡긴다.

import * as store from '../src/store.js';
import { computeTaste, describeType, tagLabel } from '../src/taste.js';
import { calendarDaysSince, daysSince, IDLE_DAYS, MIN_PLAY_SECONDS } from '../src/nudge.js';
import { drawShareCard } from './share-card.js';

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

// 서비스 워커가 답하지 않거나 연결이 끊겨도 화면이 멈추지 않게 실패를 값으로 돌려준다.
async function send(type, payload = {}) {
  try {
    return (await chrome.runtime.sendMessage({ type, ...payload })) ?? { ok: false, error: '응답이 없어요.' };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h) return m ? `${h}시간 ${m}분` : `${h}시간`;
  if (m) return `${m}분`;
  return `${seconds}초`;
}

const formatRate = (r) => (r == null ? '아직 없음' : `${Math.round(r * 100)}%`);

// 자정 기준 날짜 차이로 보여 준다. 어젯밤 대화는 "어제"다.
function formatAgo(ts) {
  const days = calendarDaysSince(ts, Date.now());
  if (days === 0) return '오늘';
  return days === 1 ? '어제' : `${days}일 전`;
}

const empty = (text) => el('p', { className: 'empty' }, text);

const displayTag = (tag) => `#${tagLabel(tag)}`;

// 누르면 하던 대화방으로 돌아가는 카드에 붙이는 설정
const openPlay = (state, plotId) => (state.plots[plotId]?.gone ? undefined : () => send('open-play', { plotId }));

// 작품 정보를 아직 못 받았거나 제타에서 지워진 작품의 이름 자리에 보여 줄 말
function fallbackName(plot) {
  if (plot.gone) return '지워진 작품';
  return plot.missing ? '정보를 불러오지 못했어요' : '불러오는 중';
}

// byPlot 이 참이면 작품 이름을 제목으로, 캐릭터 이름을 아래 줄로 둔다(작품 추천용).
function plotCard(plot, { leading, trailing, onclick, byPlot = false } = {}) {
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
    el(
      'div',
      { className: 'body' },
      el('div', { className: 'title', title }, title),
      same ? null : el('div', { className: 'muted', title: sub }, sub),
    ),
    trailing,
  );
}

// 작품 정보가 없는 기록은 서비스 워커에 받아 달라고 한다. 받으면 저장소가 바뀌어 화면이 다시 그려진다.
// 같은 작품을 그릴 때마다 다시 부르지 않게 이 패널이 열려 있는 동안 한 번만 요청한다.
// 서비스 워커가 한 번에 20개까지만 받으니 그만큼만 보내고, 나머지는 다음에 그릴 때 이어서 보낸다.
const ENSURE_PLOTS_MAX = 20;
const requestedPlots = new Set();
const failedPlots = new Set();
async function requestPlots(state, plotIds) {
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
  if (currentTab !== 'recommend') render();
}

// 받기에 실패한 작품은 "불러오는 중" 대신 못 불러왔다고 보여 준다.
const plotOf = (state, id) => state.plots[id] ?? (failedPlots.has(id) ? { missing: true } : {});

const roomListButton = () =>
  el('button', { className: 'button', onclick: () => send('open-room-list') }, '제타 대화 목록 열기');

const pendingNote = (count) =>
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
const firstGuide = () =>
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

// ── 탭: 순위 ─────────────────────────────────────────

function renderRanking(state) {
  const plays = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.seconds - a.seconds);
  const pendingRooms = Object.keys(state.plays).length - plays.length;

  if (!plays.length) {
    return pendingRooms ? [pendingNote(pendingRooms)] : [firstGuide()];
  }
  requestPlots(state, plays.map(([id]) => id));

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
            onclick: openPlay(state, plotId),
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
    pendingNote(pendingRooms),
  ];
}

// ── 탭: 취향 ─────────────────────────────────────────

// 만든 공유 카드. 대화 중에는 화면이 15초마다 다시 그려지므로 탭을 다시 그려도 남게 모듈에 둔다.
let shareCard = null; // { url, blob }
let shareMessage = '';

function clearShareCard() {
  if (shareCard) URL.revokeObjectURL(shareCard.url);
  shareCard = null;
  shareMessage = '';
}

// 공유 카드 구역: 만들기 버튼, 만든 카드 미리보기, 저장과 복사
function shareSection(state, type) {
  const plays = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.seconds - a.seconds);
  // 가장 오래 함께한 캐릭터. 지워진 작품이나 정보를 못 받은 작품은 건너뛴다.
  const top = plays.find(([id]) => state.plots[id]?.characterName && !state.plots[id].gone);

  const make = el('button', {
    className: 'button primary',
    textContent: shareCard ? '다시 만들기' : '내 ZBTI 공유하기',
    onclick: async () => {
      make.disabled = true;
      make.textContent = '만드는 중...';
      clearShareCard();
      try {
        const plot = top && state.plots[top[0]];
        const blob = await drawShareCard({
          type,
          tags: type.top.map((t) => ({ label: displayTag(t.tag), share: t.share })),
          character: plot && {
            name: plot.characterName,
            imageUrl: plot.characterImageUrl || plot.imageUrl,
            duration: formatDuration(top[1].seconds),
          },
        });
        shareCard = { blob, url: URL.createObjectURL(blob) };
      } catch (error) {
        shareMessage = `카드를 만들지 못했어요. ${error?.message ?? ''}`;
      }
      render();
    },
  });

  const note = el('p', { className: 'muted note' }, shareMessage);
  const say = (text) => {
    shareMessage = text;
    note.textContent = text;
  };

  return [
    el('div', { className: 'actions' }, make),
    shareCard && el('img', { className: 'share-card', src: shareCard.url, alt: `${type.name} 공유 카드` }),
    shareCard &&
      el(
        'div',
        { className: 'actions' },
        el('a', { className: 'button link', href: shareCard.url, download: 'zeta-mbti.png', onclick: () => say('이미지를 저장했어요.') }, '이미지 저장'),
        el(
          'button',
          {
            className: 'button',
            onclick: async () => {
              try {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': shareCard.blob })]);
                say('복사했어요. 메신저에 붙여 넣어 보세요.');
              } catch {
                say('복사하지 못했어요. 이미지 저장을 써 주세요.');
              }
            },
          },
          '이미지 복사',
        ),
      ),
    note,
  ];
}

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
    type.top.map((t) =>
      el(
        'div',
        { className: 'bar' },
        el('div', { className: 'row' }, el('span', {}, displayTag(t.tag)), el('span', { className: 'muted' }, formatRate(t.share))),
        el('div', { className: 'track' }, el('div', { className: 'fill', style: `width:${Math.round(t.share * 100)}%` })),
      ),
    ),
    shareSection(state, type),
  ];
}

// ── 탭: 추천 ─────────────────────────────────────────

async function renderRecommend(state, { force = false } = {}) {
  // 다시 찾을 때는 보던 목록을 지우지 않는다. 화면 높이가 출렁이지 않고, 끝나면 맨 위로 올려 바뀐 목록을 처음부터 보여 준다.
  if (force) view.classList.add('busy');
  else view.replaceChildren(empty('취향에 맞는 작품을 찾는 중이에요...'));
  const res = await send('get-recommendations', { force });
  const retry = el('div', { className: 'actions' }, el('button', { className: 'button', onclick: () => render() }, '다시 시도'));
  if (!res.ok) return [empty(`추천을 불러오지 못했어요. ${res.error ?? ''}`), retry];

  const { items, noTaste } = res.result;
  // 대화 기록이 없어 취향을 모를 때는 찾지 못했다는 말 대신 안내를 보여 준다.
  if (noTaste) return empty('대화 기록이 쌓이면 취향에 맞는 작품을 추천해 드려요.');

  const refind = el('button', {
    className: 'button small',
    textContent: '다시 찾기',
    onclick: () => {
      refind.disabled = true;
      refind.textContent = '찾는 중...';
      render({ force: true });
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
              plotCard(plot, {
                onclick: () => send('open-recommendation', { plotId: plot.id }),
                trailing: null,
                byPlot: true,
              }),
              el('div', { className: 'chips' }, plot.matched.slice(0, 4).map((t) => el('span', { className: 'chip' }, displayTag(t)))),
            ),
          ),
        )
      : empty('취향에 맞는 작품을 찾지 못했어요.'),
  ];
}

// ── 탭: 설정 ────────────────────────────────────────
// 사용자가 말 걸기를 끄는 설정은 없다. 우리가 보내는 알림이 실제로 도착하도록 알림 상태를 보여 주고 켜는 법을 안내한다.

function notificationStatus(level) {
  const ok = level === 'granted';
  return el(
    'div',
    { className: `notice ${ok ? 'ok' : 'off'}` },
    el('div', { className: 'title' }, ok ? '크롬 알림이 켜져 있어요' : '크롬에서 이 확장의 알림이 꺼져 있어요'),
    ok
      ? el('p', { className: 'muted' }, '그래도 알림이 안 보이면 맥의 시스템 설정 > 알림 > Google Chrome 에서 알림 허용을 켜 주세요. 집중 모드가 켜져 있어도 알림이 숨겨져요.')
      : el('p', { className: 'muted' }, '크롬 주소창에 chrome://extensions 를 열고 나의 Zeta MBTI의 세부정보에서 알림을 다시 허용해 주세요. 맥의 시스템 설정 > 알림 > Google Chrome 도 함께 확인해 주세요.'),
  );
}

// 켜고 끄는 스위치 한 줄
function switchRow({ title, note, checked, disabled = false, onchange }) {
  const button = el('button', {
    className: 'switch',
    role: 'switch',
    disabled,
    onclick: async () => {
      button.disabled = true;
      await onchange(button.getAttribute('aria-checked') !== 'true');
      button.disabled = false;
    },
  });
  button.setAttribute('aria-checked', String(checked));
  button.setAttribute('aria-label', title);
  return el(
    'div',
    { className: 'setting' },
    el('div', { className: 'body' }, el('div', { className: 'title' }, title), el('p', { className: 'muted' }, note)),
    button,
  );
}

const ALL_SITES = { origins: ['<all_urls>'] };
let settingsMessage = '';

// 제타 화면 오른쪽 아래에 떠 있는 캐릭터 버튼을 끄고 켠다.
function dockSettings(settings, fileAccess) {
  return [
    el('h2', {}, '캐릭터 버튼'),
    switchRow({
      title: '제타에서 보기',
      note: '마지막에 대화한 캐릭터의 얼굴을 제타 화면 오른쪽 아래에 띄워요.',
      checked: settings.dock,
      onchange: (on) => send('set-settings', { settings: { dock: on } }),
    }),
    switchRow({
      title: '다른 사이트에서도 보기',
      note: '어느 사이트에서든 오른쪽 아래에 얼굴이 떠요. 켜면 크롬이 모든 사이트에 대한 권한을 물어봐요. 버튼을 그리는 데만 쓰고 페이지 내용은 읽지 않아요.',
      checked: settings.dock && settings.anywhere,
      disabled: !settings.dock,
      onchange: async (on) => {
        settingsMessage = '';
        // 권한은 누른 직후에만 물을 수 있어서 서비스 워커가 아니라 여기서 묻는다.
        if (on && !(await chrome.permissions.request(ALL_SITES).catch(() => false))) {
          settingsMessage = '권한을 허락하지 않아 켜지 못했어요.';
          render();
          return;
        }
        await send('set-settings', { settings: { anywhere: on } });
        if (!on) await chrome.permissions.remove(ALL_SITES).catch(() => false);
        render();
      },
    }),
    settingsMessage ? el('p', { className: 'muted note' }, settingsMessage) : null,
    // 내 컴퓨터의 파일을 연 탭은 크롬에서 따로 허락해야 한다. 확장이 대신 켤 수 없어 방법만 알려 준다.
    settings.dock && settings.anywhere && !fileAccess
      ? el('p', { className: 'muted note' }, '내 컴퓨터의 HTML 파일을 연 탭에서도 보려면 chrome://extensions 에서 나의 Zeta MBTI의 세부정보를 열고 "파일 URL에 대한 액세스 허용"을 켜 주세요. 새 탭과 크롬 설정 화면에는 띄울 수 없어요.')
      : null,
  ];
}

const RESET_CONFIRM_MS = 5000;
let resetArmedAt = 0;
let previewMessage = '';

async function renderNudge(state) {
  const level = await chrome.notifications.getPermissionLevel();
  const settings = await store.loadSettings();
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
  const now = Date.now();
  const plays = store.resolvedPlays(state);

  // 말 걸기 대상과 같은 기준: 1분 넘게 대화했고, 정해진 일수 넘게 안 들어간 작품
  const paused = Object.entries(plays)
    // 제타에서 지워진 작품은 말을 걸 수 없으니 뺀다.
    .filter(([id, p]) => p.seconds >= MIN_PLAY_SECONDS && daysSince(p.lastAt, now) >= IDLE_DAYS && !state.plots[id]?.gone)
    .sort(([, a], [, b]) => a.lastAt - b.lastAt)
    .slice(0, 5);

  requestPlots(state, paused.map(([id]) => id));

  // 확인 단계는 화면을 다시 그려도 유지하고 5초 뒤 풀린다. 대화 중에는 15초마다 화면이 다시 그려지기 때문이다.
  const armed = Date.now() - resetArmedAt < RESET_CONFIRM_MS;
  const resetButton = el('button', {
    className: 'button danger',
    textContent: armed ? '한 번 더 누르면 초기화돼요' : 'MBTI 초기화',
    onclick: async () => {
      if (Date.now() - resetArmedAt >= RESET_CONFIRM_MS) {
        resetArmedAt = Date.now();
        resetButton.textContent = '한 번 더 누르면 초기화돼요';
        setTimeout(() => currentTab === 'nudge' && render(), RESET_CONFIRM_MS);
        return;
      }
      resetArmedAt = 0;
      requestedPlots.clear();
      failedPlots.clear();
      await send('reset');
    },
  });

  const previewNote = el('p', { className: 'muted note' }, previewMessage);
  const previewButton = el('button', {
    className: 'button primary',
    textContent: '알림 미리보기',
    onclick: async () => {
      previewButton.disabled = true;
      const res = await send('nudge-preview');
      previewButton.disabled = false;
      if (!res.ok) previewMessage = `알림을 보내지 못했어요. ${res.error ?? ''}`;
      else if (!res.result) previewMessage = '1분 넘게 대화한 캐릭터가 생기면 미리볼 수 있어요.';
      else previewMessage = `${state.plots[res.result]?.characterName ?? '캐릭터'}의 알림을 보냈어요. 안 보이면 위 안내를 확인해 주세요.`;
      previewNote.textContent = previewMessage;
    },
  });

  return [
    dockSettings(settings, fileAccess),

    el('h2', {}, '알림 상태'),
    notificationStatus(level),
    el(
      'div',
      { className: 'actions' },
      previewButton,
    ),
    previewNote,

    el('h2', {}, '아직 기다리고 있어요!'),
    paused.length
      ? el(
          'ul',
          { className: 'list' },
          paused.map(([plotId, play]) =>
            el(
              'li',
              {},
              plotCard(plotOf(state, plotId), {
                onclick: openPlay(state, plotId),
                trailing: el('div', { className: 'time' }, `${daysSince(play.lastAt, now)}일째`),
              }),
            ),
          ),
        )
      : empty('기다리는 캐릭터가 아직 없어요.'),

    el(
      'section',
      { className: 'manage' },
      el('h2', {}, 'MBTI 초기화'),
      el('p', { className: 'muted' }, '머문 시간, 순위, Zeta MBTI, 추천과 알림 기록을 모두 지우고 처음부터 다시 쌓아요. 되돌릴 수 없어요.'),
      el('div', { className: 'actions' }, resetButton),
    ),
  ];
}

// ── 그리기 ──────────────────────────────────────────

const renderers = {
  ranking: renderRanking,
  taste: renderTaste,
  recommend: renderRecommend,
  nudge: renderNudge,
};

// 요청마다 번호를 매겨, 늦게 끝난 옛 요청이 화면을 덮지 않게 한다.
let renderSeq = 0;

async function render(options) {
  const seq = ++renderSeq;
  const tab = currentTab;
  let content;
  try {
    const state = await store.load();
    content = await renderers[tab](state, options);
  } catch (error) {
    content = [
      empty(`화면을 그리지 못했어요. ${error?.message ?? ''}`),
      el('div', { className: 'actions' }, el('button', { className: 'button', onclick: () => render() }, '다시 시도')),
    ];
  }
  if (seq !== renderSeq || tab !== currentTab) return;
  view.classList.remove('busy');
  view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  if (options?.force) window.scrollTo(0, 0);
}

for (const button of document.querySelectorAll('[role="tab"]')) {
  button.addEventListener('click', () => {
    currentTab = button.dataset.tab;
    window.scrollTo(0, 0);
    for (const b of document.querySelectorAll('[role="tab"]')) {
      b.setAttribute('aria-selected', String(b === button));
      b.tabIndex = b === button ? 0 : -1;
    }
    view.setAttribute('aria-labelledby', button.id);
    render();
  });
}

// 대화 중에 시간이 쌓이면 화면도 따라 바뀐다. 추천 탭은 검색을 다시 하지 않도록 직접 누를 때만 바꾼다.
// 알림을 껐다 켜면 설정 탭을 다시 그린다.
chrome.notifications.onPermissionLevelChanged.addListener(() => {
  if (currentTab === 'nudge') render();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.keys(changes).some(store.isStateKey)) return;
  // 제타 계정이 바뀌면 다른 사람의 기록이 남아 보이지 않게 어느 탭이든 바로 다시 그린다.
  if (changes.account) {
    requestedPlots.clear();
    failedPlots.clear();
    resetArmedAt = 0;
    previewMessage = '';
    clearShareCard();
    render();
    return;
  }
  if (currentTab !== 'recommend') render();
});

render();

// 탭 목록에서는 좌우 화살표로 옮겨 다닌다.
document.querySelector('[role="tablist"]').addEventListener('keydown', (event) => {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  next.focus();
  next.click();
});
