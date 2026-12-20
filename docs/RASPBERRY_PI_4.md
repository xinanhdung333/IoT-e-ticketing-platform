# Chạy toàn bộ SmartQR trên Raspberry Pi 4 (không Docker)

Hướng dẫn này chạy web, scanner, API, ba service nội bộ, PostgreSQL, Redis và local gateway trực tiếp trên Raspberry Pi OS 64-bit. Cần Pi 4 8 GB, nguồn ổn định và kết nối mạng. Gateway cổng được giữ nguyên ở `apps/local-gateway`, dùng SQLite và có thể chạy độc lập với các service nền tảng.

## Giới hạn lưu trữ

Thẻ 16 GB có thể chạy bản cài gọn để thử nghiệm, nhưng repo có nhiều ứng dụng Next.js và `npm ci` cộng các bản build chiếm dung lượng đáng kể. Hãy kiểm tra `df -h` trước khi cài và giữ vài GB trống cho PostgreSQL, log và cập nhật. Với vận hành thật, nên dùng SSD USB 3 thay cho microSD để giảm hao mòn và rủi ro hỏng dữ liệu. Đây là ước tính; dung lượng thực tế tùy số trang/build và dữ liệu.

## Cài mới

1. Cài Raspberry Pi OS 64-bit Lite, cập nhật hệ thống, bật SSH nếu cần và đặt DHCP reservation để Pi giữ IP ổn định.
2. Clone repo vào thư mục người dùng trên Pi. Chọn Node.js 22.x và cài PostgreSQL/Redis qua script:

   ```bash
   cd ~/HeThongQRthongminh
   chmod +x scripts/raspberry-pi/setup.sh
   ./scripts/raspberry-pi/setup.sh
   ```

   Script cần sudo, tạo role/database `smartqr`, sinh `.env.pi`, cài npm dependencies, áp dụng migration, build các app và cài service systemd. Nó không chạy seed mẫu.

3. Địa chỉ LAN đầu tiên của Pi được lấy tự động từ `hostname -I`. Có thể chỉ định rõ trước khi cài:

   ```bash
   PI_IP=192.168.1.50 ./scripts/raspberry-pi/setup.sh
   ```

   Nếu đổi IP sau cài, sửa URL public trong `.env.pi`, build lại web và scanner rồi restart:

   ```bash
   set -a; source .env.pi; set +a
   npm run build -w @smartqr/web
   npm run build -w @smartqr/scanner
   sudo systemctl restart smartqr
   ```

4. `PAYMENT_DEMO_MODE=true` được đặt ban đầu. Để dùng thanh toán thật, điền thông tin PayOS, receiver và các cấu hình production trong `.env.pi`; thay key demo bằng secret riêng và cấu hình domain/HTTPS trước khi mở dịch vụ ra Internet.

## Vận hành

- Web: `http://<PI_IP>:3000`
- Scanner: `http://<PI_IP>:3100`
- API: `http://<PI_IP>:4000`
- Services nội bộ: 3003, 3004, 3005
- PostgreSQL/Redis chỉ nên bind loopback khi không cần kết nối từ máy khác.
- Trạng thái: `sudo systemctl status smartqr`
- Log: `sudo journalctl -u smartqr -f`
- Khởi động lại: `sudo systemctl restart smartqr`
- Dừng: `sudo systemctl stop smartqr`

## Chia sẻ web và scanner qua Cloudflare Quick Tunnel

Quick Tunnel tạo hostname ngẫu nhiên, dùng để demo/chia sẻ tạm thời. Cấu hình Nginx trên Pi gom web, API, Socket.IO và scanner cùng một origin; mở duy nhất Nginx qua tunnel. Nginx nghe loopback cổng 8080, API/PostgreSQL/Redis và các service nội bộ không được đưa trực tiếp ra Internet.

Sau khi cài SmartQR và `cloudflared`, mở terminal SSH thứ nhất:

```bash
cloudflared tunnel --url http://127.0.0.1:8080 --allowed-mail your-email@example.com
```

Thay email bằng email được phép truy cập. Lệnh in link `https://....trycloudflare.com`; giữ terminal này chạy. Mở web bằng link đó và scanner ở `<link>/scanner/`. Ai được phép vào cần hoàn tất xác minh email theo Cloudflare.

Để các link thanh toán/demo và callback OAuth dùng đúng hostname tạm hiện tại, copy hostname vừa in (không có dấu `/` cuối), sửa `.env.pi`:

