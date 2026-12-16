# SmartQR Laptop Gateway: soát vé trong mạng LAN

Ở cổng soát vé, các đầu quét không gọi thẳng lên server online (chậm, phụ thuộc mạng). Thay vào đó, một **laptop trong mạng LAN** làm máy chủ local:

```
[Server online SmartQR :4000]  <-- 4G (có thì đồng bộ, mất thì vẫn quét)
            |
   Laptop Gateway :2411   (SQLite offline + API check vé + dashboard)
            |  Wi-Fi hotspot điện thoại (khuyên dùng, có sẵn 4G)
            |  hoặc ESP32 phát Wi-Fi (firmware/esp32-ap, không có 4G)
   ---------+-----------------------------
   |                 |                   |
 ESP32 Cổng 1     ESP32 Cổng 2       ESP32 Cổng 3     (+ đầu quét GM65, IP do DHCP cấp)
```

## Gateway làm gì

1. **Kéo dữ liệu từ server**: khóa công khai Ed25519 của show, danh sách vé đã bán (kể cả vé đã dùng) và vé bị thu hồi. Tất cả lưu vào `data/gateway.sqlite`.
2. **Check vé cho cổng** (`POST /api/scan`): kiểm tra chữ ký, đúng show, còn hạn, chưa thu hồi, **có trong danh sách**, chưa dùng. Sau đó đánh dấu đã dùng ngay trong DB local. Mỗi lần check mất vài mili-giây.
   - Vì các cổng dùng chung một DB, cùng một vé quét ở cổng 1 rồi đến cổng 2 sẽ bị chặn ngay. Không phải đợi đồng bộ mới phát hiện trùng.
   - Vé hợp lệ nhưng chưa có trong danh sách (vừa bán sau lần kéo gần nhất): nếu đang online, gateway kéo danh sách lại ngay rồi kiểm tra lần nữa.
3. **Đồng bộ định kỳ**: cứ 10 giây đẩy log quét lên server (`/sync`), cứ 30 giây kéo lại vé, khóa và vé thu hồi. Khi mất 4G, cổng tiếp tục quét trong giới hạn `max_offline_minutes`; hết hạn hoặc phát hiện đồng hồ gateway bị lùi thì vé show bị từ chối cho đến khi gateway đồng bộ lại. Log quét vẫn nằm trong SQLite để gửi khi kết nối phục hồi.

## Cài đặt (làm 1 lần)

Cần Node.js 22.13 trở lên (máy bạn đang có Node 24).

**1. Cấp quyền cho gateway trên server.** Vào trang Admin, tìm show đã duyệt, điền Gate ID `lan-gateway` và thời gian offline tối đa (ví dụ 120 phút), rồi bấm **Gán cổng & cấp token**. Copy **device token** hiện ra (token chỉ hiện 1 lần).

**2. Tạo file cấu hình:**

```powershell
cd C:\HeThongQRthongminh\apps\local-gateway
node gateway.mjs init
```

Lệnh này tạo `gateway-config.json` kèm `admin_key` và `X-Gate-Key` ngẫu nhiên cho từng cổng (in ra màn hình). Mở file và:
- dán device token vào `device_token`;
- sửa `api_url` nếu server không chạy trên chính laptop này.

**3. Lấy IP của laptop trong mạng hotspot.** Khi chạy, gateway in ra dòng `Trong LAN: http://<IP>:2411`. Điền địa chỉ đó vào `GATEWAY_URL` trong firmware cổng rồi nạp. Hotspot điện thoại có thể đổi dải IP sau mỗi lần bật lại; khi đó sửa `GATEWAY_URL` và nạp lại. Nếu dùng ESP32 phát Wi-Fi (dải cố định 192.168.1.x), có thể đặt IP tĩnh cho laptop:

```powershell
netsh interface ip set address name="Wi-Fi" static 192.168.1.10 255.255.255.0
```

**4. Cho phép cổng 2411 chỉ trên mạng Ethernet.** Gateway lắng nghe `0.0.0.0` để không bị lỗi khi router cấp IP DHCP mới; Windows Firewall giới hạn kết nối vào qua interface Ethernet. Mở PowerShell bằng quyền Administrator và chạy:

