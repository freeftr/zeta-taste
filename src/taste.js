// 체류 시간으로 취향 태그를 계산한다. chrome API 를 쓰지 않는 순수 함수만 둔다.

// 제타 공개 작품 수 추정치. 가장 흔한 태그(bl)만 약 35만 개라 그보다 넉넉히 잡았다.
// 정확한 값이 아니어도 태그끼리 상대 비교만 되면 충분하다.
export const TOTAL_PLOTS_ESTIMATE = 500_000;

// 작품 수를 아직 모르는 태그에 줄 기본 가중치
const UNKNOWN_IDF = 1.5;
const MIN_IDF = 0.1;

export function normalizeTag(raw) {
  // NFKC 로 전각 ＃ 와 전각 영문을 맞춘다. "# 인외" 처럼 # 뒤에 공백이 낀 태그도 있어 # 를 뗀 뒤 한 번 더 다듬는다.
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/\u200b/g, '')
    .trim()
    .replace(/^#+/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

// 제작자가 자기 아이디나 닉네임을 태그로 다는 경우가 많아 뺀다.
export function cleanTags(hashtags, creatorNames = []) {
  const creators = new Set(creatorNames.map(normalizeTag));
  const tags = new Set();
  for (const raw of hashtags ?? []) {
    const tag = normalizeTag(raw);
    if (tag && !creators.has(tag)) tags.add(tag);
  }
  return [...tags];
}

// 흔한 태그일수록 취향을 덜 설명한다. hl(약 20만 작품)은 0.9, 인외(약 4만)는 2.6 정도가 된다.
export function tagWeight(count) {
  // 작품 수를 모르거나 0 으로 온 태그(검색이 실패했거나 방금 생긴 태그)는 기본 가중치로 본다.
  // 0 을 그대로 쓰면 가중치가 13 까지 올라 다른 태그를 압도한다.
  if (!(count > 0)) return UNKNOWN_IDF;
  return Math.max(MIN_IDF, Math.log(TOTAL_PLOTS_ESTIMATE / (count + 1)));
}

/**
 * @param plays     { [plotId]: { seconds } }
 * @param plots     { [plotId]: { tags } }  tags 는 cleanTags 를 거친 값
 * @param tagCounts { [tag]: number }       태그가 붙은 제타 전체 작품 수
 * @returns [{ tag, score, share }] score 내림차순, share 는 합이 1
 */
export function computeTaste(plays, plots, tagCounts = {}) {
  const scores = new Map();
  for (const [plotId, play] of Object.entries(plays)) {
    const tags = plots[plotId]?.tags;
    if (!tags?.length || !play.seconds) continue;
    // 태그가 많은 작품이 점수를 독차지하지 않도록 시간을 태그 수로 나눈다.
    const perTag = play.seconds / tags.length;
    for (const tag of tags) {
      scores.set(tag, (scores.get(tag) ?? 0) + perTag * tagWeight(tagCounts[tag]));
    }
  }
  const total = [...scores.values()].reduce((a, b) => a + b, 0);
  return [...scores]
    .map(([tag, score]) => ({ tag, score, share: total ? score / total : 0 }))
    .sort((a, b) => b.score - a.score);
}

// 태그는 소문자로 맞춰 저장한다. 화면에는 hl, bl 같은 짧은 영문 태그만 대문자로 보여 준다.
export const tagLabel = (tag) => (/^[a-z]{1,3}$/.test(tag) ? tag.toUpperCase() : tag);

export function describeType(taste) {
  if (!taste.length) return null;
  const [first, second] = taste;
  const name = second ? `${tagLabel(first.tag)} ${tagLabel(second.tag)}파` : `${tagLabel(first.tag)}파`;
  const focus = first.share >= 0.4 ? '한 우물형' : first.share >= 0.2 ? '확고한 취향형' : '탐험가형';
  return { name, focus, top: taste.slice(0, 5) };
}
