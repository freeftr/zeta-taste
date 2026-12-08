// 사이드 패널. 저장된 상태를 읽어 탭 네 개를 그린다. 계산은 src/ 의 순수 함수에 맡긴다.

import * as store from '../src/store.js';
import { computeTaste, describeType, tagLabel } from '../src/taste.js';
import { calendarDaysSince } from '../src/nudge.js';
import { drawKakaoCard, drawShareCard } from './share-card.js';

const view = document.getElementById('view');
let currentTab = 'taste';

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
let shareTargets = false; // 공유 창이 없을 때 올릴 곳 버튼을 보여 줄지
const SHARE_TEXT = '나의 Zeta MBTI';

function clearShareCard() {
  if (shareCard) URL.revokeObjectURL(shareCard.url);
  shareCard = null;
  shareMessage = '';
  shareTargets = false;
}

// 공유 카드 구역: 만들기 버튼, 만든 카드 미리보기, 공유하기와 이미지 저장
function shareSection(state, type) {
  const plays = Object.entries(store.resolvedPlays(state)).sort(([, a], [, b]) => b.seconds - a.seconds);
  // 가장 오래 함께한 캐릭터. 지워진 작품이나 정보를 못 받은 작품은 건너뛴다.
  const top = plays.find(([id]) => state.plots[id]?.characterName && !state.plots[id].gone);

  const make = el('button', {
    className: 'button primary share-make',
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
          // 가장 오래 본 작품 다섯 개. 지워졌거나 이름을 모르는 작품은 뺀다.
          works: plays
            .map(([id]) => state.plots[id])
            .filter((p) => p?.name && !p.gone)
            .slice(0, 5)
            .map((p) => ({ name: p.name, imageUrl: p.imageUrl || p.characterImageUrl })),
        });
        shareCard = { blob, url: URL.createObjectURL(blob) };
      } catch (error) {
        shareMessage = '카드를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.';
      }
      render();
    },
  });

  const note = el('p', { className: 'muted note' }, shareMessage);
  const say = (text) => {
    shareMessage = text;
    note.textContent = text;
  };

  // 이미지를 클립보드에 넣는다. 공유 창이 없는 환경에서 붙여 넣어 올릴 수 있게 한다.
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': shareCard.blob })]);
      return true;
    } catch {
      return false;
    }
  };

  // 공유하기: 이미지를 복사해 두고 올릴 곳을 고르게 한다.
  // 웹에서는 카카오톡, X, 인스타그램에 이미지를 바로 실어 보낼 방법이 없어서, 복사해 둔 이미지를 붙여 넣게 한다.
  const share = async () => {
    shareTargets = true;
    shareMessage = (await copy())
      ? '이미지를 복사했어요. 올릴 곳을 고르고 붙여 넣어 주세요.'
      : '이미지를 복사하지 못했어요. 이미지 저장을 눌러 파일로 올려 주세요.';
    render();
  };

  // 운영체제의 공유 창(에어드롭, 메시지, 메일 등). 지원하는 환경에서만 버튼을 보여 준다.
  const file = shareCard && new File([shareCard.blob], 'zeta-mbti.png', { type: 'image/png' });
  const canSystemShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  const systemShare = async () => {
    try {
      await navigator.share({ files: [file], title: SHARE_TEXT });
    } catch (error) {
      if (error?.name !== 'AbortError') say('공유 창을 열지 못했어요. 이미지 저장을 써 주세요.');
    }
  };

  // 카카오톡: 공유 페이지를 새 탭으로 열고 카카오톡용 그림을 넘긴다. 거기서 친구나 채팅방을 골라 보낸다.
  const kakao = async () => {
    say('카카오톡 공유 창을 여는 중이에요...');
    try {
      const plot = top && state.plots[top[0]];
      const image = await drawKakaoCard({
        type,
        character: plot && { name: plot.characterName, imageUrl: plot.characterImageUrl || plot.imageUrl },
      });
      const tags = type.top.slice(0, 3).map((t) => displayTag(t.tag)).join(' ');
      const res = await send('share-kakao', { ...image, title: `나는 ${type.name}`, description: `${tags} 취향이래요. 제타에서 머문 시간으로 알아봤어요.` });
      say(res.ok ? '새 탭에서 "카카오톡으로 보내기"를 눌러 주세요.' : '카카오톡 공유 창을 열지 못했어요. 이미지 저장을 써 주세요.');
    } catch {
      say('카카오톡 공유 창을 열지 못했어요. 이미지 저장을 써 주세요.');
    }
  };

  // X: 글쓰기 창을 새 탭으로 열고 카드 그림을 첨부해 둔다. 올리기는 사용자가 직접 누른다.
  const postToX = async () => {
    say('X 글쓰기 창을 여는 중이에요...');
    const copied = await copy();
    const dataUrl = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(shareCard.blob);
    });
    const res = await send('share-x', { dataUrl, text: `나는 ${type.name}! #Zeta #나의ZetaMBTI` });
    if (res.ok && res.result?.attached) say('X 글쓰기 창에 카드를 넣어 두었어요. 올리기만 누르면 돼요.');
    else say(copied ? 'X 글쓰기 창을 열었어요. 카드가 안 보이면 붙여 넣어 주세요.' : 'X 글쓰기 창을 열었어요. 이미지 저장으로 받은 파일을 올려 주세요.');
  };

  const target = (label, url, hint) =>
    el('button', {
      className: 'button small',
      textContent: label,
      onclick: async () => {
        const copied = await copy();
        if (url) chrome.tabs.create({ url });
        say(copied ? hint : '이미지를 복사하지 못했어요. 이미지 저장을 눌러 파일로 올려 주세요.');
      },
    });

  return [
    el('div', { className: 'actions' }, make),
    shareCard && el('img', { className: 'share-card', src: shareCard.url, alt: `${type.name} 공유 카드` }),
    shareCard &&
      el(
        'div',
        { className: 'actions share-main' },
        el('button', { className: 'button primary', onclick: share }, '공유하기'),
        el('a', { className: 'button link', href: shareCard.url, download: 'zeta-mbti.png', onclick: () => say('이미지를 저장했어요.') }, '이미지 저장'),
      ),
    shareCard &&
      shareTargets &&
      el(
        'div',
        { className: 'actions share-targets' },
        el('button', { className: 'button small', onclick: kakao }, '카카오톡'),
        el('button', { className: 'button small', onclick: postToX }, 'X'),
        target('인스타그램', 'https://www.instagram.com/', '인스타 스토리는 휴대폰에서만 올릴 수 있어요. 이미지 저장으로 받아 휴대폰에서 올려 주세요.'),
        canSystemShare && el('button', { className: 'button small', onclick: systemShare }, '다른 앱'),
      ),
    note,
  ];
}

