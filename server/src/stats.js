// 취향 통계의 순수 부분: 입력 검사, 집계에 더하고 뺄 값 계산, 내려줄 값 고르기.
// AWS 를 부르지 않아서 Node 로 바로 테스트한다.
//
// 참여를 켠 확장은 "즐겨 보는 태그 상위 몇 개"와 "오래 본 작품 몇 개"만 올린다. 이것을 프로필이라 부른다.
// 서버는 프로필을 설치마다 하나씩 두고, 태그별로 합친 값(집계)만 내려준다. 다른 사람의 프로필은 내려주지 않는다.

import { z } from 'zod';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_TAGS = 5;
export const MAX_PLOTS = 5;
// 어떤 태그를 즐겨 보는 사람이 이보다 적으면 그 태그의 값을 내려주지 않는다. 몇 사람의 기록이 그대로 드러나지 않게 한다.
export const MIN_PEOPLE = 5;
// 작품은 이만큼의 사람이 겹쳐야 목록에 올린다. 한 사람이 본 작품이 "인기 작품"으로 드러나지 않게 한다.
export const MIN_PLOT_PEOPLE = 2;
export const TOP_PLOTS = 10;
// 이만큼 갱신이 없는 설치의 프로필은 지우고 집계에서도 뺀다. 확장은 참여 중이면 한 달에 한 번은 다시 올린다.
export const STALE_DAYS = 90;

// 태그는 키의 일부가 된다. 공백과 # 이 없는 짧은 글자만 받는다. 확장의 normalizeTag 를 거친 값이 이 모양이다.
const tag = z.string().regex(/^[^\s#]{1,20}$/u);
const clientId = z.string().regex(UUID);
const unique = (key) => (list) => new Set(list.map(key)).size === list.length;

// 확장이 보낼 수 있는 칸. 이 밖의 칸이나 더 긴 값은 거절한다.
export const RequestSchema = z.discriminatedUnion('action', [
  // 내 프로필을 올리거나 바꾼다. 답으로 집계를 함께 받는다.
  z
    .object({
      action: z.literal('put'),
      clientId,
      // 즐겨 보는 순서대로. 비중은 받지 않는다.
      tags: z.array(tag).min(1).max(MAX_TAGS).refine(unique((t) => t)),
      // level 은 본 시간을 세 구간으로 나눈 값이다. 정확한 시간은 받지 않는다.
      plots: z
        .array(z.object({ id: z.string().regex(UUID), level: z.number().int().min(1).max(3) }).strict())
        .max(MAX_PLOTS)
        .refine(unique((p) => p.id.toLowerCase())),
    })
    .strict(),
  // 집계만 읽는다.
  z.object({ action: z.literal('get'), tags: z.array(tag).min(1).max(MAX_TAGS).refine(unique((t) => t)) }).strict(),
  // 참여를 끈다. 프로필을 지우고 집계에서도 뺀다.
  z.object({ action: z.literal('delete'), clientId }).strict(),
]);

// 프로필 하나가 집계에 보태는 값. 키는 "pk|sk" 이고 값은 { n: 사람 수, score: 본 정도의 합 } 이다.
//   total|total          참여자 수
//   tag#T|count          T 를 즐겨 보는 사람 수
//   tag#T|plot#ID        T 를 즐겨 보는 사람 가운데 그 작품을 오래 본 사람 수와 본 정도
function contribution(profile) {
  const parts = new Map();
  if (!profile) return parts;
  parts.set('total|total', { n: 1, score: 0 });
  for (const t of profile.tags) {
    parts.set(`tag#${t}|count`, { n: 1, score: 0 });
    for (const plot of profile.plots) parts.set(`tag#${t}|plot#${plot.id.toLowerCase()}`, { n: 1, score: plot.level });
  }
  return parts;
}

/**
 * 프로필이 prev 에서 next 로 바뀔 때 집계에 더할 값. 앞의 몫을 빼고 새 몫을 더해, 한 사람이 두 번 세어지지 않게 한다.
 * 처음 올릴 때는 prev 가 null, 지울 때는 next 가 null 이다.
 * @returns [{ pk, sk, n, score }] 바뀌는 항목만
 */
export function deltas(prev, next) {
  const before = contribution(prev);
  const after = contribution(next);
  const out = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const n = (after.get(key)?.n ?? 0) - (before.get(key)?.n ?? 0);
    const score = (after.get(key)?.score ?? 0) - (before.get(key)?.score ?? 0);
    if (!n && !score) continue;
    const [pk, sk] = key.split('|');
    out.push({ pk, sk, n, score });
  }
  return out;
}

export const sameProfile = (a, b) => JSON.stringify([a?.tags, a?.plots]) === JSON.stringify([b?.tags, b?.plots]);

/**
 * 내려줄 값을 고른다.
 * @param tags   묻는 사람의 태그(즐겨 보는 순서)
 * @param total  참여자 수
 * @param perTag { [tag]: { count, plots: [{ id, n, score }] } }
 * @returns 참여자가 모자라면 { ready: false }.
 *          아니면 { ready: true, people, tags: [{ tag, share }], plotsTag, plots: [{ id, rate }] }
 */
export function cohortView(tags, total, perTag) {
  if (total < MIN_PEOPLE) return { ready: false };
  const known = tags.filter((t) => (perTag[t]?.count ?? 0) >= MIN_PEOPLE);
  // 작품 목록은 값이 있는 태그 가운데 가장 즐겨 보는 것 하나로 만든다.
  const plotsTag = known[0] ?? null;
  const cohort = plotsTag ? perTag[plotsTag] : null;
  const plots = (cohort?.plots ?? [])
    .filter((p) => p.n >= MIN_PLOT_PEOPLE)
    .sort((a, b) => b.score - a.score || b.n - a.n || a.id.localeCompare(b.id))
    .slice(0, TOP_PLOTS)
    // 사람 수 대신 비율을 준다. 그 태그를 즐겨 보는 사람 가운데 이 작품을 오래 본 사람의 비율이다.
    .map((p) => ({ id: p.id, rate: round2(p.n / cohort.count) }));
  return {
    ready: true,
    people: total,
    tags: known.map((t) => ({ tag: t, share: round2(perTag[t].count / total) })),
    plotsTag,
    plots,
  };
}

const round2 = (value) => Math.round(Math.min(1, value) * 100) / 100;
