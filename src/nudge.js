// 하다가 멈춘 작품 중 누가 말을 걸지 고른다. 순수 함수.

const DAY = 24 * 60 * 60 * 1000;

// 잠깐 들러 본 작품은 "하다가 만" 작품으로 치지 않는다.
export const MIN_PLAY_SECONDS = 60;
// 같은 작품이 계속 조르지 않도록 한 번 말을 건 작품은 이 기간 동안 쉰다.
export const SAME_PLOT_COOLDOWN = 7 * DAY;
// 알림은 하루 한 번까지만 보낸다.
export const GLOBAL_COOLDOWN = DAY;
// 이만큼 손을 놓은 작품이 말을 건다. 사용자가 바꾸지 않는다.
export const IDLE_DAYS = 3;

/**
 * @param plays  { [plotId]: { seconds, lastAt } }
 * @param nudges [{ plotId, sentAt, preview }]
 * @param idleDays 이만큼 손을 놓은 작품이 대상
 * @param ignoreCooldown 미리보기 버튼용. 쉬는 기간과 경과 일수를 무시한다.
 * @param exclude 이번에 고르지 않을 작품 (예: 보고 싶은 성별이 아닌 캐릭터)
 * @returns plotId 또는 null
 */
export function pickNudge(plays, nudges, now, { idleDays = IDLE_DAYS, ignoreCooldown = false, exclude = new Set() } = {}) {
  const real = nudges.filter((n) => !n.preview);
  if (!ignoreCooldown && real.some((n) => now - n.sentAt < GLOBAL_COOLDOWN)) return null;

  const resting = new Set(
    real.filter((n) => now - n.sentAt < SAME_PLOT_COOLDOWN).map((n) => n.plotId),
  );

  const candidates = Object.entries(plays)
    .filter(([id, p]) => p.seconds >= MIN_PLAY_SECONDS && !exclude.has(id))
    .filter(([id, p]) => ignoreCooldown || (now - p.lastAt >= idleDays * DAY && !resting.has(id)))
    // 가장 오래 함께한 캐릭터가 먼저 말을 건다.
    .sort(([, a], [, b]) => b.seconds - a.seconds);

  return candidates[0]?.[0] ?? null;
}

// 다시 부르는 말. {days} 는 쉰 일수로 바뀐다.
const CALL_LINES = {
  casual: ['안 오고 뭐 해?', '{days}일째 기다리는 중인데.', '나 잊은 거 아니지?', '우리 이야기 아직 안 끝났어.'],
  polite: ['왜 안 오세요?', '{days}일째 기다리고 있어요.', '저 잊으신 건 아니죠?', '우리 이야기가 아직 남았어요.'],
};

// 추천 캐릭터가 처음 거는 말
const FIRST_LINES = {
  casual: ['처음 보는 얼굴인데, 나랑 얘기 좀 할래?', '아까부터 여기 기웃거리던데, 나 찾았어?', '심심하면 나랑 놀자.', '너, 내 얘기 들어 볼래?'],
  polite: ['처음 뵙는 분이네요. 잠깐 이야기 나눌까요?', '혹시 저를 찾아오신 건가요?', '시간 괜찮으시면 저랑 이야기해요.', '기다리고 있었어요. 들어오실래요?'],
};

// 추천 카드 문구. 처음 만나는 말투로, 한 줄 소개의 말끝으로 존댓말 여부를 고른다.
export function firstMeetMessage(plot, seed) {
  const lines = FIRST_LINES[plot.voice?.speech ?? speechLevel(plot.line)];
  return { title: plot.characterName, message: lines[Math.abs(seed) % lines.length], context: plot.name };
}

// 한 줄 소개의 말끝으로 캐릭터가 존댓말을 쓰는지 본다.
// 한 줄 소개는 캐릭터 대사("중전은 정말 제가 없어도 괜찮으신겁니까.")일 때도 있고
// 줄거리("소개팅에 대타로 왔는데 상대가 지독한 철벽남이다.")일 때도 있다. 줄거리는 대부분 반말로 잡힌다.
export function speechLevel(line) {
  // 말끝의 문장부호, 이모지, ㅎㅎ 같은 자모, 닫는 괄호와 따옴표를 떼고 본다.
  const ending = String(line ?? '').replace(/[^가-힣A-Za-z0-9]+$/u, '');
  // "~니까" 는 반말("그러니까", "가니까")에도 붙어서 "습니까, 입니까, 겁니까" 처럼 받침 ㅂ 뒤일 때만 존댓말로 본다.
  const formal = ending.match(/(.)니[까다]$/);
  if (formal && hasFinalBieup(formal[1])) return 'polite';
  // "~요" 로 끝나면 존댓말이다. "고마워요, 몰라요, 봐요" 처럼 줄임꼴이 많아 어미를 하나씩 늘어놓지 않는다.
  // 다만 "필요", "중요" 같은 명사로 끝나는 줄거리 문장은 뺀다.
  if (/(소서|시오)$/.test(ending)) return 'polite';
  return /요$/.test(ending) && !/(필요|중요|수요|주요|강요|소요|동요|개요|불필요)$/.test(ending) ? 'polite' : 'casual';
}

// 한글 음절의 받침이 ㅂ 인지 (합, 습, 입, 겁, 립 ...)
function hasFinalBieup(ch) {
  const code = ch.charCodeAt(0) - 0xac00;
  return code >= 0 && code <= 11171 && code % 28 === 17;
}

/**
 * 알림 문구를 만든다. 캐릭터 이름을 제목으로, 다시 부르는 말을 본문으로 쓴다.
 * @param seed 같은 문구만 반복되지 않게 고르는 값 (보내는 시각)
 */
export function nudgeMessage(plot, days, seed) {
  // 서버가 캐릭터 말투로 만든 문구가 있으면 그걸 쓰고, 없으면 템플릿을 쓴다.
  const source = plot.voice?.lines?.length ? plot.voice.lines : CALL_LINES[plot.voice?.speech ?? speechLevel(plot.line)];
  const usable = source.filter((l) => days >= 1 || !l.includes('{days}'));
  // 서버 문구가 전부 일수 문구인데 0일째면 템플릿으로 돌아가되, 서버가 판단한 말투는 그대로 따른다.
  const lines = usable.length ? usable : CALL_LINES[plot.voice?.speech ?? speechLevel(plot.line)].filter((l) => !l.includes('{days}'));
  const call = lines[Math.abs(seed) % lines.length].replaceAll('{days}', String(days));
  return { title: plot.characterName, message: call, context: plot.name };
}

// 지난 시간을 24시간 단위로 센다. 쉬는 기간 판정에 쓴다. 시계가 뒤로 가서 기록이 미래여도 음수가 되지 않게 한다.
export function daysSince(ts, now) {
  return Math.max(0, Math.floor((now - ts) / DAY));
}

// 화면에 보여 줄 날짜 차이. 현지 자정 기준이라 어젯밤 대화는 "어제"로 나온다.
export function calendarDaysSince(ts, now) {
  const midnight = (t) => {
    const d = new Date(t);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  return Math.max(0, Math.round((midnight(now) - midnight(ts)) / DAY));
}
