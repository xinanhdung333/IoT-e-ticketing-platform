
#include <SPI.h>
#include <Ethernet.h>

// ================= PIN =================
#define BUZZER_PIN 25

#define GM65_RX 16
#define GM65_TX 17

#define W5500_CS 5

// ================= LAN =================
byte mac[] = {
  0xDE, 0xAD, 0xBE, 0xEF, 0x50, 0x01
};

// Laptop Node gateway on the wired LAN.
IPAddress gatewayIp(192, 168, 1, 102);
const uint16_t GATEWAY_PORT = 2411;
const char* GATE_ID = "gate-1";
const char* GATE_KEY = "R9m4l6MddFDx5D_P";

// Fixed Gate 1 address on the same wired subnet as the laptop.
IPAddress gateIp(192, 168, 1, 157);
IPAddress gateDns(192, 168, 1, 1);
IPAddress gateRouter(192, 168, 1, 1);
IPAddress gateSubnet(255, 255, 255, 0);


// ================= SCANNER =================
String scanBuffer = "";

unsigned long lastScanByte = 0;

// Keep the timeout from the known-good scanner sketch.
const unsigned long SCAN_TIMEOUT = 50;

// ================= TICKET DATA =================
String lastReason = "";
bool gatewayOnline = false;
bool scanSessionActive = false;
unsigned long lastGatewayCheck = 0;

// ================= BUZZER =================
enum AlarmMode {
  ALARM_NONE,
  ALARM_VALID,
  ALARM_DUPLICATE
};

AlarmMode alarmMode = ALARM_NONE;

unsigned long alarmStart = 0;
unsigned long buzzerTimer = 0;

bool buzzerState = false;

// ================= BUZZER CONTROL =================

void startValidBeep() {
  alarmMode = ALARM_VALID;
  alarmStart = millis();

  buzzerState = true;
  digitalWrite(BUZZER_PIN, HIGH);
}

void startDuplicateAlarm() {
  alarmMode = ALARM_DUPLICATE;
  alarmStart = millis();
  buzzerTimer = millis();

  buzzerState = true;
  digitalWrite(BUZZER_PIN, HIGH);
}

void updateBuzzer() {

  unsigned long now = millis();

  // Vé mới: kêu một tiếng
  if (alarmMode == ALARM_VALID) {

    if (now - alarmStart >= 180) {
      digitalWrite(BUZZER_PIN, LOW);
      buzzerState = false;
      alarmMode = ALARM_NONE;
    }

  }

  // Vé trùng: cảnh báo liên tục theo nhịp
  else if (alarmMode == ALARM_DUPLICATE) {

    if (now - alarmStart >= 5000) {
      digitalWrite(BUZZER_PIN, LOW);
      buzzerState = false;
      alarmMode = ALARM_NONE;
      return;
    }

    if (now - buzzerTimer >= 200) {

      buzzerTimer = now;
      buzzerState = !buzzerState;

      digitalWrite(
        BUZZER_PIN,
        buzzerState ? HIGH : LOW
      );
    }
  }
}

// ================= SEND SCAN TO LAPTOP GATEWAY =================

String jsonEscape(String s);

String jsonStringField(const String &json, const char *field) {
  String marker = String("\"") + field + "\":\"";
  int start = json.indexOf(marker);
  if (start < 0) return "";
  start += marker.length();

  String value;
  bool escaped = false;
  for (int i = start; i < json.length(); i++) {
    char c = json[i];
    if (escaped) {
      if (c == 'n') value += '\n';
      else if (c == 'r') value += '\r';
      else if (c == 't') value += '\t';
      else value += c;
      escaped = false;
    } else if (c == '\\') {
      escaped = true;
    } else if (c == '"') {
      break;
    } else {
      value += c;
    }
  }
  return value;
}

bool checkGatewayHealth() {
  EthernetClient client;
  client.setTimeout(1500);
  if (!client.connect(gatewayIp, GATEWAY_PORT)) {
    scanSessionActive = false;
    return false;
  }
  client.print(String("GET /api/health?gate_id=") + GATE_ID + " HTTP/1.1\r\n");
  client.print(String("Host: ") + gatewayIp.toString() + ":" + GATEWAY_PORT + "\r\n");
  client.print(String("X-Gate-Key: ") + GATE_KEY + "\r\n");
  client.print("Connection: close\r\n\r\n");
  String statusLine = client.readStringUntil('\n');
  int httpStatus = statusLine.substring(9, 12).toInt();
  while (client.connected() || client.available()) {
    String header = client.readStringUntil('\n');
    if (header == "\r" || header.length() == 0) break;
  }
  String response;
  unsigned long lastByteAt = millis();
  while ((client.connected() || client.available()) && millis() - lastByteAt < 1500) {
    while (client.available()) {
      response += (char)client.read();
      lastByteAt = millis();
    }
    delay(1);
  }
  client.stop();
  scanSessionActive = httpStatus == 200 && response.indexOf("\"scan_active\":true") >= 0;
  return httpStatus == 200;
}

