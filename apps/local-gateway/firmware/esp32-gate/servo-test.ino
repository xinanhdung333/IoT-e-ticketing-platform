// SG90: chi mo khi trang web gui POST /open (sau khi QR hop le).
// GPIO18: day cam/vang; 5V: day do; GND: day nau/den.
#include <WiFi.h>
#include <WebServer.h>
#include <ESP32Servo.h>

const char* WIFI_SSID = "TEN_WIFI_CUA_BAN";
const char* WIFI_PASS = "MAT_KHAU_WIFI";
const int SERVO_PIN = 18;
const int SERVO_CLOSED = 0;
const int SERVO_OPEN = 90;
const uint32_t OPEN_MS = 3000;

Servo servo;
WebServer server(80);
bool isOpen = false;
uint32_t closeAt = 0;

void handleOpen() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  if (server.method() != HTTP_POST) {
    server.send(405, "application/json", "{\"ok\":false,\"error\":\"POST required\"}");
    return;
  }
  servo.write(SERVO_OPEN);
  isOpen = true;
  closeAt = millis() + OPEN_MS;
  server.send(200, "application/json", "{\"ok\":true,\"message\":\"servo opened\"}");
  Serial.println("OPEN request -> servo 90 deg for 3 seconds");
}

void setup() {
  Serial.begin(115200);
  servo.setPeriodHertz(50);
  servo.attach(SERVO_PIN, 500, 2400);
  servo.write(SERVO_CLOSED);

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting to Wi-Fi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.println();
  Serial.print("ESP32 IP: http://");
  Serial.println(WiFi.localIP());

  // Allow the scanner web page on the laptop to POST to this ESP32.
  server.on("/open", HTTP_OPTIONS, []() {
    server.sendHeader("Access-Control-Allow-Origin", "*");
    server.sendHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    server.sendHeader("Access-Control-Allow-Headers", "Content-Type");
    server.send(204);
  });
  server.on("/open", HTTP_POST, handleOpen);
  server.onNotFound([]() {
    server.sendHeader("Access-Control-Allow-Origin", "*");
    server.send(404, "application/json", "{\"ok\":false}");
  });
  server.begin();
  Serial.println("Ready: POST /open opens servo for 3 seconds.");
}

void loop() {
  server.handleClient();
  if (isOpen && (int32_t)(millis() - closeAt) >= 0) {
    servo.write(SERVO_CLOSED);
    isOpen = false;
    Serial.println("Auto close -> servo 0 deg");
  }
}
