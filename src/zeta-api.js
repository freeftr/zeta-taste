// 제타 웹이 쓰는 API 중 로그인 없이 열리는 것만 부른다. 제타 API 호출은 이 파일에만 둔다.
// 공식 공개 API 가 아니라서 응답 모양이 바뀌면 여기만 고치면 된다.

import { cleanTags, normalizeTag } from './taste.js';
import { characterTexts, introExcerpt } from './voice.js';

const API = 'https://api.zeta-ai.io';
const WEB = 'https://zeta-ai.io/ko';

export const plotUrl = (plotId) => `${WEB}/plots/${plotId}/profile`;
export const roomUrl = (roomId) => `${WEB}/rooms/${roomId}`;

async function get(path) {
  const res = await fetch(`${API}${path}`);
  if (!res.ok) throw new Error(`제타 API ${res.status}: ${path}`);
  return res.json();
}

// 상세 조회와 검색 결과의 모양이 조금 달라서 하나로 맞춘다.
export function normalizePlot(plot) {
  const creator = plot.creator ?? {};
  return {
    id: plot.id,
    name: plot.name,
    characterName: plot.firstCharacterName ?? plot.characters?.[0]?.name ?? plot.name,
    imageUrl: plot.imageUrl,
    // 상대역 캐릭터의 얼굴 사진. 작품 표지가 따로 있는 작품도 캐릭터 얼굴을 보여 주려고 쓴다. 상세 조회에만 있다.
    characterImageUrl: plot.characters?.[0]?.imageUrl ?? null,
    tags: cleanTags(plot.hashtags, [creator.nickname, creator.username].filter(Boolean)),
    // 한 줄 소개. 말 걸기에서 캐릭터가 존댓말을 쓰는지 판단하는 데 쓴다.
    line: plot.shortDescription ?? '',
    interactionCount: plot.interactionCount ?? 0,
    fetchedAt: Date.now(),
  };
}

// 상세 조회에만 첫 장면이 있다. 말 걸기 문구를 캐릭터 말투로 만들 때 쓴다.
export async function getPlot(plotId) {
  const detail = await get(`/v1/plots/${plotId}`);
  return { ...normalizePlot(detail), intro: introExcerpt(characterTexts(detail)) };
}

// 태그를 여러 개 넣으면 제타 검색은 태그가 모두 붙은 작품만 돌려준다. 예: "#늑대 #인외"
const tagKeyword = (tags) => encodeURIComponent(tags.map((t) => `#${normalizeTag(t)}`).join(' '));

// 한 번에 최대 50개까지 준다. 더 크게 달라고 해도 50개다.
const PAGE_SIZE = 50;

// 태그가 모두 붙은 작품을 max 개까지 다음 쪽으로 넘겨 가며 받는다.
// 검색 한 쪽(최대 50개)을 받는다. 다음 쪽이 없으면 nextCursor 는 null.
export async function searchPage(tags, cursor = null) {
  const query = `keyword=${tagKeyword(tags)}&limit=${PAGE_SIZE}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
  const body = await get(`/v2/plots/search?${query}`);
  const plots = (body.items ?? []).filter((item) => item.plot).map((item) => normalizePlot(item.plot));
  return { plots, nextCursor: plots.length ? body.nextCursor ?? null : null };
}

export async function searchByTags(tags, max) {
  const plots = [];
  let cursor = null;
  do {
    const page = await searchPage(tags, cursor);
    plots.push(...page.plots);
    cursor = page.nextCursor;
  } while (cursor && plots.length < max);
  return plots.slice(0, max);
}

// 태그가 모두 붙은 제타 전체 작품 수
export async function countByTags(tags) {
  const body = await get(`/v2/plots/search/plot-count?keyword=${tagKeyword(tags)}`);
  return body.count ?? 0;
}

// 태그 하나의 작품 수. 흔한 태그를 깎는 데 쓴다.
export const getTagCount = (tag) => countByTags([tag]);
