// 말 걸기 문구 서버와 주고받을 내용을 만든다. 순수 함수.

// 서버 주소(server/infra 의 terraform output url). 비워 두면 서버를 부르지 않고 템플릿 문구만 쓴다.
export const VOICE_SERVER_URL = 'https://ai25gilfiqbyypnr4xywcbj7z40xassu.lambda-url.ap-northeast-2.on.aws/';

const INTRO_MAX = 600;
export const ABOUT_MAX = 600;
// 문구를 만드는 방식이 바뀌면 올린다. 옛 방식으로 받아 둔 문구를 다시 받게 한다.
// 2: 캐릭터 설명을 함께 보낸다. 여러 인물이 나오는 작품에서 다른 인물의 말투로 문구가 나오던 문제를 고쳤다.
export const VOICE_VERSION = 2;

// 글자 수로 자르되 이모지 같은 두 칸짜리 글자가 반으로 잘리지 않게 한다.
export function clipText(text, max) {
  const cut = String(text ?? '').slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

// 첫 장면은 "*행동 묘사*" 와 "대사" 가 섞여 있다. 말투는 대사에 담기니 따옴표 안을 먼저 모은다.
// 대사가 거의 없으면 묘사까지 포함해 앞부분을 쓴다.
export function introExcerpt(texts, max = INTRO_MAX) {
  const joined = texts.join('\n');
  // 곧은 따옴표가 홀수 개면 짝이 어긋나 묘사가 대사로 뽑히니, 따옴표 경로를 쓰지 않는다.
  const balanced = (joined.match(/"/g) ?? []).length % 2 === 0;
  const quotes = balanced
    ? [...joined.matchAll(/["“]([^"“”]{2,200})["”]/g)].map((m) => m[1].replace(/\*[^*]*\*/g, ' ').trim()).filter((q) => q.length >= 2)
    : [];
  const source = quotes.join(' ').length >= 20 ? quotes.join(' / ') : joined.replace(/\*/g, '');
  return clipText(source.replace(/[\sㅤ]+/g, ' ').trim(), max);
}

// 작품 상세에서 캐릭터가 말한 부분(첫 장면과 공개된 대화 예시)만 뽑는다.
export function characterTexts(detail) {
  const intro = (detail.intros ?? [])
    .flatMap((i) => i.conversation?.messages ?? [])
    .filter((m) => m.senderType === 'BOT')
    .map((m) => m.content ?? '');
  const examples = detail.isExampleConversationPublic
    ? (detail.conversations ?? []).flatMap((c) => c.messages ?? []).filter((m) => m.sender === 'BOT').map((m) => m.content ?? '')
    : [];
  return [...intro, ...examples];
}

const clip = (s, n) => clipText(String(s ?? '').trim(), n);

// 서버가 받는 칸과 길이에 맞춘다(server/src/voice.js 의 LIMITS).
export function voiceRequest(clientId, plot) {
  return {
    clientId,
    plot: {
      id: plot.id,
      characterName: clip(plot.characterName, 30),
      plotName: clip(plot.name, 60),
      tags: plot.tags.slice(0, 10).map((t) => clip(t, 20)),
      line: clip(plot.line, 200),
      intro: clip(plot.intro, INTRO_MAX),
      about: clip(plot.characterAbout, ABOUT_MAX),
    },
  };
}

// 마지막 대사에서 이어지는 알림 한 줄을 부탁하는 요청. 말한 캐릭터의 이름과 설명으로 바꿔 보낸다.
// 보내는 대화 글자는 캐릭터가 마지막으로 한 말 한 줄뿐이다. 사용자가 쓴 글은 보내지 않는다.
export const LAST_LINE_MAX = 120;
export function followRequest(clientId, plot, speaker, lastLine, days) {
  const base = voiceRequest(clientId, plot);
  return {
    clientId,
    plot: { ...base.plot, characterName: clip(speaker.name, 30), about: clip(speaker.about, ABOUT_MAX) },
    follow: { lastLine: clip(lastLine, LAST_LINE_MAX), days: Math.min(365, Math.max(1, Math.floor(days))) },
  };
}

// 알려진 성별 중 한쪽이 머문 시간의 이만큼을 넘으면 그 성별 캐릭터만 말을 건다.
export const GENDER_SHARE = 0.7;

/**
 * 내가 오래 머문 캐릭터들의 성별로 말을 걸 캐릭터 성별을 정한다. 사용자가 고르지 않는다.
 * @param plays { [plotId]: { seconds } }
 * @param plots { [plotId]: { voice: { gender } } }
 * @returns 'male' | 'female' | 'any'
 */
export function preferredGender(plays, plots) {
  const time = { male: 0, female: 0 };
  for (const [plotId, play] of Object.entries(plays)) {
    const gender = plots[plotId]?.voice?.gender;
    if (gender === 'male' || gender === 'female') time[gender] += play.seconds;
  }
  const total = time.male + time.female;
  if (!total) return 'any';
  if (time.male / total >= GENDER_SHARE) return 'male';
  if (time.female / total >= GENDER_SHARE) return 'female';
  return 'any';
}

// 서버가 성별을 알려 준 작품만 거른다. 모르는 작품은 남긴다.
export function matchesGender(plot, preference) {
  if (!preference || preference === 'any') return true;
  const gender = plot?.voice?.gender;
  return !gender || gender === 'unknown' || gender === preference;
}
