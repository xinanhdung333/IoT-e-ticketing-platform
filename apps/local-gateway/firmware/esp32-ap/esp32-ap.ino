// SmartQR - ESP32 phát Wi-Fi cho mạng LAN soát vé
// Laptop Gateway (192.168.1.10) và các ESP32 cổng (192.168.1.21, .22, .23...) cùng bắt mạng này.
// Lưu ý: SoftAP của ESP32 chịu tối đa 10 thiết bị, đủ cho 1 laptop + vài cổng demo.
#include <WiFi.h>

const char* AP_SSID = "SmartQR-LAN";
const char* AP_PASS = "smartqr2026";   // tối thiểu 8 ký tự - đổi trước khi dùng thật
const int   AP_CHANNEL = 6;
const int   AP_MAX_CLIENTS = 8;

IPAddress apIp(192, 168, 1, 1);
IPAddress apGateway(192, 168, 1, 1);
IPAddress apSubnet(255, 255, 255, 0);
// DHCP cấp từ .100 trở đi để không đụng IP tĩnh của laptop (.10) và các cổng (.21-.29).
IPAddress dhcpStart(192, 168, 1, 100);

const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  WiFi.mode(WIFI_AP);
  WiFi.softAPConfig(apIp, apGateway, apSubnet, dhcpStart);
  bool ok = WiFi.softAP(AP_SSID, AP_PASS, AP_CHANNEL, false, AP_MAX_CLIENTS);
  WiFi.setSleep(false);  // giảm độ trễ cho các cổng
  Serial.printf("\nSmartQR-LAN %s - SSID: %s  IP: %s\n", ok ? "OK" : "LOI", AP_SSID, WiFi.softAPIP().toString().c_str());
}

void loop() {
  static uint32_t last = 0;
  if (millis() - last > 5000) {
    last = millis();
    Serial.printf("Thiet bi dang ket noi: %d\n", WiFi.softAPgetStationNum());
  }
  // Nháy LED: số lần nháy = số thiết bị đang kết nối.
  int n = WiFi.softAPgetStationNum();
  for (int i = 0; i < n; i++) { digitalWrite(LED_PIN, HIGH); delay(120); digitalWrite(LED_PIN, LOW); delay(120); }
  delay(1500);
}
