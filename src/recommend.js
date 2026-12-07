// 취향 태그와 겹치는 작품을 고른다. 순수 함수.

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
