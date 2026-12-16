#!/bin/sh
# 자동 배포를 한 번 확인한다. deployer 컨테이너(compose.yml)가 2분마다 실행한다.
#
# main에 병합되고 CI(테스트·이미지 확인)가 통과하면 CI가 GHCR에 이미지를 올린다 (.github/workflows/ci.yml publish).
# 여기서는 ghcr.io/gusring/gusring-server:main 이 가리키는 커밋이 바뀌었는지 보고, 바뀌었으면 deploy.sh와 같은 순서로 배포한다:
#   이미지 받기 → DB 백업 → 설정 파일 갱신(.env 제외) → TAG 바꾸고 재시작 → 정상 확인, 실패하면 이전 TAG로 되돌림
#
# 멈추기: .env에 AUTO_DEPLOY=0   기록: deploy-log.txt   상태: .auto-deploy-last (마지막으로 처리한 커밋)
# 손으로 rollback 해도 main이 그대로면 다시 올리지 않는다 (처리한 커밋은 다시 보지 않음)
set -eu
DIR=/share/Container/gusring
cd "$DIR"
REG=ghcr.io/gusring
LOG=$DIR/deploy-log.txt
STATE=$DIR/.auto-deploy-last
OWNER=$(stat -c %u:%g "$DIR")

log() { echo "$(date '+%F %T') $*" | tee -a "$LOG"; }
envval() { grep "^$1=" .env | tail -1 | cut -d= -f2-; }
# .env는 권한 600, 소유자 gkdmsgus. sed -i는 새 파일을 만들어 소유자가 root로 바뀌므로 내용만 덮어쓴다
setenv() {
  if grep -q "^$1=" .env; then new=$(sed "s|^$1=.*|$1=$2|" .env); else new=$(cat .env; echo "$1=$2"); fi
  printf '%s\n' "$new" > .env
}
mark() { printf '%s\n' "$1" > "$STATE"; chown "$OWNER" "$STATE"; }
# 실행 중인 스크립트가 깨지지 않게 새 파일로 바꿔 끼우고, 손 배포(scp)가 덮어쓸 수 있게 소유자를 맞춘다
put() { cp "$1" "$2.new" && chown "$OWNER" "$2.new" && chmod 644 "$2.new" && mv -f "$2.new" "$2"; }

[ "$(envval AUTO_DEPLOY)" = "0" ] && exit 0

# 받지 못하면(네트워크 등) 다음 확인 때 다시. 2분마다 쌓이지 않게 기록 파일에는 남기지 않는다
docker pull -q "$REG/gusring-server:main" >/dev/null 2>&1 || { echo "$(date '+%F %T') GHCR main 이미지 확인 실패"; exit 0; }
SHA=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$REG/gusring-server:main")
TAG=$(printf %s "$SHA" | cut -c1-7)
[ -n "$TAG" ] || exit 0
CUR=$(envval TAG)
[ -f "$STATE" ] || mark "$CUR"
[ "$TAG" = "$(cat "$STATE")" ] && exit 0
if [ "$TAG" = "$CUR" ]; then mark "$TAG"; exit 0; fi   # 손으로 이미 배포함

log "자동 배포 시작: $CUR → $TAG"
if ! docker pull -q "$REG/gusring-migrate:$TAG" >/dev/null || ! docker pull -q "$REG/gusring-server:$TAG" >/dev/null; then
  log "이미지 받기 실패 → 다음 확인 때 다시"; exit 0
fi
docker tag "$REG/gusring-server:$TAG" "gusring-server:$TAG"
docker tag "$REG/gusring-migrate:$TAG" "gusring-migrate:$TAG"

SRC=/tmp/gusring-src; rm -rf "$SRC"; mkdir -p "$SRC"
if ! wget -qO- "https://codeload.github.com/gusring/gusring-server/tar.gz/$SHA" | tar -xz -C "$SRC"; then
  log "설정 파일 받기 실패 → 다음 확인 때 다시"; exit 0
fi
N=$(ls -d "$SRC"/*/deploy/nas)

if ! docker compose exec -T backup sh /backup-loop.sh now >>"$LOG" 2>&1; then
  log "DB 백업 실패 → 배포하지 않음. 손으로 확인 필요 ($TAG)"; mark "$TAG"; exit 0
fi

mkdir -p nginx/templates backup
for f in "$N"/compose.yml "$N"/README.md "$N"/*.sh; do put "$f" "$(basename "$f")"; done
for f in "$N"/nginx/*.sh; do put "$f" "nginx/$(basename "$f")"; done
for f in "$N"/nginx/templates/*.template; do put "$f" "nginx/templates/$(basename "$f")"; done
put "$N/backup/backup-loop.sh" backup/backup-loop.sh

OLD_PREV=$(envval PREV_TAG)
setenv PREV_TAG "$CUR"; setenv TAG "$TAG"

# app이 그 TAG 이미지로 healthy가 될 때까지 (최대 90초)
healthy() {
  for _ in $(seq 1 30); do
    id=$(docker compose ps -q app 2>/dev/null)
    [ -n "$id" ] && [ "$(docker inspect -f '{{.State.Health.Status}} {{.Config.Image}}' "$id")" = "healthy gusring-server:$1" ] && return 0
    sleep 3
  done
  return 1
}

# deployer 자신은 다시 띄우지 않는다 (지금 이 스크립트가 끊긴다). deployer 설정이 바뀌면 손으로 docker compose up -d deployer
SERVICES=$(docker compose config --services | grep -vx deployer)
ok=1
docker compose config --quiet >>"$LOG" 2>&1 || ok=0
[ $ok = 1 ] && { docker compose up -d --wait --wait-timeout 180 $SERVICES 2>&1 | grep -vE '^inserted' | tail -3 >>"$LOG" || true; }
[ $ok = 1 ] && healthy "$TAG" || ok=0

if [ $ok = 1 ]; then
  # 설정 파일만 바뀌면 up이 Nginx를 다시 띄우지 않는다 → 설정을 다시 골라 무중단으로 다시 읽기
  docker compose exec -T nginx sh -c 'sh /gusring/select-conf.sh && nginx -s reload' >>"$LOG" 2>&1 || log "Nginx 설정 다시 읽기 실패 (이전 설정으로 동작 중)"
  mark "$TAG"
  log "자동 배포 완료: $TAG"
  # 받은 GHCR 이름표만 떼고(이미지는 gusring-*:TAG로 남음), 오래된 버전은 최근 5개만 남긴다
  docker rmi "$REG/gusring-server:$TAG" "$REG/gusring-migrate:$TAG" >/dev/null 2>&1 || true
  for repo in gusring-server gusring-migrate; do
    docker images "$repo" --format '{{.Tag}}' | tail -n +6 | while read -r t; do
      [ "$t" = "$TAG" ] || [ "$t" = "$CUR" ] || docker rmi "$repo:$t" >/dev/null 2>&1 || true
    done
  done
else
  log "정상 확인 실패 → $CUR 로 되돌림 (실패한 $TAG 는 다시 시도하지 않음, 고쳐서 다시 병합)"
  setenv TAG "$CUR"; setenv PREV_TAG "$OLD_PREV"
  docker compose up -d --wait --wait-timeout 180 app nginx 2>&1 | tail -2 >>"$LOG" || true
  mark "$TAG"
  if healthy "$CUR"; then log "되돌리기 완료: $CUR"; else log "되돌린 뒤에도 정상 응답 없음. 바로 확인 필요"; fi
fi
