// chrome.storage.local 에 상태 하나(state)를 통째로 저장한다.
// 탭 여러 개에서 동시에 시간이 들어와도 덮어쓰지 않게 쓰기를 한 줄로 세운다.

const KEY = 'state';

export const DEFAULT_SETTINGS = {
  nudgeEnabled: true,
  idleDays: 3,
  discreet: false,
  // 말 걸기를 보낼 캐릭터 성별: any, male, female
  characterGender: 'any',
};

function emptyState() {
  return {
    settings: { ...DEFAULT_SETTINGS },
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
    // 문구 서버에 보내는 무작위 설치 ID. 제타 계정과 연결되지 않는다.
    clientId: null,
  };
}

export async function load() {
  const { [KEY]: saved } = await chrome.storage.local.get(KEY);
  const state = { ...emptyState(), ...saved };
  state.settings = { ...DEFAULT_SETTINGS, ...state.settings };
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

export async function reset() {
  await update((state) => Object.assign(state, emptyState()));
}

export const isPlotKey = (key) => !key.startsWith('room:');

export function tagCountMap(state) {
  return Object.fromEntries(Object.entries(state.tagCounts).map(([tag, v]) => [tag, v.count]));
}

// 작품을 찾은 기록만 남긴다.
export function resolvedPlays(state) {
  return Object.fromEntries(Object.entries(state.plays).filter(([key]) => isPlotKey(key)));
}
