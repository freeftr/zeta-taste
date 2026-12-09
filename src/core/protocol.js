// 서비스 워커와 사이드 패널이 함께 지키는 약속. 한쪽만 바꾸면 어긋나므로 여기 한 곳에 둔다.

// 사이드 패널의 탭 이름. 캐릭터 버튼에서 "이 탭을 열어 달라"고 할 때도 이 이름을 쓴다.
export const PANEL_TABS = ['taste', 'ranking', 'recommend', 'nudge'];

// 사이드 패널이 작품 정보를 한 번에 부탁할 수 있는 개수(ensure-plots).
export const ENSURE_PLOTS_MAX = 20;
