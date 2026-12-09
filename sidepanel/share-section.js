// Zeta MBTI 탭 아래의 공유 카드 구역: 만들기 버튼, 만든 카드 미리보기, 공유하기와 이미지 저장.
// 그림을 그리는 일은 share-card.js 가 한다.

import { drawShareCard } from './share-card.js';
import { displayTag, el, formatDuration, playsByTime, send } from './ui.js';

const SHARE_TITLE = '나의 Zeta MBTI';
const SHARE_FILE = 'zeta-mbti.png';
const SHARE_WORKS = 5;
const COPY_FAILED = '이미지를 복사하지 못했어요. 이미지 저장을 눌러 파일로 올려 주세요.';

// 만든 카드와 화면 상태. 대화 중에는 화면이 15초마다 다시 그려지므로 탭을 다시 그려도 남게 모듈에 둔다.
let card = null; // { url, blob }
let message = '';
let showTargets = false; // 공유 창이 없을 때 올릴 곳 버튼을 보여 줄지
// 카드를 그리는 중인지. 그리는 사이 화면을 다시 그려도 버튼이 다시 눌리지 않게 모듈에 둔다.
let busy = false;
// 카드를 지울 때마다 1씩 올린다. 그리기가 끝났을 때 번호가 달라졌으면 그 사이 계정이 바뀌었거나 초기화한 것이라 결과를 버린다.
let generation = 0;

export const hasCard = () => Boolean(card);

// 기록 주인이 바뀌면 앞 기록으로 만든 카드를 버린다.
export function forget() {
  if (card) URL.revokeObjectURL(card.url);
  card = null;
  message = '';
  showTargets = false;
  busy = false;
  generation += 1;
}

// 카드에 들어갈 내용. 가장 오래 함께한 캐릭터와 가장 오래 본 작품들이다. 지워진 작품이나 정보를 못 받은 작품은 뺀다.
function cardContent(state, type) {
  const plays = playsByTime(state);
  const top = plays.find(([id]) => state.plots[id]?.characterName && !state.plots[id].gone);
  const plot = top && state.plots[top[0]];
  return {
    type,
    tags: type.top.map((t) => ({ label: displayTag(t.tag), share: t.share })),
    character: plot && { name: plot.characterName, imageUrl: plot.characterImageUrl || plot.imageUrl, duration: formatDuration(top[1].seconds) },
    works: plays
      .map(([id]) => state.plots[id])
      .filter((p) => p?.name && !p.gone)
      .slice(0, SHARE_WORKS)
      .map((p) => ({ name: p.name, imageUrl: p.imageUrl || p.characterImageUrl })),
  };
}

// 이미지를 클립보드에 넣는다. 공유 창이 없는 환경에서 붙여 넣어 올릴 수 있게 한다.
async function copyCard() {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': card.blob })]);
    return true;
  } catch {
    return false;
  }
}

const toDataUrl = (blob) =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });

export function render(state, type, ctx) {
  const make = el('button', {
    className: 'button primary share-make',
    textContent: busy ? '만드는 중...' : card ? '다시 만들기' : '내 ZBTI 공유하기',
    disabled: busy,
    onclick: async () => {
      if (busy) return;
      make.disabled = true;
      make.textContent = '만드는 중...';
      forget();
      const gen = generation;
      busy = true;
      let blob = null;
      let failure = '';
      try {
        blob = await drawShareCard(cardContent(state, type));
      } catch {
        failure = '카드를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.';
      }
      // 그리는 사이 카드가 지워졌으면 앞 기록으로 만든 결과다. objectURL 을 만들기 전이라 그냥 버린다.
      if (gen !== generation) return;
      busy = false;
      if (blob) card = { blob, url: URL.createObjectURL(blob) };
      message = failure;
      ctx.rerender();
    },
  });

  const note = el('p', { className: 'muted note' }, message);
  const say = (text) => {
    message = text;
    note.textContent = text;
  };

  // 공유하기: 이미지를 복사해 두고 올릴 곳을 고르게 한다.
  // 웹에서는 X나 인스타그램에 이미지를 바로 실어 보낼 방법이 없어서, 복사해 둔 이미지를 붙여 넣게 한다.
  const share = async () => {
    showTargets = true;
    message = (await copyCard()) ? '이미지를 복사했어요. 올릴 곳을 고르고 붙여 넣어 주세요.' : COPY_FAILED;
    ctx.rerender();
  };

  // 운영체제의 공유 창(에어드롭, 메시지, 메일 등). 지원하는 환경에서만 버튼을 보여 준다.
  const file = card && new File([card.blob], SHARE_FILE, { type: 'image/png' });
  const canSystemShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  const systemShare = async () => {
    try {
      await navigator.share({ files: [file], title: SHARE_TITLE });
    } catch (error) {
      if (error?.name !== 'AbortError') say('공유 창을 열지 못했어요. 이미지 저장을 써 주세요.');
    }
  };

  // X: 글쓰기 창을 새 탭으로 열고 카드 그림을 첨부해 둔다. 올리기는 사용자가 직접 누른다.
  const postToX = async () => {
    say('X 글쓰기 창을 여는 중이에요...');
    const copied = await copyCard();
    const res = await send('share-x', { dataUrl: await toDataUrl(card.blob), text: `나는 ${type.name}! #Zeta #나의ZetaMBTI` });
    if (res.ok && res.result?.attached) say('X 글쓰기 창에 카드를 넣어 두었어요. 올리기만 누르면 돼요.');
    else say(copied ? 'X 글쓰기 창을 열었어요. 카드가 안 보이면 붙여 넣어 주세요.' : 'X 글쓰기 창을 열었어요. 이미지 저장으로 받은 파일을 올려 주세요.');
  };

  const target = (label, url, hint) =>
    el('button', {
      className: 'button small',
      textContent: label,
      onclick: async () => {
        const copied = await copyCard();
        chrome.tabs.create({ url });
        say(copied ? hint : COPY_FAILED);
      },
    });

  return [
    el('div', { className: 'actions' }, make),
    card && el('img', { className: 'share-card', src: card.url, alt: `${type.name} 공유 카드` }),
    card &&
      el(
        'div',
        { className: 'actions share-main' },
        el('button', { className: 'button primary', onclick: share }, '공유하기'),
        el('a', { className: 'button link', href: card.url, download: SHARE_FILE, onclick: () => say('이미지를 저장했어요.') }, '이미지 저장'),
      ),
    card &&
      showTargets &&
      el(
        'div',
        { className: 'actions share-targets' },
        el('button', { className: 'button small', onclick: postToX }, 'X'),
        target('인스타그램', 'https://www.instagram.com/', '인스타 스토리는 휴대폰에서만 올릴 수 있어요. 이미지 저장으로 받아 휴대폰에서 올려 주세요.'),
        canSystemShare && el('button', { className: 'button small', onclick: systemShare }, '다른 앱'),
      ),
    note,
  ];
}
