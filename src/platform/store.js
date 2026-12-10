// chrome.storage.local 에 계정마다 상태 하나를 통째로 저장하고, 브라우저에 딸린 설정은 따로 둔다.
// 탭 여러 개에서 동시에 시간이 들어와도 덮어쓰지 않게 쓰기를 한 줄로 세운다.

import { emptyCards } from '../core/card.js';

// 기록은 제타 계정마다 따로 둔다. 한 브라우저에서 계정을 바꾸거나 로그아웃해도 다른 계정의 기록이 보이지 않는다.
// - account: 지금 제타에 들어와 있는 계정 ID
// - state:{계정 ID}: 그 계정의 기록
// - state: 계정을 나누기 전 버전이 남긴 기록. 처음 확인된 계정으로 옮긴다.
const ACCOUNT_KEY = 'account';
const LEGACY_KEY = 'state';
// 설정. 계정이 아니라 이 브라우저에 딸린 값이라 계정별 기록과 따로 둔다.
// - enabled: 화면 오른쪽 아래의 캐릭터 팝업을 띄우고, 며칠 쉰 캐릭터의 알림을 보낸다
// - shareStats: 취향 통계에 참여한다. 기본은 꺼짐이고, 켠 사람만 서버로 프로필을 올린다
const SETTINGS_KEY = 'settings';
// 취향 통계 서버에 마지막으로 올린 프로필과 시각 { key, at }. 서버가 설치마다 하나만 두므로 브라우저에 하나만 둔다.
const STATS_SENT_KEY = 'statsSent';
// 제타가 계정 정보를 아직 적어 두지 않았을 때 쓰는 빈 자리
export const NO_ACCOUNT = 'none';
const keyOf = (account) => `state:${account}`;

async function currentKey() {
  const { [ACCOUNT_KEY]: account } = await chrome.storage.local.get(ACCOUNT_KEY);
  return account ? keyOf(account) : LEGACY_KEY;
}

// 이 키가 바뀌면 화면을 다시 그려야 한다.
export const isStateKey = (key) => key === ACCOUNT_KEY || key === LEGACY_KEY || key === SETTINGS_KEY || key.startsWith('state:');

export const DEFAULT_SETTINGS = { enabled: true, shareStats: false };

export async function loadSettings() {
  const { [SETTINGS_KEY]: saved } = await chrome.storage.local.get(SETTINGS_KEY);
  // 옛 버전은 dock 이라는 이름으로 저장했다.
  return { enabled: saved?.enabled ?? saved?.dock ?? DEFAULT_SETTINGS.enabled, shareStats: saved?.shareStats ?? DEFAULT_SETTINGS.shareStats };
}

