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

Gateway cổng dùng riêng SQLite. Khởi tạo/chạy nếu dùng ESP32 hoặc GM65:

```bash
npm run gateway:init
npm run gateway
```

Trang gateway ở `http://<PI_IP>:2411`; giữ nguyên `gateway-config.json`, SQLite và các gate key khi cập nhật. Cần cho phép các cổng 3000, 3100, 4000 và 2411 trong LAN; không mở các service nội bộ, PostgreSQL hay Redis ra Internet. Nếu trình duyệt truy cập từ địa chỉ LAN thì URL public trong `.env.pi` phải dùng cùng IP/domain để browser gọi API và Socket.IO.

## Cập nhật repo

```bash
git pull
npm ci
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
