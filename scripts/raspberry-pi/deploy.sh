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
git -C "$APP_DIR" merge --ff-only "origin/$BRANCH"

cd "$APP_DIR"
npm ci --include=dev
npm run db:generate

set -a
source .env.pi
set +a
npm run db:migrate:deploy

npm run build -w @smartqr/api
npm run build -w @smartqr/ticket-service
npm run build -w @smartqr/rental-service
npm run build -w @smartqr/qr-service
npm run build -w @smartqr/web
npm run build -w @smartqr/scanner

sudo -n systemctl restart smartqr.service
sudo -n systemctl is-active --quiet smartqr.service
echo "SmartQR deployed from $(git rev-parse --short HEAD) and is active."
