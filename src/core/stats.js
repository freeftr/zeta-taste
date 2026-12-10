// 취향 통계에 올릴 프로필을 만들고, 언제 올리고 언제 다시 읽을지 정한다. 순수 계산이다.
//
// 참여를 켠 사람만 올린다. 올리는 것은 즐겨 보는 태그 몇 개(순서만)와 오래 본 작품 몇 개(본 시간은 세 구간으로)다.
// 계정 ID, 대화 내용, 정확한 시간은 올리지 않는다. 서버는 태그별로 합친 값만 돌려준다.

import { computeTaste } from './taste.js';

// 취향 통계 서버(server/infra-stats)의 함수 URL. 비어 있으면 이 기능은 화면에 나오지 않는다.
export const STATS_SERVER_URL = 'https://mdk6k2yxijxzkoru2bkz672mfe0lmokn.lambda-url.ap-northeast-2.on.aws/';

export const STATS_TAGS = 5;
export const STATS_PLOTS = 5;
const DAY = 24 * 60 * 60 * 1000;
// 프로필이 바뀌어도 하루에 한 번만 올린다. 그대로여도 한 달에 한 번은 올려, 아직 쓰는 설치임을 알린다(서버는 90일 뒤 지운다).
const UPLOAD_GAP_MS = DAY;
const REFRESH_MS = 30 * DAY;
// 받아 둔 집계는 이만큼 지나면 다시 읽는다. 실패했거나 내 태그가 바뀌었으면 더 일찍 다시 읽는다.
const COHORT_FRESH_MS = 6 * 60 * 60 * 1000;
const COHORT_RETRY_MS = 10 * 60 * 1000;
// 이보다 짧게 본 작품은 올리지 않는다. 눌러만 본 작품이 "오래 본 작품"에 섞이지 않게 한다.
const MIN_SECONDS = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 서버가 받는 태그 모양(server/src/stats.js)과 같다.
const TAG_OK = /^[^\s#]{1,20}$/u;

// 본 시간을 세 구간으로 줄인다: 10분 미만 1, 한 시간 미만 2, 그 이상 3.
export const watchLevel = (seconds) => (seconds >= 3600 ? 3 : seconds >= 600 ? 2 : 1);

/**
 * 서버에 올릴 프로필. 취향을 아직 모르면 null.
 * @param plays     { [plotId]: { seconds } }  store.resolvedPlays 의 결과
 * @param plots     { [plotId]: { tags, gone } }
 * @param tagCounts { [tag]: number }
 * @returns { tags: [태그], plots: [{ id, level }] }
 */
export function statsProfile(plays, plots, tagCounts = {}) {
  const tags = computeTaste(plays, plots, tagCounts)
    .map((t) => t.tag)
    .filter((tag) => TAG_OK.test(tag))
    .slice(0, STATS_TAGS);
  if (!tags.length) return null;
  const top = Object.entries(plays)
    .filter(([id, play]) => UUID.test(id) && plots[id] && !plots[id].gone && play.seconds >= MIN_SECONDS)
    .sort(([a, x], [b, y]) => y.seconds - x.seconds || a.localeCompare(b))
    .slice(0, STATS_PLOTS)
    .map(([id, play]) => ({ id, level: watchLevel(play.seconds) }));
  return { tags, plots: top };
}

// 프로필이 바뀌었는지 가리는 값
export const profileKey = (profile) => JSON.stringify(profile);
// 집계를 어느 태그들로 받았는지 가리는 값
export const tagsKey = (profile) => profile.tags.join(' ');

/**
 * 프로필을 올릴 때인지.
 * @param sent 마지막으로 올린 기록 { key, at }. 올린 적이 없으면 null
 */
export function uploadDue(sent, key, now) {
  if (!sent) return true;
  const age = now - sent.at;
  return sent.key === key ? age >= REFRESH_MS : age >= UPLOAD_GAP_MS;
}

/**
 * 받아 둔 집계를 다시 읽을 때인지.
 * @param stats 계정 기록의 stats { cohort, cohortFor, checkedAt, failed }
 */
export function cohortStale(stats, forTags, now) {
  const age = now - (stats?.checkedAt ?? 0);
  return age >= (stats?.failed || stats?.cohortFor !== forTags ? COHORT_RETRY_MS : COHORT_FRESH_MS);
}