function renderTaste(state) {
  const taste = computeTaste(store.resolvedPlays(state), state.plots, store.tagCountMap(state));
  const type = describeType(taste);
  // 처음 여는 탭이라, 기록이 없으면 무엇을 하면 되는지부터 알려 준다.
  if (!type) return firstGuide();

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
// 캐릭터 팝업과 알림을 켜고 끄는 스위치가 하나 있다. 그 아래에서는 알림이 실제로 도착하도록 알림 상태를 보여 주고 켜는 법을 안내한다.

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

// 캐릭터 팝업과 알림을 스위치 하나로 켜고 끈다. 기본은 켜짐이다.
function dockSettings(settings, fileAccess) {
  return [
    switchRow({
      title: '캐릭터 팝업 및 알림 활성화',
      note: '마지막에 대화한 캐릭터가 화면 오른쪽 아래에 떠 있고, 며칠 쉬면 알림으로 말을 걸어요.',
      checked: settings.enabled,
      onchange: (on) => send('set-settings', { settings: { enabled: on } }),
    }),
    // 내 컴퓨터의 파일을 연 탭은 크롬에서 따로 허락해야 한다. 확장이 대신 켤 수 없어 방법만 알려 준다.
    settings.enabled && !fileAccess
      ? el('p', { className: 'muted note' }, '내 컴퓨터의 HTML 파일을 연 탭에서도 보려면 chrome://extensions 에서 나의 Zeta MBTI의 세부정보를 열고 "파일 URL에 대한 액세스 허용"을 켜 주세요. 새 탭과 크롬 설정 화면에는 띄울 수 없어요.')
      : null,
  ];
}

const RESET_CONFIRM_MS = 5000;
let resetArmedAt = 0;

async function renderNudge() {
  const level = await chrome.notifications.getPermissionLevel();
  const settings = await store.loadSettings();
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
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
      // 지운 기록으로 만든 공유 카드가 남아 보이지 않게 함께 지운다.
      clearShareCard();
      await send('reset');
    },
  });

  return [
    dockSettings(settings, fileAccess),

    el('h2', {}, '알림 상태'),
    notificationStatus(level),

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

function selectTab(button) {
  currentTab = button.dataset.tab;
  window.scrollTo(0, 0);
  for (const b of document.querySelectorAll('[role="tab"]')) {
    b.setAttribute('aria-selected', String(b === button));
    b.tabIndex = b === button ? 0 : -1;
  }
  view.setAttribute('aria-labelledby', button.id);
  return render();
}

for (const button of document.querySelectorAll('[role="tab"]')) {
  button.addEventListener('click', () => selectTab(button));
}

// 캐릭터 버튼에서 "자세히 보기"나 "공유하기"를 눌러 열렸으면 그 탭을 보여 주고, 공유면 카드를 바로 만든다.
const INTENT_FRESH_MS = 10_000;

async function applyIntent() {
  const { panelIntent } = await chrome.storage.session.get('panelIntent').catch(() => ({}));
  if (!panelIntent) return false;
  await chrome.storage.session.remove('panelIntent').catch(() => {});
  if (Date.now() - panelIntent.at > INTENT_FRESH_MS) return false;
  const button = document.querySelector(`[role="tab"][data-tab="${panelIntent.tab}"]`);
  if (!button) return false;
  await selectTab(button);
  if (panelIntent.share && !shareCard) view.querySelector('.share-make')?.click();
  return true;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.panelIntent?.newValue) applyIntent();
});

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
    clearShareCard();
    render();
    return;
  }
  if (currentTab !== 'recommend') render();
});

applyIntent().then((applied) => applied || render());

// 탭 목록에서는 좌우 화살표로 옮겨 다닌다.
document.querySelector('[role="tablist"]').addEventListener('keydown', (event) => {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const next = tabs[(tabs.indexOf(document.activeElement) + step + tabs.length) % tabs.length];
  next.focus();
  next.click();
});
