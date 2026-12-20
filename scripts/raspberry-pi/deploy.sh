#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="${SMARTQR_APP_DIR:-$HOME/IoT-e-ticketing-platform}"
BRANCH="main"

if [[ ! -d "$APP_DIR/.git" ]]; then
  echo "SmartQR checkout not found at $APP_DIR. Set SMARTQR_APP_DIR to the Pi repository path." >&2
  exit 1
fi

current_branch="$(git -C "$APP_DIR" branch --show-current)"
if [[ "$current_branch" != "$BRANCH" ]]; then
  echo "Expected production checkout on $BRANCH, found $current_branch." >&2
  exit 1
fi

# The API prebuild script updates this generated, tracked file. Discard that one
# generated change before fast-forwarding; preserve and report all other edits.
git -C "$APP_DIR" restore -- apps/api/src/generated/build-timestamp.ts
local_changes="$(git -C "$APP_DIR" status --porcelain --untracked-files=no)"
if [[ -n "$local_changes" ]]; then
  echo "Refusing deployment because the Pi checkout has other tracked local changes:" >&2
  printf '%s\n' "$local_changes" >&2
  exit 1
fi

git -C "$APP_DIR" fetch --prune origin "$BRANCH"
previous_sha="$(git -C "$APP_DIR" rev-parse HEAD)"
git -C "$APP_DIR" merge --ff-only "origin/$BRANCH"
deploy_sha="$(git -C "$APP_DIR" rev-parse HEAD)"

if [[ "$previous_sha" == "$deploy_sha" ]]; then
  echo "Pi is already up to date at ${deploy_sha:0:7}; nothing to deploy."
  exit 0
fi

cd "$APP_DIR"
mapfile -t changed_files < <(git diff --name-only "$previous_sha" "$deploy_sha")
printf 'Changed files in deployment:\n'
printf '  %s\n' "${changed_files[@]}"

needs_install=false
needs_prisma_generate=false
needs_migration=false
build_api=false
build_ticket=false
build_rental=false
build_qr=false
build_web=false
build_scanner=false
build_all=false

for file in "${changed_files[@]}"; do
  case "$file" in
    packages/database/prisma/schema.prisma)
      needs_prisma_generate=true
      needs_migration=true
      build_all=true
      ;;
    packages/database/prisma/migrations/*)
      needs_migration=true
      build_api=true
      build_ticket=true
      build_rental=true
      build_qr=true
      ;;
    package.json|package-lock.json|apps/*/package.json|packages/*/package.json)
      needs_install=true
      needs_prisma_generate=true
      build_all=true
      ;;
    tsconfig*.json|*/tsconfig*.json|nest-cli.json|apps/*/nest-cli.json)
      build_all=true
      ;;
    packages/*)
      build_all=true
      ;;
    apps/api/*) build_api=true ;;
    apps/ticket-service/*) build_ticket=true ;;
    apps/rental-service/*) build_rental=true ;;
    apps/qr-service/*) build_qr=true ;;
    apps/web/*) build_web=true ;;
    apps/scanner/*) build_scanner=true ;;
  esac
done

if [[ ! -d node_modules || ! -f node_modules/.package-lock.json ]]; then
  needs_install=true
fi

if [[ "$needs_install" == true ]]; then
  echo "Installing dependencies because a package manifest/lockfile changed or node_modules is incomplete."
  npm ci --include=dev
fi

if [[ "$needs_prisma_generate" == true || ! -f node_modules/.prisma/client/index.d.ts ]]; then
  npm run db:generate
fi

set -a
source .env.pi
set +a
if [[ "$needs_migration" == true ]]; then
  npm run db:migrate:deploy
fi

if [[ "$build_all" == true ]]; then
  build_api=true
  build_ticket=true
  build_rental=true
  build_qr=true
  build_web=true
  build_scanner=true
fi

build_count=0
if [[ "$build_api" == true ]]; then npm run build -w @smartqr/api; build_count=$((build_count + 1)); fi
if [[ "$build_ticket" == true ]]; then npm run build -w @smartqr/ticket-service; build_count=$((build_count + 1)); fi
if [[ "$build_rental" == true ]]; then npm run build -w @smartqr/rental-service; build_count=$((build_count + 1)); fi
if [[ "$build_qr" == true ]]; then npm run build -w @smartqr/qr-service; build_count=$((build_count + 1)); fi
if [[ "$build_web" == true ]]; then npm run build -w @smartqr/web; build_count=$((build_count + 1)); fi
if [[ "$build_scanner" == true ]]; then npm run build -w @smartqr/scanner; build_count=$((build_count + 1)); fi

if [[ "$build_count" -eq 0 && "$needs_migration" != true ]]; then
  echo "No runtime or database files changed; dependencies, builds, and service restart are skipped."
  exit 0
fi

sudo -n systemctl restart smartqr.service
sudo -n systemctl is-active --quiet smartqr.service
echo "SmartQR deployed from ${deploy_sha:0:7}; built ${build_count} workspace(s), service is active."