```bash
WEB_ORIGIN=https://ten-ngau-nhien.trycloudflare.com
API_PUBLIC_URL=https://ten-ngau-nhien.trycloudflare.com/backend
```

Sau đó chạy `sudo systemctl restart smartqr`. Nếu dừng tunnel hoặc tạo tunnel mới, hostname sẽ đổi: cập nhật lại hai giá trị trên và restart SmartQR. Callback URL OAuth/PayOS và danh sách redirect URI của nhà cung cấp cũng phải khớp hostname đang dùng; hostname ngẫu nhiên khiến cấu hình này không bền qua lần chạy.

Cloudflare Quick Tunnel phù hợp demo. Dùng domain riêng và named tunnel cho link cố định, OAuth/thanh toán production. Không chạy Quick Tunnel khi `PAYMENT_DEMO_MODE=true` như thể đang nhận thanh toán thật. Link tạm thời chỉ mở dịch vụ web/scanner; dashboard cổng tại 2411 vẫn ở LAN.

Nếu build scanner trước khi bật `/scanner`, chạy lại `set -a; source .env.pi; set +a; npm run build -w @smartqr/scanner` rồi `sudo systemctl restart smartqr`.

Gateway cổng dùng riêng SQLite. Khởi tạo/chạy nếu dùng ESP32 hoặc GM65:

```bash
npm run gateway:init
npm run gateway
```

Trang gateway ở `http://<PI_IP>:2411`; giữ nguyên `gateway-config.json`, SQLite và các gate key khi cập nhật. Cần cho phép các cổng 3000, 3100, 4000 và 2411 trong LAN; không mở các service nội bộ, PostgreSQL hay Redis ra Internet. Nếu trình duyệt truy cập từ địa chỉ LAN thì URL public trong `.env.pi` phải dùng cùng IP/domain để browser gọi API và Socket.IO.

## Cập nhật repo

```bash
git pull
npm ci --include=dev
npm run db:generate
set -a; source .env.pi; set +a
npm run db:migrate:deploy
npm run build -w @smartqr/api
npm run build -w @smartqr/ticket-service
npm run build -w @smartqr/rental-service
npm run build -w @smartqr/qr-service
npm run build -w @smartqr/web
npm run build -w @smartqr/scanner
sudo systemctl restart smartqr
```

Sao lưu PostgreSQL bằng `pg_dump` và sao lưu `apps/local-gateway/data/` cùng `.env.pi` ở nơi an toàn. Không đưa `.env.pi`, database dump hay gate keys lên Git.

## GitHub Actions deployment to Raspberry Pi

`.github/workflows/deploy-pi.yml` deploys after a push to `main` and can also be run manually. It uses a self-hosted GitHub Actions runner on the Pi, so no inbound SSH port is needed. Run the runner as the same Linux user that owns the repository and `.env.pi`.

1. In GitHub, open **Settings → Actions → Runners → New self-hosted runner**. Select Linux ARM64, follow GitHub's install/configure commands, and add the custom label `smartqr-pi`. Install and start the runner with GitHub's `svc.sh` commands so it stays online after SSH closes or the Pi restarts.
2. The deploy script expects the repository at `~/IoT-e-ticketing-platform`. If it is elsewhere, add a repository Actions variable named `SMARTQR_APP_DIR` with the absolute path.
3. Allow the runner user to restart only SmartQR without an interactive sudo prompt:

   ```bash
   PI_USER="$(id -un)"
   printf '%s ALL=(root) NOPASSWD: /usr/bin/systemctl restart smartqr.service, /usr/bin/systemctl is-active --quiet smartqr.service\n' "$PI_USER" | sudo tee /etc/sudoers.d/smartqr-actions >/dev/null
   sudo chmod 0440 /etc/sudoers.d/smartqr-actions
   sudo visudo -cf /etc/sudoers.d/smartqr-actions
   ```

The action fast-forwards the Pi checkout and deploys only what changed. It runs `npm ci` when a package manifest/lockfile changes or dependencies are missing, regenerates Prisma when needed, applies migrations only when Prisma schema/migration files change, and builds only affected workspaces. Shared packages, TypeScript configuration, or dependency changes trigger a full build. Documentation-only changes skip builds and service restart. The action keeps `.env.pi` on the Pi and stops if other tracked local edits are present.
