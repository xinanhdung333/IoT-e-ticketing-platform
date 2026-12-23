#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_USER="${SUDO_USER:-$USER}"
NODE_MAJOR=22
PI_IP="${PI_IP:-$(hostname -I | awk '{print $1}')}"
PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-https://smartqr.tiengion333.trade}"
if [[ -z "$PI_IP" ]]; then
  echo "Could not detect the host address. Re-run with PI_IP=<server-ip>." >&2
  exit 1
fi

case "$(uname -m)" in
  aarch64|x86_64) ;;
  *)
    echo "SmartQR native setup requires a 64-bit Linux host (aarch64 or x86_64)." >&2
    exit 1
    ;;
esac

echo "Installing native SmartQR dependencies..."
sudo apt-get update
sudo apt-get install -y ca-certificates curl git build-essential python3 make g++ postgresql postgresql-contrib redis-server nginx
if ! command -v node >/dev/null || [[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt "$NODE_MAJOR" ]]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo systemctl enable --now postgresql redis-server

ENV_FILE="$ROOT_DIR/.env.pi"
DB_PASSWORD="$(openssl rand -hex 24)"
sudo -u postgres psql -p 5432 -v ON_ERROR_STOP=1 -v dbpass="$DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE smartqr LOGIN PASSWORD %L', :'dbpass') WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'smartqr')\gexec
SELECT format('ALTER ROLE smartqr WITH LOGIN PASSWORD %L', :'dbpass')\gexec
SELECT 'CREATE DATABASE smartqr OWNER smartqr' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'smartqr')\gexec
SQL
PGPASSWORD="$DB_PASSWORD" psql -h 127.0.0.1 -p 5432 -U smartqr -d smartqr -v ON_ERROR_STOP=1 -c 'SELECT 1' >/dev/null || {
  echo "PostgreSQL TCP login failed for smartqr at 127.0.0.1:5432. Check that the running cluster listens on port 5432 and that DATABASE_URL in $ENV_FILE points to it." >&2
  exit 1
}
echo "PostgreSQL TCP login verified for smartqr at 127.0.0.1:5432."

cd "$ROOT_DIR"
# The Pi builds Nest and Next apps in production mode; their CLIs are devDependencies.
npm ci --include=dev
npm run db:generate

if [[ ! -f "$ENV_FILE" ]]; then
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
DATABASE_URL=postgresql://smartqr:${DB_PASSWORD}@127.0.0.1:5432/smartqr?schema=public
REDIS_URL=redis://127.0.0.1:6379
JWT_SECRET=$(openssl rand -hex 32)
QR_JWT_SECRET=$(openssl rand -hex 32)
API_KEY_PEPPER=$(openssl rand -hex 32)
API_SECRET_ENCRYPTION_KEY=$(openssl rand -hex 32)
PAYMENT_LINK_SECRET=$(openssl rand -hex 32)
PAYOS_WEBHOOK_SECRET=$(openssl rand -hex 32)
INTERNAL_SERVICE_TOKEN=$(openssl rand -hex 32)
PAYMENT_DEMO_MODE=false
DEMO_TICKET_PURCHASE_ENABLED=false
NEXT_PUBLIC_DEMO_TICKET_PURCHASE_ENABLED=false
PAYOS_RECEIVER_BANK_NAME=MB
PAYOS_RECEIVER_ACCOUNT_NUMBER=
WEB_ORIGIN=${PUBLIC_ORIGIN}
SCANNER_ORIGIN=${PUBLIC_ORIGIN}
NEXT_PUBLIC_API_URL=
NEXT_PUBLIC_SOCKET_URL=
NEXT_PUBLIC_SCANNER_URL=/scanner
NEXT_BASE_PATH=/scanner
API_PUBLIC_URL=/backend
GOOGLE_REDIRECT_URI=${PUBLIC_ORIGIN}/auth/google/callback
TICKET_SERVICE_URL=http://127.0.0.1:3003
RENTAL_SERVICE_URL=http://127.0.0.1:3004
QR_SERVICE_URL=http://127.0.0.1:3005
PORT=4000
EOF
  chmod 600 "$ENV_FILE"
  echo "Created $ENV_FILE. Configure the Pi LAN address and real payment credentials there before production use."
fi

echo "Using host address ${PI_IP} for web, scanner, and API URLs."

# This installer configures a production service; demo payments are rejected by production validation.
if grep -q '^PAYMENT_DEMO_MODE=true$' "$ENV_FILE"; then
  sed -i 's/^PAYMENT_DEMO_MODE=true$/PAYMENT_DEMO_MODE=false/' "$ENV_FILE"
fi

