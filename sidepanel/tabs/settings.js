// 설정 탭. 캐릭터 팝업과 알림을 켜고 끄는 스위치와, 취향 통계에 참여하는 스위치가 있다.
// 그 아래에서는 알림이 실제로 도착하도록 알림 상태를 보여 주고 켜는 법을 안내하며, 기록을 초기화할 수 있다.

import * as store from '../../src/platform/store.js';
import { STATS_SERVER_URL } from '../../src/core/stats.js';
import { el, send } from '../ui.js';

const RESET_CONFIRM_MS = 5000;
let resetArmedAt = 0;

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
  return el('div', { className: 'setting' }, el('div', { className: 'body' }, el('div', { className: 'title' }, title), el('p', { className: 'muted' }, note)), button);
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

// 취향 통계 참여. 기본은 꺼짐이다. 무엇을 보내는지 스위치 옆에 그대로 적는다.
function statsSettings(settings) {
  if (!STATS_SERVER_URL) return null;
  return switchRow({
    title: '취향 통계에 참여',
    note: '즐겨 보는 태그 5개와 오래 본 작품 5개를 이름 없이 보내고, 같은 취향의 사람들이 오래 본 작품을 받아 봐요. 대화 내용, 제타 계정, 정확한 시간은 보내지 않아요. 끄면 서버에서 바로 지워요.',
    checked: settings.shareStats,
    onchange: (on) => send('set-settings', { settings: { shareStats: on } }),
  });
}

// 초기화는 두 번 눌러야 한다. 확인 단계는 화면을 다시 그려도 유지하고 5초 뒤 풀린다. 대화 중에는 15초마다 화면이 다시 그려지기 때문이다.
function resetButton(ctx) {
  const armed = () => Date.now() - resetArmedAt < RESET_CONFIRM_MS;
  const button = el('button', {
    className: 'button danger',
    textContent: armed() ? '한 번 더 누르면 초기화돼요' : 'MBTI 초기화',
    onclick: async () => {
      if (!armed()) {
        resetArmedAt = Date.now();
        button.textContent = '한 번 더 누르면 초기화돼요';
        setTimeout(() => ctx.isCurrent('nudge') && ctx.rerender(), RESET_CONFIRM_MS);
        return;
      }
      // 지운 기록으로 만든 공유 카드 같은 것이 남아 보이지 않게 함께 지운다.
      ctx.forgetAll();
      await send('reset');
    },
  });
  return button;
}

export async function render(_state, _options, ctx) {
  const level = await chrome.notifications.getPermissionLevel();
  const settings = await store.loadSettings();
  const fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
  return [
    dockSettings(settings, fileAccess),
    statsSettings(settings),
    el('h2', {}, '알림 상태'),
    notificationStatus(level),
    el(
      'section',
      { className: 'manage' },
      el('h2', {}, 'MBTI 초기화'),
      el('p', { className: 'muted' }, '머문 시간, 순위, Zeta MBTI, 추천과 알림 기록을 모두 지우고 처음부터 다시 쌓아요. 되돌릴 수 없어요.'),
      el('div', { className: 'actions' }, resetButton(ctx)),
    ),
  ];
}

export function forget() {
  resetArmedAt = 0;
}