bool submitScan(String code) {
  EthernetClient client;
  client.setTimeout(2500);
  if (!client.connect(gatewayIp, GATEWAY_PORT)) {
    gatewayOnline = false;
    lastReason = "Cannot connect to laptop gateway";
    startDuplicateAlarm();
    return false;
  }

  String body = String("{\"gate_id\":\"") + GATE_ID + "\",\"qr\":\"" + jsonEscape(code) + "\"}";
  client.print("POST /api/scan HTTP/1.1\r\n");
  client.print(String("Host: ") + gatewayIp.toString() + ":" + GATEWAY_PORT + "\r\n");
  client.print("Content-Type: application/json\r\n");
  client.print(String("X-Gate-Key: ") + GATE_KEY + "\r\n");
  client.print("Connection: close\r\n");
  client.print(String("Content-Length: ") + body.length() + "\r\n\r\n");
  client.print(body);

  String statusLine = client.readStringUntil('\n');
  int httpStatus = statusLine.substring(9, 12).toInt();
  while (client.connected() || client.available()) {
    String header = client.readStringUntil('\n');
    if (header == "\r" || header.length() == 0) break;
  }

  String response;
  unsigned long lastByteAt = millis();
  while ((client.connected() || client.available()) && millis() - lastByteAt < 2500) {
    while (client.available()) {
      response += (char)client.read();
      lastByteAt = millis();
    }
    delay(1);
  }
  client.stop();

  Serial.println("====================");
  Serial.println("QR sent to laptop gateway");
  gatewayOnline = httpStatus > 0;

  // Node may send this JSON with HTTP chunk framing. Isolate the JSON object
  // before reading its decision fields; the first and last braces are stable.
  int jsonStart = response.indexOf('{');
  int jsonEnd = response.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd >= jsonStart) {
    response = response.substring(jsonStart, jsonEnd + 1);
  }

  // The current API returns valid:false with HTTP 401 for a bad gate key.
  // Treat that as an explicit rejection, not as an unreachable gateway.
  if (httpStatus <= 0 || response.indexOf("\"valid\":") < 0) {
    lastReason = String("Gateway HTTP ") + httpStatus;
    startDuplicateAlarm();
    return false;
  }

  bool valid = response.indexOf("\"valid\":true") >= 0;
  bool duplicate = response.indexOf("\"code\":\"already_used\"") >= 0;
  lastReason = jsonStringField(response, "message");
  if (lastReason.length() == 0) lastReason = jsonStringField(response, "code");

  if (valid) {
    lastReason = "accepted";
    Serial.println("[GATEWAY] Ticket accepted");
    startValidBeep();
    return true;
  }

  startDuplicateAlarm();
  return false;
}

void processScan(String code) {
  code.trim();
  if (code.length() == 0) return;
  if (!scanSessionActive) {
    Serial.println("[SCAN] Ignored: scan session is closed");
    return;
  }

  Serial.println("====================");
  Serial.println("QR received from GM65");
  if (!submitScan(code)) {
    Serial.printf("[GATEWAY] Rejected/offline: %s\n", lastReason.c_str());
  }
}
// ================= GM65 UART =================

void readGM65() {

  while (Serial2.available()) {

    char c = Serial2.read();

    lastScanByte = millis();

    if (c == '\n' || c == '\r') {

      if (scanBuffer.length() > 0) {

        processScan(scanBuffer);

        scanBuffer = "";
      }

    } else if (c >= 32 && c <= 126) {

      if (scanBuffer.length() < 512) {
        scanBuffer += c;
      }
    }
  }

  // Một số cấu hình scanner không gửi CR/LF
  if (scanBuffer.length() > 0 &&
      millis() - lastScanByte >= SCAN_TIMEOUT) {

    processScan(scanBuffer);

    scanBuffer = "";
  }
}

// ================= JSON =================

String jsonEscape(String s) {

  String result = "";

  for (int i = 0; i < s.length(); i++) {

    char c = s[i];

    if (c == '"' || c == '\\') {
      result += '\\';
      result += c;
    }
    else if (c >= 32) {
      result += c;
    }
  }

  return result;
}

// ================= SETUP =================

void setup() {

  Serial.begin(115200);

  // Buzzer
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  // GM65
  Serial2.begin(
    9600,
    SERIAL_8N1,
    GM65_RX,
    GM65_TX
  );

  // W5500
  SPI.begin(18, 19, 23, 5);

  Ethernet.init(W5500_CS);

  Serial.println();
  Serial.println("ESP32 QR TICKET GATE");

  Ethernet.begin(mac, gateIp, gateDns, gateRouter, gateSubnet);

  delay(1000);

  if (Ethernet.hardwareStatus() ==
      EthernetNoHardware) {

    Serial.println("ERROR: W5500 NOT FOUND!");

    while (true) {
      delay(1000);
    }
  }

  if (Ethernet.linkStatus() ==
      LinkOFF) {

    Serial.println("ERROR: LAN DISCONNECTED!");
  }

  Serial.println("========================");
  Serial.println("W5500 READY");
  Serial.print("ESP32 IP: ");
  Serial.println(Ethernet.localIP());

  Serial.println("GM65 UART READY");
  Serial.println("Ticket dashboard: use the laptop Node gateway on port 2411");
  Serial.println("========================");
}

// ================= LOOP =================

void loop() {

  Ethernet.maintain();

  readGM65();

  updateBuzzer();

  const unsigned long gatewayPollInterval = gatewayOnline ? 1000 : 5000;
  if (lastGatewayCheck == 0 || millis() - lastGatewayCheck >= gatewayPollInterval) {
    lastGatewayCheck = millis();
    bool online = checkGatewayHealth();
    if (online != gatewayOnline) {
      gatewayOnline = online;
      Serial.println(gatewayOnline ? "[GATEWAY] Online" : "[GATEWAY] Offline");
    }
  }

}