set -a
source <(sed '/^DATABASE_URL=/d' "$ENV_FILE")
set +a
DEMO_TICKET_PURCHASE_ENABLED="${DEMO_TICKET_PURCHASE_ENABLED:-false}"
NEXT_PUBLIC_DEMO_TICKET_PURCHASE_ENABLED="${NEXT_PUBLIC_DEMO_TICKET_PURCHASE_ENABLED:-false}"
# Rebuild the URL from the exact password used above, so shell expansion or URL escaping
# in an existing .env.pi cannot make Prisma use credentials different from PostgreSQL.
DATABASE_URL="$(node -e 'process.stdout.write(`postgresql://smartqr:${encodeURIComponent(process.argv[1])}@127.0.0.1:5432/smartqr?schema=public`)' "$DB_PASSWORD")"
export DATABASE_URL
sed -i "s|^DATABASE_URL=.*|DATABASE_URL=${DATABASE_URL}|" "$ENV_FILE"
echo "Updated DATABASE_URL in $ENV_FILE to match the PostgreSQL role."
ENV_UPDATED=0
if [[ "$WEB_ORIGIN" == http://localhost:* || "$WEB_ORIGIN" == http://127.0.0.1:* ]]; then
  WEB_ORIGIN="$PUBLIC_ORIGIN"
  ENV_UPDATED=1
fi
if [[ "$SCANNER_ORIGIN" == http://localhost:* || "$SCANNER_ORIGIN" == http://127.0.0.1:* ]]; then
  SCANNER_ORIGIN="$PUBLIC_ORIGIN"
  ENV_UPDATED=1
fi
if [[ -n "$NEXT_PUBLIC_SOCKET_URL" ]]; then
  NEXT_PUBLIC_SOCKET_URL=
  ENV_UPDATED=1
fi
if [[ -n "$NEXT_PUBLIC_API_URL" ]]; then
  NEXT_PUBLIC_API_URL=
  ENV_UPDATED=1
fi
if [[ "$NEXT_PUBLIC_SCANNER_URL" != /scanner ]]; then
  NEXT_PUBLIC_SCANNER_URL=/scanner
  ENV_UPDATED=1
fi
if [[ "${NEXT_BASE_PATH:-}" != /scanner ]]; then
  NEXT_BASE_PATH=/scanner
  ENV_UPDATED=1
fi
if [[ "$NEXT_PUBLIC_SCANNER_URL" == http://localhost:* || "$NEXT_PUBLIC_SCANNER_URL" == http://127.0.0.1:* ]]; then
  NEXT_PUBLIC_SCANNER_URL="/scanner"
  ENV_UPDATED=1
fi
if [[ "$API_PUBLIC_URL" != /backend ]]; then
  API_PUBLIC_URL="/backend"
  ENV_UPDATED=1
fi
export WEB_ORIGIN SCANNER_ORIGIN NEXT_PUBLIC_API_URL NEXT_PUBLIC_SOCKET_URL NEXT_PUBLIC_SCANNER_URL NEXT_BASE_PATH API_PUBLIC_URL DEMO_TICKET_PURCHASE_ENABLED NEXT_PUBLIC_DEMO_TICKET_PURCHASE_ENABLED
if [[ "$ENV_UPDATED" == 1 ]]; then
  sed -i \
    -e "s|^WEB_ORIGIN=.*|WEB_ORIGIN=${WEB_ORIGIN}|" \
    -e "s|^SCANNER_ORIGIN=.*|SCANNER_ORIGIN=${SCANNER_ORIGIN}|" \
    -e "s|^NEXT_PUBLIC_API_URL=.*|NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}|" \
    -e "s|^NEXT_PUBLIC_SOCKET_URL=.*|NEXT_PUBLIC_SOCKET_URL=${NEXT_PUBLIC_SOCKET_URL}|" \
    -e "s|^NEXT_PUBLIC_SCANNER_URL=.*|NEXT_PUBLIC_SCANNER_URL=${NEXT_PUBLIC_SCANNER_URL}|" \
    -e "s|^NEXT_BASE_PATH=.*|NEXT_BASE_PATH=${NEXT_BASE_PATH}|" \
    -e "s|^API_PUBLIC_URL=.*|API_PUBLIC_URL=${API_PUBLIC_URL}|" "$ENV_FILE"
fi
if ! grep -q '^NEXT_BASE_PATH=' "$ENV_FILE"; then
  echo 'NEXT_BASE_PATH=/scanner' >> "$ENV_FILE"
fi

DATABASE_URL="$DATABASE_URL" npm run db:migrate:deploy
npm run build -w @smartqr/api
npm run build -w @smartqr/ticket-service
npm run build -w @smartqr/rental-service
npm run build -w @smartqr/qr-service
npm run build -w @smartqr/web
npm run build -w @smartqr/scanner

sudo install -m 0644 "$ROOT_DIR/scripts/raspberry-pi/smartqr.service" /etc/systemd/system/smartqr.service
sudo sed -i "s|__APP_DIR__|$ROOT_DIR|g; s|__APP_USER__|$APP_USER|g" /etc/systemd/system/smartqr.service
sudo install -m 0644 "$ROOT_DIR/scripts/raspberry-pi/smartqr-nginx.conf" /etc/nginx/sites-available/smartqr
sudo ln -sfn /etc/nginx/sites-available/smartqr /etc/nginx/sites-enabled/smartqr
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl restart nginx
sudo systemctl daemon-reload
sudo systemctl enable smartqr.service
sudo systemctl restart smartqr.service
echo "Installed. Logs: sudo journalctl -u smartqr -f"
