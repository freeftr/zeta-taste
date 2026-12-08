// Zeta MBTI 결과를 공유용 이미지 한 장으로 그린다. 캔버스만 쓰고 화면(DOM)은 건드리지 않는다.
// 폭 1080 의 세로 카드다. 즐겨 본 작품이 없으면 4:5(1080x1350), 있으면 그 아래에 한 줄이 더 붙는다.

const W = 1080;
// 즐겨 본 작품 줄이 있으면 그만큼 길어진다.
const BASE_H = 1350;
const WORKS_H = 270;
const FONT = "'Pretendard Variable', 'Pretendard', -apple-system, 'Apple SD Gothic Neo', sans-serif";
const PRIMARY = '#6728ff';

const font = (weight, size) => `${weight} ${size}px ${FONT}`;

// 글자가 폭을 넘으면 넘지 않을 때까지 크기를 줄인다.
function fitFont(ctx, text, weight, size, maxWidth, minSize = 40) {
  let s = size;
  ctx.font = font(weight, s);
  while (ctx.measureText(text).width > maxWidth && s > minSize) {
    s -= 4;
    ctx.font = font(weight, s);
  }
}

// 폭을 넘는 글자는 끝을 줄임표로 자른다.
function clip(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// 확장 페이지는 제타 이미지 주소에 대한 권한이 있어 직접 받아 그릴 수 있다. 못 받으면 사진 없이 그린다.
async function loadImage(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return res.ok ? await createImageBitmap(await res.blob()) : null;
  } catch {
    return null;
  }
}

