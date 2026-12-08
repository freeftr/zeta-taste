// 취향 태그와 겹치는 작품을 고른다. 순수 함수.

// 검색에 쓸 취향 상위 태그 수
export const QUERY_TAGS = 4;
// 조합 안 작품이 이 수 이하면 끝까지 다 받는다.
export const FULL_FETCH_LIMIT = 200;
// 그보다 많으면 제타가 앞에 둔 작품만 받는다.
export const PARTIAL_FETCH = 100;
// 처음 추천할 때 아직 안 해 본 후보가 이만큼 모이면 검색을 멈춘다.
export const TARGET_CANDIDATES = 40;
// 남은 후보가 이보다 적으면 검색 다음 쪽을 더 받는다.
export const REFILL_BELOW = 20;
// 한 번 보여 준 작품은 이 기간 동안 다시 보여 주지 않는다.
export const SHOWN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
// 한 번에 보여 주는 추천 수
export const SHOW_COUNT = 10;

function combinations(items, size) {
  if (size === 0) return [[]];
  return items.flatMap((item, i) =>
    combinations(items.slice(i + 1), size - 1).map((rest) => [item, ...rest]),
  );
}

/**
 * 태그 하나로 검색하면 수만 개라 앞쪽만 보게 된다.
 * 취향 상위 태그를 겹쳐 검색하면 범위가 수십에서 수백 개로 줄어 끝까지 볼 수 있다.
 * 그래서 가장 좁은 조합(태그 세 개)부터 넓은 조합(태그 하나) 순서로 검색한다.
 * 같은 크기 안에서는 취향 순위가 높은 태그가 들어간 조합이 먼저다.
 * @param topTags 취향 순위대로 정렬된 태그
 * @returns [[tag]] 검색 순서
 */
export function buildQueries(topTags) {
  const tags = topTags.slice(0, QUERY_TAGS);
  const rank = new Map(tags.map((t, i) => [t, i]));
  const rankSum = (combo) => combo.reduce((sum, t) => sum + rank.get(t), 0);
  const queries = [];
  for (let size = Math.min(3, tags.length); size >= 1; size--) {
    queries.push(...combinations(tags, size).sort((a, b) => rankSum(a) - rankSum(b)));
  }
  return queries;
}

// 조합 안 작품 수를 보고 몇 개를 받을지 정한다.
export function fetchSize(count) {
  if (!count) return 0;
  return count <= FULL_FETCH_LIMIT ? count : PARTIAL_FETCH;
}

/**
 * @param candidates [{ id, tags, interactionCount }]
 * @param taste      computeTaste 결과
 * @param playedIds  이미 대화해 본 작품 ID 목록
 * @returns [{ ...candidate, score, matched: [tag] }] score 내림차순
 */
export function rankCandidates(candidates, taste, playedIds, limit = 10) {
  const tasteShare = new Map(taste.map((t) => [t.tag, t.share]));
  const played = new Set(playedIds);
  const seen = new Set();
  const ranked = [];

  for (const plot of candidates) {
    if (played.has(plot.id) || seen.has(plot.id)) continue;
    seen.add(plot.id);

    const matched = plot.tags.filter((tag) => tasteShare.has(tag));
    if (!matched.length) continue;

    const match = matched.reduce((sum, tag) => sum + tasteShare.get(tag), 0);
    // 인기는 로그로 눌러서, 대화 수가 많다는 이유만으로 취향이 덜 맞는 작품이 이기지 않게 한다.
    const popularity = Math.log10((plot.interactionCount ?? 0) + 10);
    ranked.push({
      ...plot,
      score: match * popularity,
      matched: matched.sort((a, b) => tasteShare.get(b) - tasteShare.get(a)),
    });
  }

  return ranked.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * "다시 찾기"를 누를 때 보여 줄 작품을 고른다.
 * 아직 안 보여 준 후보 중에서 점수가 높을수록 잘 뽑히게 무작위로 고른다.
 * 남은 후보가 모자라면 보여 준 기록을 비우고 처음부터 다시 돈다.
 * @param pool    rankCandidates 결과 (score 포함)
 * @param shown   지금까지 보여 준 작품 ID
 * @param rand    0 이상 1 미만을 돌려주는 함수. 테스트에서 고정값을 넣는다.
 * @returns { items, shown }
 */
export function pickVariety(pool, shown, count = SHOW_COUNT, rand = Math.random) {
  let seen = new Set(shown);
  let left = pool.filter((p) => !seen.has(p.id));
  if (left.length < count) {
    seen = new Set();
    left = [...pool];
  }
  const picked = [];
  while (picked.length < count && left.length) {
    const total = left.reduce((sum, p) => sum + p.score, 0);
    let r = rand() * total;
    let i = 0;
    while (i < left.length - 1 && r >= left[i].score) r -= left[i++].score;
    picked.push(left[i]);
    left.splice(i, 1);
  }
  picked.sort((a, b) => b.score - a.score);
  return { items: picked, shown: [...seen, ...picked.map((p) => p.id)] };
}

/**
 * 후보가 떨어졌을 때 이어서 받을 검색 조합. 좁은 조합은 금방 끝나니,
 * 상위 태그 두 개 조합과 태그 하나짜리 넓은 검색을 돌아가며 다음 쪽을 받는다.
 * 태그 하나짜리는 수천에서 수만 개라 사실상 끝없이 새 후보가 나온다.
 */
export function buildRefillQueries(tasteTags) {
  const pairs = combinations(tasteTags.slice(0, QUERY_TAGS), 2);
  const singles = tasteTags.slice(0, 6).map((t) => [t]);
  return [...pairs, ...singles];
}

// 태그에 + 같은 글자가 들어가도 다른 검색과 섞이지 않게 JSON 으로 만든다. 태그 순서가 바뀌어도 같은 키가 되게 정렬한다.
export const queryKey = (tags) => JSON.stringify([...tags].sort());

// 추천 캐시 키. 취향 상위 태그의 순서만 바뀌어도 캐시가 버려지지 않게 정렬한다.
export const tasteKeyOf = (tasteTags) => [...tasteTags.slice(0, QUERY_TAGS)].sort().join(',');

// 기간이 지난 "보여 준 작품" 기록을 지운다.
export function pruneShown(shownAt, now) {
  return Object.fromEntries(Object.entries(shownAt ?? {}).filter(([, at]) => now - at < SHOWN_TTL_MS));
}
