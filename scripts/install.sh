#!/usr/bin/env bash
# 나의 Zeta MBTI 설치 도우미.
# 저장소를 받고, 테스트를 돌리고, 크롬의 확장 화면과 확장 폴더를 열어 준다.
# 크롬은 보안 때문에 명령어로 확장을 바로 설치하지 못하게 막아 두어서, 마지막 "불러오기"만 사람이 누른다.
set -euo pipefail

REPO_URL="https://github.com/freeftr/zeta-taste"
DIR="${ZETA_DIR:-$HOME/zeta-taste}"

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# 1. 저장소 준비. 이 스크립트를 저장소 안에서 돌리면 그 폴더를 쓴다.
# curl 로 받아 바로 돌리면 스크립트 파일이 없으므로 그때는 새로 받는다.
HERE=""
if [ -f "${BASH_SOURCE[0]:-}" ]; then HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"; fi
if [ -n "$HERE" ] && [ -f "$HERE/manifest.json" ] && grep -q '"나의 Zeta MBTI"' "$HERE/manifest.json"; then
  DIR="$HERE"
  say "1/3 이미 받은 저장소를 씁니다: $DIR"
elif [ -f "$DIR/manifest.json" ]; then
  say "1/3 이미 받은 저장소가 있어 최신으로 맞춥니다: $DIR"
  if [ -d "$DIR/.git" ]; then git -C "$DIR" pull --ff-only || echo "최신으로 맞추지 못했습니다. 있는 그대로 씁니다."; fi
else
  say "1/3 저장소를 받습니다: $DIR"
  if command -v git >/dev/null 2>&1; then
    git clone --depth 1 "$REPO_URL.git" "$DIR"
  else
    mkdir -p "$DIR"
    curl -fsSL "$REPO_URL/archive/refs/heads/main.tar.gz" | tar -xz --strip-components 1 -C "$DIR"
  fi
fi

# 2. 테스트. Node 가 없으면 건너뛴다. 확장을 쓰는 데에는 Node 가 필요 없다.
if command -v node >/dev/null 2>&1; then
  say "2/3 테스트를 돌립니다"
  (cd "$DIR" && npm test --silent) && echo "테스트를 통과했습니다."
else
  say "2/3 Node 가 없어 테스트는 건너뜁니다 (확장 사용에는 필요 없음)"
fi

# 3. 크롬의 확장 화면과 확장 폴더를 연다.
say "3/3 크롬의 확장 화면을 엽니다"
if [ -z "${ZETA_NO_OPEN:-}" ]; then
  case "$(uname)" in
    Darwin)
      printf '%s' "$DIR" | pbcopy
      open -a "Google Chrome" "chrome://extensions" || echo "크롬을 열지 못했습니다. 주소창에 chrome://extensions 를 직접 여세요."
      open "$DIR"
      ;;
    Linux)
      (google-chrome "chrome://extensions" >/dev/null 2>&1 &) || true
      ;;
  esac
fi

cat <<MSG

남은 일은 크롬 화면에서 세 번 누르는 것뿐입니다.
  1. 오른쪽 위 "개발자 모드"를 켭니다.
  2. "압축해제된 확장 프로그램을 로드합니다"를 누릅니다.
  3. 이 폴더를 고릅니다: $DIR
     (macOS 에서는 폴더 경로를 클립보드에 복사해 두었습니다. 폴더 고르는 창에서 ⌘⇧G 를 누르고 붙여 넣으세요.)

그다음 열려 있던 제타 탭을 새로 고치고, 제타의 대화 목록을 한 번 열어 두면 준비가 끝납니다.
MSG
