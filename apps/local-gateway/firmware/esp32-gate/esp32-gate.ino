// SmartQR - ESP32 cổng soát vé (SP-01), mạng LAN phát từ điện thoại
// Luồng: GM65 đọc QR -> POST <GATEWAY_URL>/api/scan -> mở barrier / báo lỗi.
// Thư viện: U8g2, ArduinoJson (v7), ESP32Servo.
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <U8g2lib.h>
#include <ESP32Servo.h>
#include <Preferences.h>
#include <Ed25519.h>
#include <mbedtls/sha256.h>
#include <DHT.h>

// ====== CẤU HÌNH (đổi rồi nạp lại cho từng cổng) ======
const char* WIFI_SSID   = "SmartQR-Hotspot";      // tên hotspot điện thoại
const char* WIFI_PASS   = "matkhauhotspot";
const char* GATEWAY_URL = "http://192.168.43.10:2411"; // IP laptop in ra khi chạy gateway
const char* GATE_ID     = "gate-1";
const char* GATE_KEY    = "dan-X-Gate-Key-trong-gateway-config";  // X-Gate-Key, không in ra Serial
// Direct cloud mode: set API_URL and one-use PAIRING_CODE. Empty API_URL keeps LAN mode.
const char* API_URL = "";
const char* PAIRING_CODE = "";

// ====== CHÂN KẾT NỐI ======
const int QR_RX = 16, QR_TX = 17;             // GM65 UART 9600
const int PIN_SERVO = 18, PIN_BUZZER = 19;
const int PIN_LED_R = 25, PIN_LED_G = 26, PIN_LED_B = 27;
// Test sensor (DHT22). Set the GPIO to match your wiring, or set SENSOR_TYPE to DHT11.
const int PIN_TEMP_SENSOR = 4;
#define SENSOR_TYPE DHT22
const char* TEMP_SENSOR_TYPE = "DHT22";
const int SERVO_CLOSED = 0, SERVO_OPEN = 90, OPEN_MS = 3000;
const uint32_t SAME_QR_COOLDOWN_MS = 5000;

U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE);  // SDA 21, SCL 22
Servo barrier;
bool gatewayUp = false;
bool onlineMode = false;
uint32_t okToday = 0, lastHealth = 0;
Preferences gatePrefs;
DHT tempSensor(PIN_TEMP_SENSOR, SENSOR_TYPE);
String lastScannedQr;
uint32_t lastScannedAt = 0;
uint8_t devicePrivateKey[32], devicePublicKey[32];
String deviceToken, deviceNonce;
uint64_t requestCounter = 0;
uint32_t lastTemperaturePost = 0;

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
  Serial.printf("[WIFI] Ket noi %s ...\n", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);           // DHCP: dien thoai tu cap IP
  show("DANG KET NOI", WIFI_SSID);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  if (WiFi.status() == WL_CONNECTED)
    Serial.printf("[WIFI] OK IP=%s RSSI=%d\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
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

void postTemperature() {
  if (WiFi.status() != WL_CONNECTED) return;
  float temperature = tempSensor.readTemperature();
  if (isnan(temperature)) {
    Serial.println("[TEMP] Khong doc duoc cam bien; kiem tra DHT va GPIO");
    return;
  }
  JsonDocument body;
  body["gate_id"] = GATE_ID;
  body["temperature_c"] = temperature;
  body["sensor"] = TEMP_SENSOR_TYPE;
  String json;
  serializeJson(body, json);
  HTTPClient http;
  http.setTimeout(3000);
  if (!http.begin(String(GATEWAY_URL) + "/api/telemetry/temperature")) return;
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(json);
  Serial.printf("[TEMP] %.1f C -> POST /api/telemetry/temperature (%d)\n", temperature, code);
  http.end();
}

String encode64(const uint8_t* src, size_t len) {
  static const char* alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  String out;
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = (uint32_t)src[i] << 16;
    if (i + 1 < len) v |= (uint32_t)src[i + 1] << 8;
    if (i + 2 < len) v |= src[i + 2];
    out += alphabet[(v >> 18) & 63]; out += alphabet[(v >> 12) & 63];
    if (i + 1 < len) out += alphabet[(v >> 6) & 63];
    if (i + 2 < len) out += alphabet[v & 63];
  }
  return out;
}

