// chrome.storage.local 에 상태 하나(state)를 통째로 저장한다.
// 탭 여러 개에서 동시에 시간이 들어와도 덮어쓰지 않게 쓰기를 한 줄로 세운다.

import { emptyCards } from './card.js';

const KEY = 'state';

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
    // 문구 서버에 보내는 무작위 설치 ID. 제타 계정과 연결되지 않는다.
    clientId: null,
  };
}

export async function load() {
  const { [KEY]: saved } = await chrome.storage.local.get(KEY);
  const state = { ...emptyState(), ...saved };
  return state;
}

let queue = Promise.resolve();

// fn 은 state 를 직접 고친다. 반환값은 그대로 돌려준다.
export function update(fn) {
  const run = queue.then(async () => {
    const state = await load();
    const result = await fn(state);
    await chrome.storage.local.set({ [KEY]: state });
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

// 기록을 모두 지운다. 옛 버전이 남긴 키까지 지우려고 통째로 바꾼다.
// 설치 ID 는 남긴다. 제타 계정과 연결되지 않는 값이고, 지우면 문구 서버의 설치당 하루 한도가 풀린다.
export async function reset() {
  await update((state) => {
    const { clientId, epoch = 0 } = state;
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, emptyState(), { clientId, epoch: epoch + 1 });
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