```powershell
New-NetFirewallRule -DisplayName "SmartQR Gateway 2411 Ethernet" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 2411 -InterfaceAlias "Ethernet" -Profile Any
```

Nếu đã tạo rule cũ cho mọi mạng, xóa rule cũ để tránh nó mở cổng qua Wi-Fi/VMware:

```powershell
Remove-NetFirewallRule -DisplayName "SmartQR Gateway 8080" -ErrorAction SilentlyContinue
```

## Chạy

```powershell
npm run gateway          # ở thư mục gốc, hoặc bấm đúp apps\local-gateway\start-gateway.bat
```

- Trên laptop chạy gateway: mở <http://localhost:2411>.
- Trên máy khác cùng Wi-Fi/LAN: mở `http://<IP-LAN-laptop>:2411` (ví dụ `http://192.168.1.100:2411`). IP cụ thể được in trong cửa sổ gateway ở dòng **Dashboard trong LAN**. Nhập `admin_key` trong `gateway-config.json` để xem dữ liệu và thao tác đồng bộ.
- Nếu không vào được, kiểm tra hai máy cùng mạng Wi-Fi/LAN, Windows Firewall đã cho phép TCP 2411 trên mạng Private, và laptop không chuyển mạng/chưa đổi IP. Đặt DHCP reservation cho laptop giúp giữ nguyên địa chỉ.
- Khung **Cảm biến nhiệt độ ESP32** hiển thị lần gửi gần nhất. Firmware mẫu gửi DHT22 mỗi 5 giây tới `POST http://<IP-LAN-laptop>:2411/api/telemetry/temperature` (chỉ để thử telemetry LAN, không cần key); cần cài thư viện Arduino `DHT sensor library` và `Adafruit Unified Sensor`, nối DATA vào GPIO 4 (có thể đổi `PIN_TEMP_SENSOR`). Trạng thái **Đang gửi** nghĩa là gateway nhận telemetry trong vòng 30 giây.
- Đồng bộ thủ công 1 lần: `node gateway.mjs sync`.

### Demo khi chưa có show và phần cứng thật

```powershell
npm run gateway:demo     # tạo show giả + 20 vé + 1 vé "ngoài danh sách"
npm run gateway
```

Chế độ demo không đồng bộ lên server online. Muốn quay về chế độ thật thì xóa thư mục `apps\local-gateway\data`.

### Giả lập cổng ESP32 trên trang scanner (:3100)

Bật **"Quét qua gateway"** ở khung *Chế độ LAN Gateway*, chọn Cổng 1/2/3 và dán `X-Gate-Key` tương ứng. Từ đó mọi lần *Xác minh QR* hoặc *Tải ảnh QR* đều đi đúng đường của cổng thật: LAN → laptop → DB offline.

Ở chế độ demo, nhập thêm admin key rồi bấm *Lấy vé demo ngẫu nhiên* để có sẵn mã vé.

Nếu mở trang scanner từ máy khác trong LAN (ví dụ `http://192.168.1.10:3100`), cần thêm origin đó vào `cors_origins` trong config.

### Mô phỏng mạch kiểu Proteus (không cần phần cứng)

Mở <http://localhost:3100/mo-phong> (hoặc nút *Mô phỏng mạch* trên trang scanner). Mạch chỉ gồm các linh kiện cần dùng: ESP32, đầu quét GM65, OLED SSD1306, servo SG90, còi, LED RGB.

1. Điền `GATEWAY_URL`, `GATE_ID`, `GATE_KEY` (giống hằng số đầu file `.ino`), bấm **Biên dịch & Nạp**.
2. Bấm ▶ ở góc dưới sơ đồ. Virtual Terminal in log Serial giống firmware thật; chân GPIO đổi màu đỏ/xanh theo mức HIGH/LOW.
3. Lấy *Vé demo* hoặc dán mã QR, bấm **Quét**: OLED, LED, còi và barrier phản ứng theo kết quả thật từ Laptop Gateway.
4. Bỏ tick *Điện thoại phát Wi-Fi* để xem cổng báo MẤT KẾT NỐI khi rớt mạng.

Mã nguồn hiển thị trong tab `esp32-gate.ino` chính là `firmware/esp32-gate/esp32-gate.ino`.

## API cho ESP32