String publicPem() {
  uint8_t der[44] = {0x30,0x2a,0x30,0x05,0x06,0x03,0x2b,0x65,0x70,0x03,0x21,0x00};
  memcpy(der + 12, devicePublicKey, 32);
  String encoded = encode64(der, sizeof(der));
  encoded.replace('-', '+'); encoded.replace('_', '/');
  while (encoded.length() % 4) encoded += '=';
  String pem = "-----BEGIN PUBLIC KEY-----\n";
  for (size_t i = 0; i < encoded.length(); i += 64) pem += encoded.substring(i, i + 64) + "\n";
  return pem + "-----END PUBLIC KEY-----\n";
}

String sha256(const String& value) {
  uint8_t digest[32]; char hex[65];
  mbedtls_sha256((const uint8_t*)value.c_str(), value.length(), digest, 0);
  for (int i = 0; i < 32; i++) sprintf(hex + i * 2, "%02x", digest[i]);
  hex[64] = 0; return String(hex);
}

bool signedApi(const String& method, const String& path, const String& body, JsonDocument& result) {
  if (!deviceToken.length() || !deviceNonce.length() || WiFi.status() != WL_CONNECTED) return false;
  requestCounter = gatePrefs.getULong64("counter", 0) + 1;
  gatePrefs.putULong64("counter", requestCounter);
  String counter = String((unsigned long long)requestCounter);
  String canonical = method + "\n" + path + "\n" + counter + "\n" + deviceNonce + "\n" + sha256(body.length() ? body : "{}");
  uint8_t signature[64];
  Ed25519::sign(signature, devicePrivateKey, devicePublicKey, (const uint8_t*)canonical.c_str(), canonical.length());
  HTTPClient http; http.setTimeout(5000);
  if (!http.begin(String(API_URL) + path)) return false;
  http.addHeader("Content-Type", "application/json"); http.addHeader("X-Gate-Token", deviceToken);
  http.addHeader("X-Device-Counter", counter); http.addHeader("X-Device-Nonce", deviceNonce);
  http.addHeader("X-Device-Signature", encode64(signature, sizeof(signature)));
  int code = method == "GET" ? http.GET() : http.POST(body);
  String payload = http.getString(); http.end();
  if (code < 200 || code >= 300 || deserializeJson(result, payload)) return false;
  if (result["device_nonce"].is<const char*>()) {
    deviceNonce = result["device_nonce"].as<String>(); gatePrefs.putString("nonce", deviceNonce);
  }
  return true;
}

bool pairDevice() {
  if (!API_URL[0] || !PAIRING_CODE[0]) return false;
  esp_fill_random(devicePrivateKey, sizeof(devicePrivateKey));
  Ed25519::derivePublicKey(devicePublicKey, devicePrivateKey);
  JsonDocument req; req["pairing_code"] = PAIRING_CODE; req["public_key"] = publicPem(); req["firmware_version"] = "smartqr-esp32/2";
  String body; serializeJson(req, body);
  HTTPClient http; http.setTimeout(8000);
  if (!http.begin(String(API_URL) + "/api/v1/gates/devices/pair")) return false;
  http.addHeader("Content-Type", "application/json"); int code = http.POST(body); JsonDocument res;
  bool ok = code >= 200 && code < 300 && !deserializeJson(res, http.getString()); http.end();
  if (!ok) return false;
  deviceToken = res["device_token"].as<String>(); deviceNonce = res["device_nonce"].as<String>();
  gatePrefs.putBytes("private", devicePrivateKey, sizeof(devicePrivateKey)); gatePrefs.putBytes("public", devicePublicKey, sizeof(devicePublicKey));
  gatePrefs.putString("token", deviceToken); gatePrefs.putString("nonce", deviceNonce); gatePrefs.putULong64("counter", 0);
  return deviceToken.length() && deviceNonce.length();
}

bool heartbeat() {
  JsonDocument body; body["firmware_version"] = "smartqr-esp32/2"; body["mode"] = "online";
  String json; serializeJson(body, json); JsonDocument response;
  return signedApi("POST", String("/api/v1/gates/devices/") + GATE_ID + "/heartbeat", json, response);
}

bool verifyOnline(const String& qr, JsonDocument& response) {
  JsonDocument body; body["qr_jwt"] = qr; body["gate_id"] = GATE_ID;
  String json; serializeJson(body, json);
  return signedApi("POST", String("/api/v1/gates/devices/") + GATE_ID + "/verify", json, response);
}

