// 카카오톡 공유 페이지. 카카오톡 공유는 카카오에 등록한 웹 주소에서만 동작해서 확장 화면에서는 부를 수 없다.
// 그래서 확장이 이 페이지를 새 탭으로 열고, 카드 그림을 이 페이지에 직접 넘긴다(window.zetaShare).
// 그림은 사용자의 브라우저에서 카카오로 바로 올라가고, 이 서버에는 저장하지 않는다.

const SDK_VERSION = '2.8.5';
const SDK_INTEGRITY = 'sha384-v6JKY3z4FUkWq21oZDHZe74YvuPk/WUrVLrDHTBojHXClOSa3iXy7sCXPY1jkFbj';

// 카카오 JavaScript 키는 숫자와 영문자뿐이다. 다른 글자가 섞인 값은 페이지에 넣지 않는다.
const safeKey = (key) => (/^[0-9a-zA-Z]{8,64}$/.test(key ?? '') ? key : '');

export function sharePage(kakaoKey) {
  const key = safeKey(kakaoKey);
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>나의 Zeta MBTI</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #151516; color: #fff; font-family: -apple-system, 'Apple SD Gothic Neo', 'Pretendard', sans-serif; }
  main { width: min(360px, calc(100vw - 32px)); padding: 32px 0; text-align: center; }
  h1 { margin: 0 0 8px; font-size: 22px; }
  p { margin: 0 0 20px; color: rgba(255,255,255,0.7); font-size: 15px; line-height: 1.5; }
  img { display: block; width: 100%; border-radius: 16px; margin-bottom: 20px; }
  button { width: 100%; height: 52px; border: 0; border-radius: 12px; background: #fee500; color: #191919;
    font-size: 16px; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  [hidden] { display: none; }
</style>
</head>
<body>
<main>
  <h1>나의 Zeta MBTI</h1>
  <p id="status">제타에서 머문 시간으로 내 캐릭터 취향을 알려 주는 크롬 확장이에요.</p>
  <img id="preview" alt="공유할 카드" hidden>
  <button id="send" hidden disabled>카카오톡으로 보내기</button>
</main>
<script src="https://t1.kakaocdn.net/kakao_js_sdk/${SDK_VERSION}/kakao.min.js" integrity="${SDK_INTEGRITY}" crossorigin="anonymous"></script>
<script>
(() => {
  const KEY = '${key}';
  const status = document.getElementById('status');
  const preview = document.getElementById('preview');
  const send = document.getElementById('send');
  const page = location.origin + '/';
  let message = null;

  // 확장이 카드 그림을 넘길 때 부른다. 그림을 카카오에 올리고 보내기 버튼을 켠다.
  window.zetaShare = async ({ dataUrl, title, description, width, height }) => {
    preview.src = dataUrl;
    preview.hidden = false;
    send.hidden = false;
    if (!KEY || !window.Kakao) {
      status.textContent = '카카오톡 공유를 아직 쓸 수 없어요.';
      return;
    }
    status.textContent = '카드를 준비하는 중이에요...';
    try {
      if (!Kakao.isInitialized()) Kakao.init(KEY);
      const blob = await (await fetch(dataUrl)).blob();
      const files = new DataTransfer();
      files.items.add(new File([blob], 'zeta-mbti.jpg', { type: blob.type }));
      const uploaded = await Kakao.Share.uploadImage({ file: files.files });
      message = {
        objectType: 'feed',
        content: {
          title: String(title).slice(0, 60),
          description: String(description).slice(0, 100),
          imageUrl: uploaded.infos.original.url,
          imageWidth: width,
          imageHeight: height,
          link: { webUrl: page, mobileWebUrl: page },
        },
        buttons: [{ title: '나도 해보기', link: { webUrl: page, mobileWebUrl: page } }],
      };
      status.textContent = '버튼을 누르면 보낼 친구나 채팅방을 고를 수 있어요.';
      send.disabled = false;
    } catch (error) {
      status.textContent = '카드를 올리지 못했어요. 창을 닫고 다시 눌러 주세요.';
    }
  };

  // 공유 창은 사용자가 누른 순간에만 뜬다(팝업 차단).
  send.addEventListener('click', () => {
    if (message) Kakao.Share.sendDefault(message);
  });
})();
</script>
</body>
</html>`;
}
