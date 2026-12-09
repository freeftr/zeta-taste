// 제타 웹이 쓰는 API 중 로그인 없이 열리는 것만 부른다. 제타 API 호출은 이 파일에만 둔다.
// 공식 공개 API 가 아니라서 응답 모양이 바뀌면 여기만 고치면 된다.

import { cleanTags, normalizeTag } from '../core/taste.js';
import { ABOUT_MAX, characterTexts, clipText, introExcerpt } from '../core/voice.js';

const API = 'https://api.zeta-ai.io';
const WEB = 'https://zeta-ai.io/ko';

export const plotUrl = (plotId) => `${WEB}/plots/${plotId}/profile`;
export const roomUrl = (roomId) => `${WEB}/rooms/${roomId}`;
export const roomListUrl = `${WEB}/rooms`;

// 제타가 느리면 추천이나 카드가 끝없이 기다리지 않게 요청마다 시간 제한을 둔다.
const TIMEOUT_MS = 8000;
// 등장인물마다 저장해 두는 설명 길이. 작품이 많아져도 저장소가 불어나지 않게 짧게 둔다.
const CAST_ABOUT_MAX = 300;

// status 로 "없는 작품(404, 410, 제타가 답한 403)"과 "잠깐 실패(5xx, 시간 초과, 앞단의 차단)"를 구분할 수 있게 한다.
async function get(path) {
  const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    // 제타 API 의 오류는 { code, status, message } 모양의 JSON 이다. 앞단(방화벽, CDN)이 막은 응답은 이 모양이 아니다.
    const body = await res.json().catch(() => null);
    throw Object.assign(new Error(`제타 API ${res.status}: ${path}`), { status: res.status, fromApi: typeof body?.code === 'string' });
  }
  return res.json();
}

// 지워졌거나 비공개가 된 작품인지.
// 403 은 제타 API 가 직접 답한 것만 친다. 앞단이 잠깐 막은 403 까지 치면 대화한 작품이 모두 하루 동안 "지워진 작품"이 된다.
export const isGone = (error) => error?.status === 404 || error?.status === 410 || (error?.status === 403 && error.fromApi === true);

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
    // 등장인물 전체의 이름, 얼굴, 설명. 등장인물이 여럿인 작품에서 마지막에 말한 캐릭터의 얼굴을 찾고,
    // 그 캐릭터의 말투로 알림을 쓰는 데 쓴다. 상세 조회에만 있고, 없으면 빈 목록을 넣어 다시 받을 캐시로 보이지 않게 한다.
    characters: plot.characters ? plot.characters.map((c) => ({ name: String(c.name ?? '').trim(), imageUrl: c.imageUrl ?? null, about: clipText(String(c.description ?? '').replace(/\s+/g, ' ').trim(), CAST_ABOUT_MAX) })).filter((c) => c.name).slice(0, 8) : [],
    // 상대역 캐릭터의 설명. 여러 인물이 나오는 작품에서 이 캐릭터의 말투로 문구를 만들 때 쓴다. 상세 조회에만 있다.
    characterAbout: clipText(String(plot.characters?.[0]?.description ?? '').replace(/\s+/g, ' ').trim(), ABOUT_MAX),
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

// 검색 한 쪽(최대 50개)을 받는다. 다음 쪽이 없으면 nextCursor 는 null.
export async function searchPage(tags, cursor = null) {
  const query = `keyword=${tagKeyword(tags)}&limit=${PAGE_SIZE}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
  const body = await get(`/v2/plots/search?${query}`);
  const plots = (body.items ?? []).filter((item) => item.plot).map((item) => normalizePlot(item.plot));
  return { plots, nextCursor: plots.length ? body.nextCursor ?? null : null };
}

// 태그가 모두 붙은 작품을 max 개까지 다음 쪽으로 넘겨 가며 받는다.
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
