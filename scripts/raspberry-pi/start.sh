#!/usr/bin/env bash
set -Eeuo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
set -a
source "$ROOT_DIR/.env.pi"
set +a
cd "$ROOT_DIR"
exec npm run start:pi
