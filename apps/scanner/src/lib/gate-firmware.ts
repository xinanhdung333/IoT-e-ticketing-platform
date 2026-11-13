// Firmware ESP32 cổng soát vé - bản dùng Wi-Fi hotspot điện thoại (DHCP).
// Trang mô phỏng hiển thị đúng mã này và chạy cùng một luồng logic.
export type FirmwareConfig = { ssid: string; pass: string; gatewayUrl: string; gateId: string; gateKey: string };

export function renderFirmware(c: FirmwareConfig) {
  return `// SmartQR - ESP32 cổng soát vé (SP-01), mạng LAN phát từ điện thoại
// Luồng: GM65 đọc QR -> POST <GATEWAY_URL>/api/scan -> mở barrier / báo lỗi.
// Thư viện: U8g2, ArduinoJson (v7), ESP32Servo.
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>
#include <ESP32Servo.h>

// ====== CẤU HÌNH (đổi rồi nạp lại cho từng cổng) ======
const char* WIFI_SSID   = "${c.ssid}";      // tên hotspot điện thoại
const char* WIFI_PASS   = "${c.pass}";
const char* GATEWAY_URL = "${c.gatewayUrl}"; // IP laptop in ra khi chạy gateway
const char* GATE_ID     = "${c.gateId}";
const char* GATE_KEY    = "${c.gateKey ? "********" : ""}";  // X-Gate-Key, không in ra Serial

// ====== CHÂN KẾT NỐI ======
const int QR_RX = 16, QR_TX = 17;             // GM65 UART 9600
const int PIN_SERVO = 18, PIN_BUZZER = 19;
const int PIN_LED_R = 25, PIN_LED_G = 26, PIN_LED_B = 27;
const int SERVO_CLOSED = 0, SERVO_OPEN = 90, OPEN_MS = 3000;

U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);  // SDA 21, SCL 22
Servo barrier;
bool gatewayUp = false;
uint32_t okToday = 0, lastHealth = 0;

void led(bool r, bool g, bool b) { digitalWrite(PIN_LED_R, r); digitalWrite(PIN_LED_G, g); digitalWrite(PIN_LED_B, b); }
void beep(int ms) { digitalWrite(PIN_BUZZER, HIGH); delay(ms); digitalWrite(PIN_BUZZER, LOW); }

void show(const String& l1, const String& l2 = "", const String& l3 = "") {
  oled.clearBuffer();
  oled.setFont(u8g2_font_6x10_tf);
  oled.drawStr(0, 10, (String(GATE_ID) + (gatewayUp ? " ONLINE" : " MAT LAN")).c_str());
  oled.drawStr(104, 10, String(okToday).c_str());
  oled.drawHLine(0, 13, 128);
  oled.setFont(u8g2_font_7x13B_tf);
  oled.drawStr(0, 32, l1.c_str());
  oled.setFont(u8g2_font_6x10_tf);
  oled.drawStr(0, 48, l2.c_str());
  oled.drawStr(0, 62, l3.c_str());
  oled.sendBuffer();
}

void idle() { led(false, false, !gatewayUp); show(gatewayUp ? "MOI QUET VE" : "MAT KET NOI", gatewayUp ? "" : "GATEWAY"); }

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  gatewayUp = false;                          // mat Wi-Fi thi chac chan khong toi duoc gateway
  Serial.printf("[WIFI] Ket noi %s ...\\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);           // DHCP: dien thoai tu cap IP
  show("DANG KET NOI", WIFI_SSID);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  if (WiFi.status() == WL_CONNECTED)
    Serial.printf("[WIFI] OK IP=%s RSSI=%d\\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
  else
    Serial.println("[WIFI] That bai - thu lai sau 5s");
}

void checkHealth() {
  if (WiFi.status() != WL_CONNECTED) { gatewayUp = false; return; }
  HTTPClient http;
  http.setTimeout(1500);
  http.begin(String(GATEWAY_URL) + "/api/health?gate_id=" + GATE_ID);
  http.addHeader("X-Gate-Key", GATE_KEY);
  gatewayUp = http.GET() == 200;
  http.end();
}

void handleTicket(String qr) {
  qr.trim();
  if (qr.length() < 10) return;
  Serial.printf("[QR] Doc duoc %d ky tu\\n", qr.length());
  led(true, true, false);                      // vang: dang kiem tra
  show("DANG KIEM TRA...");
  connectWifi();
  HTTPClient http;
  http.setTimeout(2000);
  http.begin(String(GATEWAY_URL) + "/api/scan");
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Gate-Key", GATE_KEY);
  JsonDocument req;
  req["gate_id"] = GATE_ID;
  req["qr"] = qr;
  String body;
  serializeJson(req, body);
  uint32_t t0 = millis();
  int code = http.POST(body);
  if (code <= 0) {
    http.end();
    gatewayUp = false;
    Serial.println("[HTTP] Khong goi duoc gateway");
    show("MAT KET NOI", "GATEWAY", "Bao nhan vien");
    beep(150); delay(80); beep(150);
    delay(1500);
    return;
  }
  JsonDocument res;
  DeserializationError err = deserializeJson(res, http.getString());
  http.end();
  gatewayUp = true;
  Serial.printf("[HTTP] POST /api/scan -> %d (%lu ms)\\n", code, millis() - t0);
  if (err) { show("LOI DU LIEU"); beep(600); delay(1200); return; }

  bool valid = res["valid"] | false;
  String l1 = res["oled"][0] | (valid ? "MOI VAO" : "TU CHOI");
  String l2 = res["oled"][1] | "";
  Serial.printf("[VE] %s - %s\\n", valid ? "HOP LE" : "TU CHOI", (const char*)(res["code"] | ""));
  if (valid) {
    okToday++;
    led(false, true, false);
    show(l1, l2, String("Ve: ") + (const char*)(res["tier"] | "general"));
    beep(120);
    Serial.println("[GATE] Mo barrier 3s");
    barrier.write(SERVO_OPEN);
    delay(OPEN_MS);
    barrier.write(SERVO_CLOSED);
    Serial.println("[GATE] Dong barrier");
  } else {
    led(true, false, false);
    show(l1, l2);
    beep(700);
    delay(1500);
  }
}

void setup() {
  Serial.begin(115200);
  Serial2.begin(9600, SERIAL_8N1, QR_RX, QR_TX);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_R, OUTPUT); pinMode(PIN_LED_G, OUTPUT); pinMode(PIN_LED_B, OUTPUT);
  barrier.attach(PIN_SERVO);
  barrier.write(SERVO_CLOSED);
  oled.begin();
  Serial.printf("\\n[BOOT] SmartQR Gate %s\\n", GATE_ID);
  connectWifi();
  checkHealth();
  Serial.printf("[HEALTH] Gateway %s\\n", gatewayUp ? "OK" : "KHONG THAY");
  idle();
}

void loop() {
  if (Serial2.available()) {
    String qr = Serial2.readStringUntil('\\r');   // GM65 ket thuc ma bang CR
    while (Serial2.available()) Serial2.read();
    handleTicket(qr);
    idle();
  }
  if (millis() - lastHealth > 5000) {
    lastHealth = millis();
    connectWifi();
    bool before = gatewayUp;
    checkHealth();
    if (before != gatewayUp) {
      Serial.printf("[HEALTH] Gateway %s\\n", gatewayUp ? "OK" : "MAT KET NOI");
      idle();
    }
  }
}
`;
}