void handleTicket(String qr) {
  qr.trim();
  if (qr.length() < 10) return;
  Serial.printf("[QR] Doc duoc %d ky tu\n", qr.length());
  led(true, true, false);                      // vang: dang kiem tra
  show("DANG KIEM TRA...");
  connectWifi();
  if (onlineMode) {
    JsonDocument res;
    uint32_t started = millis();
    if (!verifyOnline(qr, res)) { gatewayUp = false; show("LOI API ONLINE", "Kiem tra mang/API"); beep(500); return; }
    gatewayUp = true;
    bool valid = res["valid"] | false;
    String l1 = res["oled"][0] | (valid ? "MOI VAO" : "TU CHOI");
    String l2 = res["oled"][1] | "";
    Serial.printf("[API] Verify -> %s (%lu ms)\n", valid ? "OK" : "DENY", millis() - started);
    if (valid) { okToday++; led(false, true, false); show(l1, l2); beep(120); barrier.write(SERVO_OPEN); delay(OPEN_MS); barrier.write(SERVO_CLOSED); }
    else { led(true, false, false); show(l1, l2); beep(700); delay(1200); }
    return;
  }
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
  Serial.printf("[HTTP] POST /api/scan -> %d (%lu ms)\n", code, millis() - t0);
  if (err) { show("LOI DU LIEU"); beep(600); delay(1200); return; }

  bool valid = res["valid"] | false;
  String l1 = res["oled"][0] | (valid ? "MOI VAO" : "TU CHOI");
  String l2 = res["oled"][1] | "";
  Serial.printf("[VE] %s - %s\n", valid ? "HOP LE" : "TU CHOI", (const char*)(res["code"] | ""));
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
  tempSensor.begin();
  gatePrefs.begin("smartqr-gate", false);
  onlineMode = API_URL[0] != 0;
  deviceToken = gatePrefs.getString("token", ""); deviceNonce = gatePrefs.getString("nonce", "");
  requestCounter = gatePrefs.getULong64("counter", 0);
  if (gatePrefs.getBytesLength("private") == sizeof(devicePrivateKey) && gatePrefs.getBytesLength("public") == sizeof(devicePublicKey)) {
    gatePrefs.getBytes("private", devicePrivateKey, sizeof(devicePrivateKey)); gatePrefs.getBytes("public", devicePublicKey, sizeof(devicePublicKey));
  }
  Serial.printf("\n[BOOT] SmartQR Gate %s\n", GATE_ID);
  connectWifi();
  if (onlineMode) {
    if (!deviceToken.length()) pairDevice();
    gatewayUp = deviceToken.length() && deviceNonce.length() && heartbeat();
  } else checkHealth();
  Serial.printf("[HEALTH] %s %s\n", onlineMode ? "API" : "Gateway", gatewayUp ? "OK" : "KHONG THAY");
  idle();
}

void loop() {
  if (Serial2.available()) {
    // Thu gom mot frame UART toi CR hoac LF; tranh block va bo ky tu CR/LF du.
    static String frame;
    static uint32_t lastByteAt = 0;
    while (Serial2.available()) {
      const char ch = (char)Serial2.read();
      lastByteAt = millis();
      if (ch == '\r' || ch == '\n') {
        frame.trim();
        if (frame.length()) {
          String qr = frame;
          frame = "";
          const uint32_t now = millis();
          if (qr == lastScannedQr && now - lastScannedAt < SAME_QR_COOLDOWN_MS) {
            Serial.println("[QR] Bo qua ma lap trong 5 giay");
          } else {
            lastScannedQr = qr;
            lastScannedAt = now;
            handleTicket(qr);
            idle();
          }
        }
      } else if (frame.length() < 512) {
        frame += ch;
      } else {
        frame = ""; // frame loi/quá dài: bo, tranh xu ly ma rac
        Serial.println("[QR] Frame UART qua dai, bo qua");
      }
    }
    // Mot so cau hinh GM65 khong gui CR/LF: ket thuc frame sau 80ms im lang.
    if (frame.length() && millis() - lastByteAt >= 80) {
      String qr = frame;
      frame = "";
      qr.trim();
      const uint32_t now = millis();
      if (qr.length() && !(qr == lastScannedQr && now - lastScannedAt < SAME_QR_COOLDOWN_MS)) {
        lastScannedQr = qr;
        lastScannedAt = now;
        handleTicket(qr);
        idle();
      } else if (qr.length()) {
        Serial.println("[QR] Bo qua ma lap trong 5 giay");
      }
    }
  }
  if (millis() - lastHealth > 5000) {
    lastHealth = millis();
    connectWifi();
    bool before = gatewayUp;
    if (onlineMode) gatewayUp = heartbeat(); else checkHealth();
    if (before != gatewayUp) {
      Serial.printf("[HEALTH] Gateway %s\n", gatewayUp ? "OK" : "MAT KET NOI");
      idle();
    }
  }
  if (!onlineMode && millis() - lastTemperaturePost > 5000) {
    lastTemperaturePost = millis();
    postTemperature();
  }
}
