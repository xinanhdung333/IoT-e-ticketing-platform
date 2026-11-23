# SmartQR ESP32 gate

The sketch supports the existing LAN gateway mode and direct online API mode.

## Arduino dependencies

- ESP32 Arduino core
- U8g2
- ArduinoJson 7
- ESP32Servo
- rweather/arduinolibs Crypto (`Ed25519.h`)

Select an ESP32 board with at least 4 MB flash. Set Wi-Fi credentials, `GATE_ID`, `API_URL`, and a one-use `PAIRING_CODE` near the top of `esp32-gate.ino`. The gate ID must match the ID used when generating the pairing code in the show dashboard. Upload once while the pairing code is valid; the device stores its Ed25519 keys, token, nonce, and monotonic request counter in ESP32 NVS. Clear the `smartqr-gate` NVS namespace to pair the unit again.

For local development, `API_URL` may point to the LAN API over HTTP. For a public deployment, use HTTPS and configure the ESP32 HTTP client with the API's trusted CA certificate before connecting it to the internet.

The device sends every online verify and heartbeat request with an Ed25519 signature over method, path, counter, nonce, and SHA-256 body hash. Heartbeats extend the nonce validity window; the counter is persisted before each request so a power loss cannot reuse a signed counter.