export async function saveSettings(patch) {
  const next = { ...(await loadSettings()), ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function loadStatsSent() {
  const { [STATS_SENT_KEY]: sent } = await chrome.storage.local.get(STATS_SENT_KEY);
  return sent ?? null;
}

export const saveStatsSent = (sent) => (sent ? chrome.storage.local.set({ [STATS_SENT_KEY]: sent }) : chrome.storage.local.remove(STATS_SENT_KEY));

function emptyState() {
  return {
    // plotId 또는 아직 작품을 못 찾은 대화방은 `room:{roomId}` → { seconds, firstAt, lastAt, roomId }
    plays: {},
    // roomId → plotId
    rooms: {},
    // plotId → 작품 정보 캐시 (zeta-api.js 의 normalizePlot 결과)
    plots: {},
    // tag → { count, fetchedAt }
    tagCounts: {},
    nudges: [],
    recClicks: [],
    recommendations: null,
    lastSeenAt: 0,
    // 기록 지우기를 할 때마다 올린다. 지우기 전에 시작한 계산이 끝나면서 옛 결과를 다시 써 넣지 않게 한다.
    epoch: 0,
    // 제타 화면 안 캐릭터 카드를 언제 누구로 띄웠는지
    cards: emptyCards(),
    // 추천으로 보여 준 작품과 시각. 취향이 바뀌어도 이어 쓴다.
    shownAt: {},
    // 문구 서버와 취향 통계 서버에 보내는 무작위 설치 ID. 제타 계정과 연결되지 않는다.
    clientId: null,
    // 취향 통계 서버에서 받아 둔 집계 { cohort, cohortFor, checkedAt, failed }. 참여하지 않으면 null.
    stats: null,
  };
}

export async function load() {
  const key = await currentKey();
  const { [key]: saved } = await chrome.storage.local.get(key);
  const state = { ...emptyState(), ...saved };
  return state;
}

let queue = Promise.resolve();

// 지금 계정을 바꾼다. 바뀌었으면 true. 쓰기와 같은 줄에 세워, 진행 중인 쓰기가 다른 계정에 들어가지 않게 한다.
let knownAccount = null;
export function setAccount(id) {
  const account = id || NO_ACCOUNT;
  if (account === knownAccount) return Promise.resolve(false);
  const run = queue.then(async () => {
    const key = keyOf(account);
    const saved = await chrome.storage.local.get([ACCOUNT_KEY, LEGACY_KEY, key]);
    const previous = saved[ACCOUNT_KEY];
    if (previous === account) {
      knownAccount = account;
      return false;
    }

    const changes = { [ACCOUNT_KEY]: account };
    let migrated = false;
    if (!saved[key]) {
      // 계정을 나누기 전의 기록은 처음 확인된 진짜 계정으로 옮긴다. 그 전에 빈 자리(none)를 거쳤어도 옮긴다.
      if ((!previous || previous === NO_ACCOUNT) && saved[LEGACY_KEY] && account !== NO_ACCOUNT) {
        changes[key] = saved[LEGACY_KEY];
        migrated = true;
      } else {
        // 설치 ID 는 계정이 바뀌어도 이어 쓴다. 문구 서버의 설치당 하루 한도가 계정 수만큼 늘지 않게 한다.
        const from = previous ? keyOf(previous) : LEGACY_KEY;
        const { [from]: old } = await chrome.storage.local.get(from);
        // epoch 는 계정마다 겹치지 않는 값으로 시작한다. 앞 계정에서 시작한 계산이 이 계정에 결과를 써 넣지 않게 한다.
        changes[key] = { ...emptyState(), epoch: Date.now(), clientId: old?.clientId ?? null };
      }
    }
    await chrome.storage.local.set(changes);
    // 저장에 성공한 뒤에만 바뀐 계정을 기억한다. 실패하면 다음 메시지에서 다시 시도한다.
    knownAccount = account;
    if (migrated) await chrome.storage.local.remove(LEGACY_KEY);
    return true;
  });
  queue = run.catch(() => {});
  return run;
}

// fn 은 state 를 직접 고친다. 반환값은 그대로 돌려준다.
export function update(fn) {
  const run = queue.then(async () => {
    const key = await currentKey();
    const { [key]: saved } = await chrome.storage.local.get(key);
    const state = { ...emptyState(), ...saved };
    const result = await fn(state);
    await chrome.storage.local.set({ [key]: state });
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

// 서버에 보내는 설치 ID. 없으면 만든다.
export const installId = () => update((s) => (s.clientId ??= crypto.randomUUID()));

// 지금 계정의 기록을 모두 지운다. 옛 버전이 남긴 키까지 지우려고 통째로 바꾼다.
// 설치 ID 는 남긴다. 제타 계정과 연결되지 않는 값이고, 지우면 문구 서버의 설치당 하루 한도가 풀린다.
export async function reset() {
  await update((state) => {
    const { clientId, epoch = 0 } = state;
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, emptyState(), { clientId, epoch: Math.max(epoch + 1, Date.now()) });
  });
}

export const isPlotKey = (key) => !key.startsWith('room:');

export function tagCountMap(state) {
  return Object.fromEntries(Object.entries(state.tagCounts).map(([tag, v]) => [tag, v.count]));
}

// 작품을 찾은 기록만 남긴다.
export function resolvedPlays(state) {
  return Object.fromEntries(Object.entries(state.plays).filter(([key]) => isPlotKey(key)));
}
