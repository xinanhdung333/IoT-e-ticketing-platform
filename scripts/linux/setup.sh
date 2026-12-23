#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "This installer supports Linux only." >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64|aarch64) ;;
  *)
    echo "A 64-bit Linux host is required (x86_64 or aarch64)." >&2
    exit 1
    ;;
esac

if [[ ! -r /etc/os-release ]]; then
  echo "Cannot identify this Linux distribution." >&2
  exit 1
fi
# shellcheck disable=SC1091
source /etc/os-release
if [[ " ${ID:-} ${ID_LIKE:-} " != *debian* && " ${ID:-} " != *ubuntu* && " ${ID:-} " != *raspbian* ]]; then
  echo "This installer currently supports Debian, Ubuntu, and Raspberry Pi OS." >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "apt-get is required on this Debian-family Linux system." >&2
  exit 1
fi
if [[ "$(ps -p 1 -o comm= | tr -d ' ')" != "systemd" ]]; then
  echo "Run this installer on a systemd host, not inside a container or Hadoop task shell." >&2
  exit 1
fi

HOST_IP="${PI_IP:-$(hostname -I | awk '{print $1}')}"
if [[ -z "$HOST_IP" ]]; then
  echo "Could not detect the server address. Re-run with PI_IP=<server-ip>." >&2
  exit 1
fi
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-https://smartqr.tiengion333.trade}"

echo "Installing SmartQR on $(. /etc/os-release; echo "$PRETTY_NAME") ($(uname -m))..."
echo "Public origin: $PUBLIC_ORIGIN"
echo "Set PUBLIC_ORIGIN=https://your-domain before running this script to use another domain."

PI_IP="$HOST_IP" PUBLIC_ORIGIN="$PUBLIC_ORIGIN" bash "$ROOT_DIR/scripts/raspberry-pi/setup.sh"