```
POST http://192.168.1.10:2411/api/scan
Headers: Content-Type: application/json, X-Gate-Key: <key của cổng>
Body:    { "gate_id": "gate-1", "qr": "<nội dung QR>" }
200 ->   { "valid": true, "code": "accepted", "message": "Hợp lệ - mời vào",
           "oled": ["MOI VAO", "NGUYEN VAN AN"], "tier": "vip", "ms": 2.1 }
```

Mã từ chối (`code`): `already_used`, `not_in_list`, `revoked`, `expired`, `not_yet_valid`, `wrong_event`, `bad_signature`, `unknown_key`, `invalid_format`, `legacy_ticket`. Dòng `oled` đã bỏ dấu tiếng Việt để màn OLED hiển thị được.

`GET /api/health?gate_id=gate-1` (kèm `X-Gate-Key`) dùng làm heartbeat: báo cổng còn sống và hiện ONLINE trên OLED.

## Phần cứng (`firmware/`)

| Sketch | Vai trò |
| --- | --- |
| `esp32-gate/esp32-gate.ino` | Cổng: GM65 (UART 9600, GPIO16/17), OLED SSD1306 I2C, servo GPIO18, còi GPIO19, LED RGB 25/26/27. Nhận IP bằng DHCP từ hotspot |
| `esp32-ap/esp32-ap.ino` | (Tùy chọn) ESP32 phát Wi-Fi `SmartQR-LAN` thay cho điện thoại, IP 192.168.1.1, DHCP từ .100 |

Nạp sketch cổng cho từng ESP32, chỉ đổi `WIFI_SSID`, `WIFI_PASS`, `GATEWAY_URL`, `GATE_ID` và `GATE_KEY`. Thư viện cần cài: U8g2, ArduinoJson 7, ESP32Servo.

## Giới hạn cần biết

- **Hotspot điện thoại** chịu khoảng 10 thiết bị (iPhone ít hơn) và có thể đổi dải IP khi bật lại. Triển khai thật nên dùng router 4G nhỏ để cố định IP.
- **Nếu dùng ESP32 phát Wi-Fi**, mạng đó không có Internet. Muốn laptop có 4G, cắm điện thoại vào laptop qua USB tethering.
- **Server chỉ chấp nhận log offline trong khoảng `max_offline_minutes`** tính từ lần đồng bộ trước. Hãy đặt giá trị này đủ dài cho thời gian có thể mất mạng.
- **Laptop là điểm trung tâm.** Nếu laptop tắt, các cổng báo "MAT KET NOI" (LED vàng). Chế độ dự phòng là quét online hoặc dùng `apps/gate`.
- **Vé định dạng cũ** (JWT, show tạo trước khi có khóa Ed25519) không check offline được; cần quét online.

## Mã thuê API (Smart Pass, mã giảm giá, vé tháng)

Ngoài vé show, gateway còn kiểm được mã của **gói thuê API** khi mất Internet.

1. Mở `http://localhost:2411`, nhập admin key.
2. Mục **Mã thuê API**: dán API key có quyền `ticket:verify` (`sq_live_...` hoặc `sq_test_...`), bấm **Liên kết**.
3. Gateway tải khóa công khai Ed25519 của gói thuê và danh sách mã (cứ 30 giây cập nhật phần thay đổi).

Khi quét, gateway tự kiểm:
- chữ ký Ed25519 (mã cố định và mã đổi 30 giây của Smart Pass);
- số lượt còn lại, hạn dùng, cổng được phép, thu hồi;
- mã động: chỉ nhận mã của 30 giây hiện tại (±1), mỗi mã một lần, mã cố định của thẻ động bị từ chối;
- vé theo giờ (`valid_for_seconds`): lần vào đầu tiên bắt đầu tính giờ.

Lượt dùng được đẩy lên server (`POST /api/v1/access/gateway/events`), mỗi lượt chỉ tính một lần.
Nếu mã đã hết lượt online trong lúc gateway mất mạng, server ghi nhận là xung đột (`conflict`).
Khu vực / chống quay vòng / chống gian lận chỉ chạy khi cổng kiểm online.

Có thể điền sẵn `"api_key"` trong `gateway-config.json` thay vì dùng giao diện.