// 동그라미 안에 사진을 꽉 채워 그린다(가운데 기준).
function drawAvatar(ctx, bitmap, cx, cy, radius) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fillStyle = '#3e3e42';
  ctx.fill();
  if (bitmap) {
    ctx.clip();
    const scale = Math.max((radius * 2) / bitmap.width, (radius * 2) / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.drawImage(bitmap, cx - w / 2, cy - h / 2, w, h);
  }
  ctx.restore();
  ctx.lineWidth = 8;
  ctx.strokeStyle = PRIMARY;
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 4, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * @param type      { name, focus }          취향 타입
 * @param tags      [{ label, share }]       상위 태그와 비율(0~1)
 * @param character { name, plotName, imageUrl, duration } 가장 오래 함께한 캐릭터. 없으면 null
 * @param works     [{ name, imageUrl }]     가장 오래 본 작품들. 다섯 개까지 그린다
 * @returns PNG Blob
 */
export async function drawShareCard({ type, tags, character, works = [] }) {
  // 글꼴을 다 받은 뒤에 그려야 글자 폭이 맞는다. 못 받으면 시스템 글꼴로 그린다.
  await Promise.all([document.fonts.load(font(700, 72)), document.fonts.load(font(500, 36))]).catch(() => {});
  const bitmap = await loadImage(character?.imageUrl);
  // 제타 로고는 확장에 든 아이콘을 쓴다.
  const logo = await loadImage(chrome.runtime.getURL('icons/icon128.png'));
  const top = works.slice(0, 5);
  const covers = await Promise.all(top.map((work) => loadImage(work.imageUrl)));
  const H = BASE_H + (top.length ? WORKS_H : 0);

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';

  // 바탕: 제타의 어두운 면에 보라색 빛
  ctx.fillStyle = '#151516';
  ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 330, 0, W / 2, 330, 820);
  glow.addColorStop(0, 'rgba(103, 40, 255, 0.55)');
  glow.addColorStop(1, 'rgba(103, 40, 255, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 맨 위: 제타 로고와 이름을 한 줄에 가운데로 둔다.
  const title = '나의 Zeta MBTI';
  ctx.font = font(600, 34);
  const logoSize = 56;
  const gap = 16;
  const titleWidth = ctx.measureText(title).width;
  const startX = (W - (logo ? logoSize + gap : 0) - titleWidth) / 2;
  if (logo) {
    ctx.save();
    roundRect(ctx, startX, 56, logoSize, logoSize, 14);
    ctx.clip();
    ctx.drawImage(logo, startX, 56, logoSize, logoSize);
    ctx.restore();
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fillText(title, startX + (logo ? logoSize + gap : 0), 96);
  ctx.textAlign = 'center';

  // 가장 오래 함께한 캐릭터
  if (character) {
    drawAvatar(ctx, bitmap, W / 2, 300, 140);
    ctx.fillStyle = '#fff';
    ctx.font = font(600, 40);
    ctx.fillText(clip(ctx, character.name, 860), W / 2, 508);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = font(500, 30);
    ctx.fillText(clip(ctx, `가장 오래 함께한 캐릭터, ${character.duration}`, 900), W / 2, 554);
  }

  // 타입 이름
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = font(500, 34);
  ctx.fillText('당신은', W / 2, 656);
  ctx.fillStyle = '#fff';
  fitFont(ctx, type.name, 700, 92, 940);
  // 가장 작은 글자로도 넘치는 긴 이름은 끝을 줄인다.
  ctx.fillText(clip(ctx, type.name, 940), W / 2, 762);
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = font(500, 36);
  ctx.fillText(type.focus, W / 2, 824);

  // 취향 태그 막대
  const left = 110;
  const width = W - left * 2;
  let y = 912;
  for (const tag of tags.slice(0, 5)) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = font(500, 34);
    ctx.fillText(clip(ctx, tag.label, width - 120), left, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillText(`${Math.round(tag.share * 100)}%`, left + width, y);
    ctx.fillStyle = '#2a2a2b';
    roundRect(ctx, left, y + 16, width, 12, 6);
    ctx.fill();
    ctx.fillStyle = PRIMARY;
    roundRect(ctx, left, y + 16, Math.max(12, width * Math.min(1, tag.share)), 12, 6);
    ctx.fill();
    y += 74;
  }

  // 즐겨 본 작품: 표지와 이름을 한 줄에 다섯 개까지
  if (top.length) {
    const titleY = BASE_H - 30;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fff';
    ctx.font = font(600, 36);
    ctx.fillText('나는 이런 작품을 즐겨 봐요', left, titleY);
    const gap = 20;
    const size = (width - gap * 4) / 5;
    const coverY = titleY + 32;
    top.forEach((work, i) => {
      const x = left + i * (size + gap);
      ctx.save();
      roundRect(ctx, x, coverY, size, size, 18);
      ctx.fillStyle = '#2a2a2b';
      ctx.fill();
      const cover = covers[i];
      if (cover) {
        ctx.clip();
        const scale = Math.max(size / cover.width, size / cover.height);
        const w = cover.width * scale;
        const h = cover.height * scale;
        ctx.drawImage(cover, x + (size - w) / 2, coverY + (size - h) / 2, w, h);
      }
      ctx.restore();
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = font(500, 24);
      ctx.fillText(clip(ctx, work.name, size), x + size / 2, coverY + size + 36);
    });
  }

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

// 카카오톡 공유 메시지에 넣을 그림. 메시지의 그림 칸은 위아래가 잘릴 수 있어 중요한 내용을 가운데에 모은 정사각형으로 그린다.
const KAKAO_SIZE = 800;

/**
 * @param type      { name, focus }
 * @param character { name, imageUrl } 가장 오래 함께한 캐릭터. 없으면 null
 * @returns { dataUrl, width, height } JPEG
 */
export async function drawKakaoCard({ type, character }) {
  await Promise.all([document.fonts.load(font(700, 72)), document.fonts.load(font(500, 36))]).catch(() => {});
  const bitmap = await loadImage(character?.imageUrl);
  const S = KAKAO_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = '#151516';
  ctx.fillRect(0, 0, S, S);
  const glow = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, 620);
  glow.addColorStop(0, 'rgba(103, 40, 255, 0.6)');
  glow.addColorStop(1, 'rgba(103, 40, 255, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, S, S);

  // 왼쪽에 캐릭터 얼굴, 오른쪽에 타입 이름. 위아래 200px 은 잘려도 되게 비워 둔다.
  const textLeft = character ? 360 : 60;
  const textWidth = S - textLeft - 50;
  if (character) drawAvatar(ctx, bitmap, 190, S / 2, 120);
  ctx.textAlign = character ? 'left' : 'center';
  const textX = character ? textLeft : S / 2;
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = font(500, 30);
  ctx.fillText('나의 Zeta MBTI', textX, S / 2 - 70);
  ctx.fillStyle = '#fff';
  fitFont(ctx, type.name, 700, 64, textWidth, 32);
  ctx.fillText(clip(ctx, type.name, textWidth), textX, S / 2 + 10);
  ctx.fillStyle = 'rgba(255,255,255,0.7)';
  ctx.font = font(500, 30);
  ctx.fillText(clip(ctx, type.focus, textWidth), textX, S / 2 + 64);

  return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: S, height: S };
}
