__define("app/proteus-sim", function (module, exports, require) {
"use client";
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProteusSim = ProteusSim;
const react_1 = require("react");
const link_1 = __importDefault(require("next/link"));
const html5_qrcode_1 = require("html5-qrcode");
const lucide_react_1 = require("lucide-react");
const gate_firmware_1 = require("../lib/gate-firmware");
const lan_gateway_1 = require("../lib/lan-gateway");
const GATES = ["gate-1", "gate-2", "gate-3"];
const CFG_STORAGE = "smartqr_sim_firmware_cfg_v1";
const HW_OFF = { r: false, g: false, b: false, buzzer: false, servo: 0, uart: false, i2c: false };
class Stopped extends Error {
}
function fmtTime(ms) {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}
function dhcpIp(gatewayUrl, gateId) {
    // The phone hands out an address in the laptop's subnet; keep it stable per gate.
    const host = (() => { try {
        return new URL(gatewayUrl).hostname;
    }
    catch {
        return "";
    } })();
    const parts = host.split(".");
    const prefix = parts.length === 4 && parts.every(p => /^\d+$/.test(p)) && host !== "127.0.0.1" ? parts.slice(0, 3).join(".") : "192.168.43";
    const n = [...gateId].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
    return `${prefix}.${100 + (n % 120)}`;
}
function ProteusSim() {
    const [cfg, setCfg] = (0, react_1.useState)({ ssid: "SmartQR-Hotspot", pass: "matkhauhotspot", gatewayUrl: "http://localhost:8080", gateId: "gate-1", gateKey: "" });
    const [adminKey, setAdminKey] = (0, react_1.useState)("");
    const [flash, setFlash] = (0, react_1.useState)("empty");
    const [flashPct, setFlashPct] = (0, react_1.useState)(0);
    const [flashed, setFlashed] = (0, react_1.useState)(null);
    const [running, setRunning] = (0, react_1.useState)(false);
    const [paused, setPaused] = (0, react_1.useState)(false);
    const [simMs, setSimMs] = (0, react_1.useState)(0);
    const [hotspot, setHotspot] = (0, react_1.useState)(true);
    const [sound, setSound] = (0, react_1.useState)(true);
    const [hw, setHw] = (0, react_1.useState)(HW_OFF);
    const [oled, setOled] = (0, react_1.useState)(null);
    const [header, setHeader] = (0, react_1.useState)({ online: false, count: 0 });
    const [wifi, setWifi] = (0, react_1.useState)({ state: "off", ip: "" });
    const [serial, setSerial] = (0, react_1.useState)([]);
    const [messages, setMessages] = (0, react_1.useState)([]);
    const [qr, setQr] = (0, react_1.useState)("");
    const [tab, setTab] = (0, react_1.useState)("config");
    const [note, setNote] = (0, react_1.useState)("");
    const [link, setLink] = (0, react_1.useState)({ apiUrl: "http://localhost:4000", serverGateId: "", token: "" });
    const [linkMsg, setLinkMsg] = (0, react_1.useState)(null);
    const [linking, setLinking] = (0, react_1.useState)(false);
    const [gwShow, setGwShow] = (0, react_1.useState)(null);
    const runToken = (0, react_1.useRef)(0);
    const pausedRef = (0, react_1.useRef)(false);
    const hotspotRef = (0, react_1.useRef)(true);
    const busyRef = (0, react_1.useRef)(false);
    const gatewayUpRef = (0, react_1.useRef)(false);
    const countRef = (0, react_1.useRef)(0);
    const flashedRef = (0, react_1.useRef)(null);
    const simMsRef = (0, react_1.useRef)(0);
    const audioRef = (0, react_1.useRef)(null);
    const soundRef = (0, react_1.useRef)(true);
    const serialEnd = (0, react_1.useRef)(null);
    const wifiOn = (0, react_1.useRef)(false);
    const uartQueue = (0, react_1.useRef)([]);
    (0, react_1.useEffect)(() => { pausedRef.current = paused; }, [paused]);
    (0, react_1.useEffect)(() => { hotspotRef.current = hotspot; }, [hotspot]);
    (0, react_1.useEffect)(() => { soundRef.current = sound; }, [sound]);
    (0, react_1.useEffect)(() => { serialEnd.current?.scrollIntoView({ block: "nearest" }); }, [serial]);
    (0, react_1.useEffect)(() => {
        const lan = (0, lan_gateway_1.loadLanConfig)();
        setAdminKey(lan.adminKey);
        try {
            const saved = JSON.parse(window.localStorage.getItem(CFG_STORAGE) ?? "null");
            setCfg(saved ?? { ssid: "SmartQR-Hotspot", pass: "matkhauhotspot", gatewayUrl: lan.url, gateId: lan.gateId, gateKey: lan.gateKey });
        }
        catch { /* keep defaults */ }
    }, []);
    function updateCfg(patch) {
        setCfg(current => {
            const next = { ...current, ...patch };
            try {
                window.localStorage.setItem(CFG_STORAGE, JSON.stringify(next));
            }
            catch { /* storage blocked */ }
            return next;
        });
    }
    // simulation clock, Proteus-style
    (0, react_1.useEffect)(() => {
        if (!running || paused)
            return;
        const timer = window.setInterval(() => { simMsRef.current += 50; setSimMs(simMsRef.current); }, 50);
        return () => window.clearInterval(timer);
    }, [running, paused]);
    const println = (0, react_1.useCallback)((text, kind) => setSerial(lines => [...lines.slice(-300), { t: fmtTime(simMsRef.current), text, kind }]), []);
    const msg = (text, kind) => setMessages(lines => [...lines.slice(-200), { t: new Date().toLocaleTimeString("vi-VN", { hour12: false }), text, kind }]);
    // ---------- build & upload ----------
    async function buildAndFlash() {
        if (running)
            stop();
        if (!cfg.gateKey.trim()) {
            setNote("Nhập X-Gate-Key của cổng trước khi nạp (lấy trong gateway-config.json).");
            return;
        }
        setNote("");
        setFlash("building");
        setFlashPct(0);
        setMessages([]);
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        msg("Compiling sketch esp32-gate.ino for board ESP32 Dev Module...");
        await wait(350);
        msg("Using library WiFi, HTTPClient, ArduinoJson 7.2.1, U8g2 2.35.30, ESP32Servo 3.0.6", "dim");
        await wait(450);
        msg("Sketch uses 1,018,214 bytes (77%) of program storage space. Maximum is 1,310,720 bytes.");
        msg("Global variables use 48,320 bytes (14%) of dynamic memory.", "dim");
        setFlash("uploading");
        await wait(300);
        msg("esptool.py v4.8.1 - Serial port COM3 (USB-SERIAL CH340)");
        msg("Connecting....");
        await wait(400);
        msg("Chip is ESP32-D0WD-V3 (revision v3.1), MAC: 24:6f:28:a1:3c:5e", "dim");
        msg("Uploading stub... Changing baud rate to 921600");
        for (let pct = 0; pct <= 100; pct += 10) {
            setFlashPct(pct);
            msg(`Writing at 0x${(0x10000 + pct * 0x2700).toString(16).padStart(8, "0")}... (${pct} %)`, "dim");
            await wait(110);
        }
        msg("Hash of data verified. Hard resetting via RTS pin...", "ok");
        const snapshot = { ...cfg };
        flashedRef.current = snapshot;
        setFlashed(snapshot);
        setFlash("flashed");
        msg(`Đã nạp firmware cho ${snapshot.gateId}. Bấm ▶ để chạy mô phỏng.`, "ok");
    }
    const dirty = flashed && JSON.stringify(flashed) !== JSON.stringify(cfg);
    // ---------- firmware runtime (mirrors esp32-gate.ino) ----------
    async function delay(ms, token) {
        let left = ms;
        while (left > 0) {
            if (runToken.current !== token)
                throw new Stopped();
            await new Promise(resolve => setTimeout(resolve, 25));
            if (!pausedRef.current)
                left -= 25;
        }
    }
    function beepTone(ms) {
        if (!soundRef.current)
            return;
        try {
            audioRef.current ?? (audioRef.current = new AudioContext());
            const ctx = audioRef.current;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "square";
            osc.frequency.value = 2700;
            gain.gain.value = 0.04;
            osc.connect(gain).connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + ms / 1000);
        }
        catch { /* audio unavailable */ }
    }
    const show = (l1, l2 = "", l3 = "") => {
        setHw(h => ({ ...h, i2c: true }));
        setOled({ l1, l2, l3 });
        setHeader({ online: gatewayUpRef.current, count: countRef.current });
        window.setTimeout(() => setHw(h => ({ ...h, i2c: false })), 120);
    };
    const led = (r, g, b) => setHw(h => ({ ...h, r, g, b }));
    async function beep(ms, token) {
        setHw(h => ({ ...h, buzzer: true }));
        beepTone(ms);
        await delay(ms, token);
        setHw(h => ({ ...h, buzzer: false }));
    }
    const idle = () => { led(false, false, !gatewayUpRef.current); show(gatewayUpRef.current ? "MOI QUET VE" : "MAT KET NOI", gatewayUpRef.current ? "" : "GATEWAY"); };
    async function connectWifi(token, fw) {
        if (wifiOn.current)
            return;
        gatewayUpRef.current = false;
        println(`[WIFI] Ket noi ${fw.ssid} ...`);
        setWifi({ state: "connecting", ip: "" });
        show("DANG KET NOI", fw.ssid);
        await delay(hotspotRef.current ? 900 : 10000, token);
        if (hotspotRef.current) {
            const ip = dhcpIp(fw.gatewayUrl, fw.gateId);
            wifiOn.current = true;
            setWifi({ state: "on", ip });
            println(`[WIFI] OK IP=${ip} RSSI=-${48 + Math.floor(Math.random() * 12)}`, "ok");
        }
        else {
            setWifi({ state: "off", ip: "" });
            println("[WIFI] That bai - thu lai sau 5s", "err");
        }
    }
    async function checkHealth(fw) {
        if (!wifiOn.current) {
            gatewayUpRef.current = false;
            return;
        }
        try {
            const response = await fetch(`${fw.gatewayUrl.replace(/\/$/, "")}/api/health?gate_id=${encodeURIComponent(fw.gateId)}`, { headers: { "X-Gate-Key": fw.gateKey }, signal: AbortSignal.timeout(1500) });
            gatewayUpRef.current = response.status === 200;
            const health = await response.json().catch(() => null);
            if (health?.show_name || health?.show_id)
                setGwShow(current => ({ name: health.show_name ?? health.show_id ?? "", gate: current?.gate ?? "" }));
        }
        catch {
            gatewayUpRef.current = false;
        }
    }
    async function handleTicket(raw, token, fw) {
        const code = raw.trim();
        if (code.length < 10)
            return;
        println(`[QR] Doc duoc ${code.length} ky tu`);
        led(true, true, false);
        show("DANG KIEM TRA...");
        await connectWifi(token, fw);
        const t0 = performance.now();
        let response = null;
        if (wifiOn.current) {
            try {
                response = await fetch(`${fw.gatewayUrl.replace(/\/$/, "")}/api/scan`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-Gate-Key": fw.gateKey },
                    body: JSON.stringify({ gate_id: fw.gateId, qr: code }),
                    signal: AbortSignal.timeout(2000)
                });
            }
            catch {
                response = null;
            }
        }
        else {
            await delay(2000, token); // HTTP timeout when there is no network
        }
        if (runToken.current !== token)
            throw new Stopped();
        if (!response) {
            gatewayUpRef.current = false;
            println("[HTTP] Khong goi duoc gateway", "err");
            show("MAT KET NOI", "GATEWAY", "Bao nhan vien");
            await beep(150, token);
            await delay(80, token);
            await beep(150, token);
            await delay(1500, token);
            return;
        }
        const res = await response.json().catch(() => null);
        gatewayUpRef.current = true;
        println(`[HTTP] POST /api/scan -> ${response.status} (${Math.round(performance.now() - t0)} ms)`);
        if (!res) {
            show("LOI DU LIEU");
            await beep(600, token);
            await delay(1200, token);
            return;
        }
        const valid = Boolean(res.valid);
        const l1 = res.oled?.[0] ?? (valid ? "MOI VAO" : "TU CHOI");
        const l2 = res.oled?.[1] ?? "";
        println(`[VE] ${valid ? "HOP LE" : "TU CHOI"} - ${res.code ?? ""}`, valid ? "ok" : "err");
        if (valid) {
            countRef.current += 1;
            led(false, true, false);
            show(l1, l2, `Ve: ${res.tier ?? "general"}`);
            await beep(120, token);
            println("[GATE] Mo barrier 3s");
            setHw(h => ({ ...h, servo: 90 }));
            await delay(3000, token);
            setHw(h => ({ ...h, servo: 0 }));
            println("[GATE] Dong barrier");
        }
        else {
            led(true, false, false);
            show(l1, l2);
            await beep(700, token);
            await delay(1500, token);
        }
    }
    async function firmwareMain(token, fw) {
        try {
            println(`[BOOT] SmartQR Gate ${fw.gateId}`);
            await delay(300, token);
            await connectWifi(token, fw);
            await checkHealth(fw);
            println(`[HEALTH] Gateway ${gatewayUpRef.current ? "OK" : "KHONG THAY"}`, gatewayUpRef.current ? "ok" : "err");
            idle();
            let lastHealth = simMsRef.current;
            for (;;) {
                await delay(50, token);
                if (!hotspotRef.current && wifiOn.current) {
                    wifiOn.current = false;
                    gatewayUpRef.current = false;
                    setWifi({ state: "off", ip: "" });
                    println("[WIFI] Mat ket noi hotspot", "err");
                    idle();
                }
                const next = uartQueue.current.shift();
                if (next) {
                    busyRef.current = true;
                    await handleTicket(next, token, fw);
                    busyRef.current = false;
                    uartQueue.current = [];
                    idle();
                }
                if (simMsRef.current - lastHealth > 5000) {
                    lastHealth = simMsRef.current;
                    await connectWifi(token, fw);
                    const before = gatewayUpRef.current;
                    await checkHealth(fw);
                    if (before !== gatewayUpRef.current) {
                        println(`[HEALTH] Gateway ${gatewayUpRef.current ? "OK" : "MAT KET NOI"}`, gatewayUpRef.current ? "ok" : "err");
                        idle();
                    }
                }
            }
        }
        catch (error) {
            if (!(error instanceof Stopped))
                println(`[CRASH] ${error instanceof Error ? error.message : "loi"}`, "err");
        }
    }
    function run() {
        if (!flashedRef.current) {
            setNote("Chưa nạp code: bấm “Biên dịch & Nạp” trước, giống Proteus phải chọn file firmware cho chip.");
            return;
        }
        if (running) {
            setPaused(false);
            return;
        }
        const token = runToken.current + 1;
        runToken.current = token;
        simMsRef.current = 0;
        setSimMs(0);
        setSerial([]);
        countRef.current = 0;
        gatewayUpRef.current = false;
        wifiOn.current = false;
        busyRef.current = false;
        uartQueue.current = [];
        setHw(HW_OFF);
        setRunning(true);
        setPaused(false);
        void firmwareMain(token, flashedRef.current);
    }
    function stop() {
        runToken.current += 1;
        setRunning(false);
        setPaused(false);
        setHw(HW_OFF);
        setOled(null);
        setWifi({ state: "off", ip: "" });
        wifiOn.current = false;
    }
    function sendToUart(value) {
        if (!running) {
            setNote("Mạch chưa chạy: bấm ▶ rồi quét.");
            return;
        }
        if (!value.trim())
            return;
        if (busyRef.current) {
            println("[QR] Bo qua - dang xu ly ve truoc", "dim");
            return;
        }
        setNote("");
        setHw(h => ({ ...h, uart: true }));
        window.setTimeout(() => setHw(h => ({ ...h, uart: false })), 300);
        uartQueue.current.push(value);
    }
    // Hand the device token from the Admin page to the laptop gateway (it saves it and syncs real tickets).
    async function linkServer() {
        setLinking(true);
        setLinkMsg(null);
        try {
            const response = await fetch(`${cfg.gatewayUrl.replace(/\/$/, "")}/api/server-link`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Admin-Key": adminKey },
                body: JSON.stringify({ api_url: link.apiUrl.trim(), server_gate_id: link.serverGateId.trim(), device_token: link.token.trim() }),
                signal: AbortSignal.timeout(20000)
            });
            const body = await response.json().catch(() => ({}));
            if (response.status === 401)
                throw new Error("Sai admin key của gateway (xem gateway-config.json).");
            setLinkMsg({ ok: Boolean(body.ok), text: body.message ?? `Gateway trả lỗi ${response.status}` });
            if (body.ok) {
                setLink(current => ({ ...current, token: "" }));
                setGwShow({ name: body.show_name ?? body.show_id ?? "", gate: body.server_gate_id ?? link.serverGateId });
            }
        }
        catch (error) {
            setLinkMsg({ ok: false, text: error instanceof Error && error.name !== "TimeoutError" ? error.message : `Không gọi được gateway tại ${cfg.gatewayUrl}` });
        }
        finally {
            setLinking(false);
        }
    }
    async function pickDemo() {
        try {
            const tickets = await (0, lan_gateway_1.demoTickets)({ enabled: true, url: cfg.gatewayUrl, gateId: cfg.gateId, gateKey: cfg.gateKey, adminKey });
            const unused = tickets.filter(t => !t.used && t.tid !== "ghost-ticket");
            const pick = unused[Math.floor(Math.random() * unused.length)] ?? tickets[0];
            if (!pick)
                throw new Error("Gateway chưa có vé demo (npm run gateway:demo).");
            setQr(pick.qr);
            setNote(`Vé của ${pick.buyer_name} (${pick.tier}).`);
        }
        catch (error) {
            setNote(error instanceof Error ? error.message : "Không lấy được vé demo");
        }
    }
    async function scanImage(file) {
        if (!file)
            return;
        try {
            const reader = new html5_qrcode_1.Html5Qrcode("sim-qr-reader");
            const text = await reader.scanFile(file, false);
            setQr(text);
            sendToUart(text);
        }
        catch {
            setNote("Không đọc được QR trong ảnh (dùng PNG/JPG).");
        }
    }
    const firmwareText = (0, react_1.useMemo)(() => (0, gate_firmware_1.renderFirmware)(cfg), [cfg]);
    const live = running && !paused;
    const pin = (high) => (!running ? "#94a3b8" : high ? "#dc2626" : "#2563eb");
    return (React.createElement("main", { className: "min-h-screen bg-[#e9ecef] text-zinc-900" },
        React.createElement("div", { className: "border-b border-zinc-400 bg-gradient-to-b from-zinc-100 to-zinc-200" },
            React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs text-zinc-600" },
                React.createElement("span", { className: "flex items-center gap-2" },
                    React.createElement(lucide_react_1.Cpu, { size: 14 }),
                    " ",
                    React.createElement("b", { className: "text-zinc-800" }, "SmartQR_Gate.pdsprj"),
                    " \u2014 M\u00F4 ph\u1ECFng m\u1EA1ch c\u1ED5ng so\u00E1t v\u00E9 (ki\u1EC3u Proteus ISIS)"),
                React.createElement(link_1.default, { href: "/", className: "flex items-center gap-1 hover:text-zinc-900" },
                    React.createElement(lucide_react_1.ArrowLeft, { size: 13 }),
                    "V\u1EC1 trang scanner")),
            React.createElement("div", { className: "flex flex-wrap items-center gap-2 border-t border-zinc-300 px-3 py-2" },
                React.createElement("button", { className: "flex items-center gap-1.5 rounded border border-zinc-400 bg-white px-3 py-1.5 text-sm font-semibold shadow-sm hover:bg-zinc-50 disabled:opacity-60", onClick: buildAndFlash, disabled: flash === "building" || flash === "uploading" },
                    React.createElement(lucide_react_1.Hammer, { size: 15 }),
                    flash === "building" ? "Đang biên dịch..." : flash === "uploading" ? `Đang nạp ${flashPct}%` : "Biên dịch & Nạp"),
                React.createElement("span", { className: `rounded px-2 py-1 text-xs font-medium ${flash === "flashed" && !dirty ? "bg-emerald-100 text-emerald-800" : dirty ? "bg-amber-100 text-amber-800" : "bg-zinc-300 text-zinc-700"}` }, flash === "flashed" ? (dirty ? "Cấu hình đã đổi - cần nạp lại" : `Chip U1: ${flashed?.gateId} firmware OK`) : "Chip U1: chưa có firmware"),
                React.createElement("span", { className: "mx-1 h-6 w-px bg-zinc-300" }),
                React.createElement("label", { className: "flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 bg-white px-2 py-1 text-xs" },
                    React.createElement(lucide_react_1.Smartphone, { size: 14, className: hotspot ? "text-emerald-600" : "text-zinc-400" }),
                    React.createElement("input", { type: "checkbox", checked: hotspot, onChange: event => setHotspot(event.target.checked) }),
                    "\u0110i\u1EC7n tho\u1EA1i ph\u00E1t Wi-Fi"),
                React.createElement("button", { className: "flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs", onClick: () => setSound(s => !s) },
                    sound ? React.createElement(lucide_react_1.Volume2, { size: 14 }) : React.createElement(lucide_react_1.VolumeX, { size: 14 }),
                    "C\u00F2i"),
                note && React.createElement("span", { className: "text-xs text-red-700" }, note))),
        React.createElement("div", { className: "grid gap-3 p-3 xl:grid-cols-[330px_minmax(0,1fr)_320px]" },
            React.createElement("section", { className: "min-w-0 rounded border border-zinc-400 bg-white shadow-sm" },
                React.createElement("div", { className: "flex border-b border-zinc-300 text-xs font-semibold" },
                    React.createElement("button", { className: `px-3 py-2 ${tab === "config" ? "bg-white text-zinc-900" : "bg-zinc-100 text-zinc-500"}`, onClick: () => setTab("config") }, "C\u1EA5u h\u00ECnh n\u1EA1p"),
                    React.createElement("button", { className: `px-3 py-2 ${tab === "code" ? "bg-white text-zinc-900" : "bg-zinc-100 text-zinc-500"}`, onClick: () => setTab("code") }, "esp32-gate.ino")),
                tab === "config" ? (React.createElement("div", { className: "grid gap-2.5 p-3 text-xs" },
                    React.createElement("p", { className: "text-zinc-500" }, "Gi\u1ED1ng h\u1EB1ng s\u1ED1 \u0111\u1EA7u file .ino. \u0110\u1ED5i xong ph\u1EA3i n\u1EA1p l\u1EA1i, y nh\u01B0 chip th\u1EADt."),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "WIFI_SSID (hotspot \u0111i\u1EC7n tho\u1EA1i)",
                        React.createElement("input", { className: "rounded border border-zinc-300 px-2 py-1.5", value: cfg.ssid, onChange: e => updateCfg({ ssid: e.target.value }) })),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "WIFI_PASS",
                        React.createElement("input", { className: "rounded border border-zinc-300 px-2 py-1.5", type: "password", value: cfg.pass, onChange: e => updateCfg({ pass: e.target.value }) })),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "GATEWAY_URL (laptop)",
                        React.createElement("input", { className: "rounded border border-zinc-300 px-2 py-1.5 font-mono", value: cfg.gatewayUrl, onChange: e => updateCfg({ gatewayUrl: e.target.value }) })),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "GATE_ID",
                        React.createElement("select", { className: "rounded border border-zinc-300 px-2 py-1.5", value: cfg.gateId, onChange: e => updateCfg({ gateId: e.target.value }) }, GATES.map(g => React.createElement("option", { key: g }, g)))),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "GATE_KEY (X-Gate-Key)",
                        React.createElement("input", { className: "rounded border border-zinc-300 px-2 py-1.5 font-mono", type: "password", value: cfg.gateKey, onChange: e => updateCfg({ gateKey: e.target.value }) })),
                    cfg.gateKey.trim().length > 24 && React.createElement("p", { className: "rounded bg-amber-50 px-2 py-1.5 text-amber-800" },
                        "Chu\u1ED7i n\u00E0y d\u00E0i nh\u01B0 ",
                        React.createElement("b", null, "device token"),
                        " c\u1EE7a trang Admin. GATE_KEY l\u00E0 kh\u00F3a ng\u1EAFn c\u1EE7a c\u1ED5ng (in ra khi ch\u1EA1y gateway, v\u00ED d\u1EE5 ",
                        React.createElement("code", null, "5A7-L_lR5tEgRYpj"),
                        "). Device token h\u00E3y d\u00E1n v\u00E0o khung \u201CLi\u00EAn k\u1EBFt server online\u201D b\u00EAn d\u01B0\u1EDBi."),
                    React.createElement("label", { className: "grid gap-1 font-medium" },
                        "Admin key c\u1EE7a gateway",
                        React.createElement("input", { className: "rounded border border-zinc-300 px-2 py-1.5 font-mono", type: "password", value: adminKey, onChange: e => setAdminKey(e.target.value) })),
                    React.createElement("div", { className: "mt-1 grid gap-2 rounded border border-sky-200 bg-sky-50 p-2.5" },
                        React.createElement("b", { className: "text-sky-900" }, "Li\u00EAn k\u1EBFt server online (v\u00E9 th\u1EADt)"),
                        React.createElement("p", { className: "text-sky-800" }, "Trang Admin \u2192 Show \u2192 G\u00E1n c\u1ED5ng & c\u1EA5p token, r\u1ED3i d\u00E1n token v\u00E0o \u0111\u00E2y. Gateway t\u1EF1 l\u01B0u, b\u1ECF ch\u1EBF \u0111\u1ED9 demo v\u00E0 t\u1EA3i danh s\u00E1ch v\u00E9."),
                        React.createElement("label", { className: "grid gap-1 font-medium" },
                            "Gate ID \u0111\u00E3 g\u00E1n tr\u00EAn Admin",
                            React.createElement("input", { className: "rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono", placeholder: "vd: gate-3", value: link.serverGateId, onChange: e => setLink({ ...link, serverGateId: e.target.value }) })),
                        React.createElement("label", { className: "grid gap-1 font-medium" },
                            "Device token",
                            React.createElement("input", { className: "rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono", type: "password", placeholder: "d\u00E1n token v\u1EEBa copy", value: link.token, onChange: e => setLink({ ...link, token: e.target.value }) })),
                        React.createElement("label", { className: "grid gap-1 font-medium" },
                            "\u0110\u1ECBa ch\u1EC9 server API",
                            React.createElement("input", { className: "rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono", value: link.apiUrl, onChange: e => setLink({ ...link, apiUrl: e.target.value }) })),
                        React.createElement("button", { className: "rounded bg-sky-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50", onClick: linkServer, disabled: linking || !adminKey || !link.token.trim() || !link.serverGateId.trim() }, linking ? "Đang đồng bộ..." : "Gửi cho gateway & đồng bộ vé"),
                        !adminKey && React.createElement("span", { className: "text-sky-800" }, "C\u1EA7n nh\u1EADp Admin key c\u1EE7a gateway \u1EDF tr\u00EAn."),
                        linkMsg && React.createElement("span", { className: linkMsg.ok ? "font-medium text-emerald-700" : "font-medium text-red-700" }, linkMsg.text),
                        gwShow?.name && React.createElement("div", { className: "rounded border border-emerald-200 bg-white px-2 py-1.5 text-emerald-800" },
                            "Gateway \u0111ang ph\u1EE5c v\u1EE5 show: ",
                            React.createElement("b", null, gwShow.name),
                            gwShow.gate && React.createElement(React.Fragment, null,
                                " \u00B7 c\u1ED5ng server ",
                                React.createElement("code", null, gwShow.gate)))))) : (React.createElement("pre", { className: "max-h-[560px] overflow-auto bg-[#fbfbf6] p-3 font-mono text-[10.5px] leading-[1.45] text-zinc-800" }, firmwareText))),
            React.createElement("section", { className: "min-w-0 rounded border border-zinc-400 bg-white shadow-sm" },
                React.createElement("div", { className: "overflow-x-auto" },
                    React.createElement(Schematic, { showName: gwShow?.name ?? "", hw: hw, oled: oled, header: header, gateId: flashed?.gateId ?? cfg.gateId, running: running, wifi: wifi, hotspot: hotspot, pin: pin, onScan: () => sendToUart(qr) })),
                React.createElement("div", { className: "flex flex-wrap items-center gap-3 border-t border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs" },
                    React.createElement("div", { className: "flex overflow-hidden rounded border border-zinc-400 bg-white" },
                        React.createElement("button", { title: "Run", className: `grid h-7 w-8 place-items-center border-r border-zinc-300 ${live ? "bg-emerald-100" : ""}`, onClick: run },
                            React.createElement(lucide_react_1.Play, { size: 14, className: "text-emerald-700" })),
                        React.createElement("button", { title: "Pause", className: `grid h-7 w-8 place-items-center border-r border-zinc-300 ${paused ? "bg-amber-100" : ""}`, onClick: () => running && setPaused(p => !p) },
                            React.createElement(lucide_react_1.Pause, { size: 14, className: "text-amber-700" })),
                        React.createElement("button", { title: "Stop", className: "grid h-7 w-8 place-items-center", onClick: stop },
                            React.createElement(lucide_react_1.Square, { size: 13, className: "text-red-700" }))),
                    React.createElement("span", { className: "font-mono text-zinc-700" },
                        running ? (paused ? "PAUSED" : "ANIMATING") : "STOPPED",
                        ": ",
                        fmtTime(simMs)),
                    React.createElement("span", { className: "text-zinc-500" },
                        "Wi-Fi: ",
                        wifi.state === "on" ? `${wifi.ip} (DHCP)` : wifi.state === "connecting" ? "đang kết nối" : "mất kết nối"),
                    React.createElement("span", { className: "ml-auto flex items-center gap-3 text-zinc-500" },
                        React.createElement(Legend, { color: "#dc2626", text: "HIGH" }),
                        React.createElement(Legend, { color: "#2563eb", text: "LOW" }),
                        React.createElement(Legend, { color: "#94a3b8", text: "d\u1EEBng" })))),
            React.createElement("section", { className: "grid min-w-0 content-start gap-3" },
                React.createElement("div", { className: "rounded border border-zinc-400 bg-white p-3 shadow-sm" },
                    React.createElement("h2", { className: "mb-2 text-sm font-semibold" }, "U2 \u00B7 \u0110\u1EA7u qu\u00E9t GM65 (UART2)"),
                    React.createElement("div", { id: "sim-qr-reader", className: "hidden", "aria-hidden": "true" }),
                    React.createElement("textarea", { className: "h-20 w-full resize-none rounded border border-zinc-300 p-2 font-mono text-[11px]", placeholder: "N\u1ED9i dung QR \u0111\u01B0a v\u00E0o \u0111\u1EA7u qu\u00E9t", value: qr, onChange: e => setQr(e.target.value) }),
                    React.createElement("div", { className: "mt-2 flex flex-wrap gap-2" },
                        React.createElement("button", { className: "flex items-center gap-1.5 rounded bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50", onClick: () => sendToUart(qr), disabled: !running || !qr.trim() }, "Qu\u00E9t (g\u1EEDi UART)"),
                        React.createElement("button", { className: "flex items-center gap-1.5 rounded border border-zinc-300 px-3 py-1.5 text-xs", onClick: pickDemo, disabled: !adminKey },
                            React.createElement(lucide_react_1.Ticket, { size: 13 }),
                            "V\u00E9 demo"),
                        React.createElement("label", { className: "flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 px-3 py-1.5 text-xs" },
                            React.createElement(lucide_react_1.ImagePlus, { size: 13 }),
                            "\u1EA2nh QR",
                            React.createElement("input", { className: "sr-only", type: "file", accept: "image/png,image/jpeg,image/webp", onChange: e => { void scanImage(e.target.files?.[0]); e.currentTarget.value = ""; } }))),
                    React.createElement("p", { className: "mt-2 text-[11px] text-zinc-500" }, "M\u1EB9o: b\u1EA5m v\u00E0o \u0111\u1EA7u qu\u00E9t tr\u00EAn s\u01A1 \u0111\u1ED3 c\u0169ng l\u00E0 \u201Cqu\u00E9t\u201D. Th\u1EED t\u1EAFt \u201C\u0110i\u1EC7n tho\u1EA1i ph\u00E1t Wi-Fi\u201D \u0111\u1EC3 xem c\u1ED5ng b\u00E1o M\u1EA4T K\u1EBET N\u1ED0I.")),
                React.createElement("div", { className: "overflow-hidden rounded border border-zinc-500 bg-black shadow-sm" },
                    React.createElement("div", { className: "flex items-center justify-between bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300" },
                        React.createElement("span", { className: "flex items-center gap-1.5" },
                            React.createElement(lucide_react_1.Terminal, { size: 12 }),
                            "Virtual Terminal - UART0 115200"),
                        React.createElement("button", { onClick: () => setSerial([]), className: "text-zinc-400 hover:text-white" }, "X\u00F3a")),
                    React.createElement("div", { className: "h-64 overflow-auto p-2 font-mono text-[11px] leading-5" },
                        serial.map((line, i) => React.createElement("div", { key: i, className: line.kind === "ok" ? "text-emerald-400" : line.kind === "err" ? "text-red-400" : line.kind === "dim" ? "text-zinc-500" : "text-zinc-100" },
                            React.createElement("span", { className: "text-zinc-600" },
                                line.t,
                                " "),
                            line.text)),
                        !serial.length && React.createElement("div", { className: "text-zinc-600" }, "Ch\u01B0a ch\u1EA1y. N\u1EA1p code r\u1ED3i b\u1EA5m \u25B6."),
                        React.createElement("div", { ref: serialEnd }))))),
        React.createElement("section", { className: "mx-3 mb-3 overflow-hidden rounded border border-zinc-400 bg-white shadow-sm" },
            React.createElement("div", { className: "bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-zinc-600" }, "Messages - Build & Upload"),
            React.createElement("div", { className: "max-h-40 overflow-auto p-2 font-mono text-[11px] leading-5" },
                messages.map((line, i) => React.createElement("div", { key: i, className: line.kind === "ok" ? "text-emerald-700" : line.kind === "dim" ? "text-zinc-500" : "text-zinc-800" },
                    React.createElement("span", { className: "text-zinc-400" },
                        line.t,
                        " "),
                    line.text)),
                !messages.length && React.createElement("div", { className: "text-zinc-400" }, "B\u1EA5m \u201CBi\u00EAn d\u1ECBch & N\u1EA1p\u201D.")))));
}
function Legend({ color, text }) {
    return React.createElement("span", { className: "flex items-center gap-1" },
        React.createElement("i", { className: "inline-block size-2.5", style: { background: color } }),
        text);
}
// ---------- schematic ----------
function Schematic({ showName, hw, oled, header, gateId, running, wifi, hotspot, pin, onScan }) {
    const wire = "#0b5d36";
    const P = ({ x, y, high }) => React.createElement("rect", { x: x - 4, y: y - 4, width: 8, height: 8, fill: pin(high) });
    const ledColor = hw.r && hw.g ? "#facc15" : hw.r ? "#ef4444" : hw.g ? "#22c55e" : hw.b ? "#3b82f6" : "#e5e7eb";
    const ledOn = hw.r || hw.g || hw.b;
    const pinsLeft = [["VIN 5V", 210], ["GND", 240], ["GPIO16 RX2", 290], ["GPIO17 TX2", 320], ["GPIO19", 400]];
    const pinsRight = [["GPIO21 SDA", 220], ["GPIO22 SCL", 250], ["GPIO18 PWM", 300], ["GPIO25", 380], ["GPIO26", 410], ["GPIO27", 440]];
    return (React.createElement("svg", { viewBox: "0 0 980 560", className: "block w-full min-w-[760px]", style: { background: "#fbfbf3" }, fontFamily: "ui-monospace, Consolas, monospace" },
        React.createElement("defs", null,
            React.createElement("pattern", { id: "grid", width: "20", height: "20", patternUnits: "userSpaceOnUse" },
                React.createElement("circle", { cx: "1", cy: "1", r: "0.9", fill: "#d4d4c4" })),
            React.createElement("radialGradient", { id: "glow" },
                React.createElement("stop", { offset: "0%", stopColor: ledColor, stopOpacity: "0.9" }),
                React.createElement("stop", { offset: "100%", stopColor: ledColor, stopOpacity: "0" }))),
        React.createElement("rect", { width: "980", height: "560", fill: "url(#grid)" }),
        React.createElement("g", { fontSize: "11" },
            React.createElement("rect", { x: "20", y: "20", width: "150", height: "62", rx: "6", fill: "#fff", stroke: "#334155" }),
            React.createElement("text", { x: "32", y: "40", fontWeight: "700", fill: "#0f172a" }, "\uD83D\uDCF1 \u0110i\u1EC7n tho\u1EA1i"),
            React.createElement("text", { x: "32", y: "56", fill: hotspot ? "#047857" : "#b91c1c" }, hotspot ? "Hotspot: BẬT" : "Hotspot: TẮT"),
            React.createElement("text", { x: "32", y: "72", fill: "#64748b" }, "+ 4G cho laptop"),
            React.createElement("rect", { x: "200", y: "20", width: "230", height: "78", rx: "6", fill: "#fff", stroke: "#334155" }),
            React.createElement("text", { x: "212", y: "40", fontWeight: "700", fill: "#0f172a" }, "\uD83D\uDCBB Laptop Gateway"),
            React.createElement("text", { x: "212", y: "56", fill: "#475569" }, "SQLite + API :8080"),
            React.createElement("text", { x: "212", y: "72", fill: header.online && running ? "#047857" : "#b91c1c" }, running ? (header.online ? "ESP32 thấy gateway" : "chưa thấy gateway") : "—"),
            React.createElement("text", { x: "212", y: "89", fill: "#7c2d12", fontWeight: "700" }, showName ? `Show: ${showName.length > 26 ? showName.slice(0, 25) + "…" : showName}` : "Show: chưa đồng bộ"),
            React.createElement("path", { d: "M170 51 H200", stroke: hotspot ? "#0284c7" : "#cbd5e1", strokeWidth: "2", strokeDasharray: "4 4" }),
            React.createElement("path", { d: "M95 82 V120 H470 V150", fill: "none", stroke: wifi.state === "on" ? "#0284c7" : "#cbd5e1", strokeWidth: "2", strokeDasharray: "4 4" }, wifi.state === "on" && running && React.createElement("animate", { attributeName: "stroke-dashoffset", from: "16", to: "0", dur: "0.8s", repeatCount: "indefinite" })),
            React.createElement("text", { x: "300", y: "114", fill: "#0369a1" },
                "Wi-Fi ",
                wifi.state === "on" ? `· ESP32 ${wifi.ip}` : wifi.state === "connecting" ? "· đang kết nối" : "· ngắt")),
        React.createElement("g", null,
            React.createElement("rect", { x: "380", y: "150", width: "200", height: "320", fill: "#fffbea", stroke: "#7f1d1d", strokeWidth: "2" }),
            React.createElement("text", { x: "480", y: "172", textAnchor: "middle", fontSize: "13", fontWeight: "700", fill: "#7f1d1d" }, "U1"),
            React.createElement("text", { x: "480", y: "188", textAnchor: "middle", fontSize: "11", fill: "#7f1d1d" }, "ESP32-DEVKIT-V1"),
            React.createElement("rect", { x: "430", y: "390", width: "100", height: "56", fill: "#e2e8f0", stroke: "#64748b" }),
            React.createElement("text", { x: "480", y: "415", textAnchor: "middle", fontSize: "10", fill: "#334155" }, "ESP-WROOM-32"),
            React.createElement("text", { x: "480", y: "432", textAnchor: "middle", fontSize: "10", fill: running ? "#047857" : "#94a3b8" }, running ? `RUN ${gateId}` : "HALT"),
            pinsLeft.map(([label, y]) => React.createElement("g", { key: label },
                React.createElement("line", { x1: "360", y1: y, x2: "380", y2: y, stroke: "#7f1d1d" }),
                React.createElement("text", { x: "386", y: y + 4, fontSize: "10", fill: "#7f1d1d" }, label))),
            pinsRight.map(([label, y]) => React.createElement("g", { key: label },
                React.createElement("line", { x1: "580", y1: y, x2: "600", y2: y, stroke: "#7f1d1d" }),
                React.createElement("text", { x: "574", y: y + 4, fontSize: "10", textAnchor: "end", fill: "#7f1d1d" }, label)))),
        React.createElement("g", { className: "cursor-pointer", onClick: onScan },
            React.createElement("rect", { x: "70", y: "250", width: "170", height: "100", fill: "#fff", stroke: "#1e3a8a", strokeWidth: "2" }),
            React.createElement("text", { x: "155", y: "270", textAnchor: "middle", fontSize: "12", fontWeight: "700", fill: "#1e3a8a" }, "U2 \u00B7 GM65"),
            React.createElement("text", { x: "155", y: "286", textAnchor: "middle", fontSize: "10", fill: "#475569" }, "QR scanner UART 9600"),
            React.createElement("rect", { x: "95", y: "298", width: "120", height: "36", rx: "4", fill: hw.uart ? "#fecaca" : "#f1f5f9", stroke: "#94a3b8" }),
            React.createElement("line", { x1: "100", y1: "316", x2: "210", y2: "316", stroke: hw.uart ? "#ef4444" : "#cbd5e1", strokeWidth: "2" }),
            React.createElement("text", { x: "155", y: "346", textAnchor: "middle", fontSize: "9", fill: "#64748b" }, "b\u1EA5m \u0111\u1EC3 qu\u00E9t")),
        React.createElement("path", { d: "M240 290 H360", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement("text", { x: "250", y: "285", fontSize: "9", fill: wire }, "TX\u2192RX2"),
        React.createElement("path", { d: "M240 320 H360", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement("text", { x: "250", y: "315", fontSize: "9", fill: wire }, "RX\u2190TX2"),
        React.createElement(P, { x: 360, y: 290, high: running ? hw.uart : null }),
        React.createElement(P, { x: 360, y: 320, high: running ? false : null }),
        React.createElement("path", { d: "M300 210 H360 M300 240 H360", stroke: wire, strokeWidth: "2" }),
        React.createElement("text", { x: "262", y: "214", fontSize: "10", fill: "#b91c1c" }, "+5V"),
        React.createElement("text", { x: "262", y: "244", fontSize: "10", fill: "#334155" }, "GND"),
        React.createElement(P, { x: 360, y: 210, high: running ? true : null }),
        React.createElement(P, { x: 360, y: 240, high: running ? false : null }),
        React.createElement("g", null,
            React.createElement("circle", { cx: "200", cy: "440", r: "30", fill: "#fff", stroke: "#713f12", strokeWidth: "2" }),
            React.createElement("circle", { cx: "200", cy: "440", r: "8", fill: hw.buzzer ? "#f59e0b" : "#d6d3d1" }),
            React.createElement("text", { x: "200", y: "490", textAnchor: "middle", fontSize: "11", fontWeight: "700", fill: "#713f12" }, "BZ1 Buzzer"),
            hw.buzzer && React.createElement("g", { stroke: "#f59e0b", strokeWidth: "2", fill: "none" },
                React.createElement("path", { d: "M140 420 q-12 20 0 40" }),
                React.createElement("path", { d: "M128 410 q-20 30 0 60" }))),
        React.createElement("path", { d: "M230 440 H300 V400 H360", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement(P, { x: 360, y: 400, high: running ? hw.buzzer : null }),
        React.createElement("g", null,
            React.createElement("rect", { x: "700", y: "90", width: "250", height: "150", fill: "#fff", stroke: "#1e3a8a", strokeWidth: "2" }),
            React.createElement("text", { x: "712", y: "108", fontSize: "11", fontWeight: "700", fill: "#1e3a8a" }, "U3 \u00B7 SSD1306 128x64 I2C"),
            React.createElement("rect", { x: "725", y: "116", width: "200", height: "104", fill: "#020617", stroke: hw.i2c ? "#38bdf8" : "#1e293b", strokeWidth: "2" }),
            oled && running ? (React.createElement("g", { fill: "#7dd3fc", fontFamily: "ui-monospace, Consolas, monospace" },
                React.createElement("text", { x: "731", y: "132", fontSize: "10" }, `${gateId} ${header.online ? "ONLINE" : "MAT LAN"}`),
                React.createElement("text", { x: "917", y: "132", fontSize: "10", textAnchor: "end" }, header.count),
                React.createElement("line", { x1: "729", y1: "137", x2: "921", y2: "137", stroke: "#7dd3fc" }),
                React.createElement("text", { x: "731", y: "163", fontSize: "15", fontWeight: "700" }, oled.l1.slice(0, 18)),
                React.createElement("text", { x: "731", y: "186", fontSize: "11" }, oled.l2.slice(0, 26)),
                React.createElement("text", { x: "731", y: "208", fontSize: "11" }, oled.l3.slice(0, 26)))) : React.createElement("text", { x: "825", y: "172", textAnchor: "middle", fontSize: "10", fill: "#334155" }, "(t\u1EAFt)")),
        React.createElement("path", { d: "M600 220 H660 V150 H700", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement("text", { x: "612", y: "214", fontSize: "9", fill: wire }, "SDA"),
        React.createElement("path", { d: "M600 250 H680 V190 H700", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement("text", { x: "612", y: "264", fontSize: "9", fill: wire }, "SCL"),
        React.createElement(P, { x: 600, y: 220, high: running ? hw.i2c : null }),
        React.createElement(P, { x: 600, y: 250, high: running ? hw.i2c : null }),
        React.createElement("g", null,
            React.createElement("rect", { x: "700", y: "300", width: "120", height: "60", fill: "#fff", stroke: "#334155", strokeWidth: "2" }),
            React.createElement("text", { x: "760", y: "320", textAnchor: "middle", fontSize: "11", fontWeight: "700", fill: "#334155" }, "M1 \u00B7 SG90"),
            React.createElement("text", { x: "760", y: "336", textAnchor: "middle", fontSize: "10", fill: "#64748b" },
                hw.servo,
                "\u00B0"),
            React.createElement("circle", { cx: "840", cy: "330", r: "9", fill: "#475569" }),
            React.createElement("g", { style: { transform: `rotate(${-hw.servo}deg)`, transformOrigin: "840px 330px", transition: "transform .5s cubic-bezier(.2,.8,.2,1)" } },
                React.createElement("rect", { x: "840", y: "325", width: "84", height: "10", rx: "3", fill: "#ef4444" }),
                [0, 1, 2].map(i => React.createElement("rect", { key: i, x: 852 + i * 24, y: "325", width: "11", height: "10", fill: "#fff" }))),
            React.createElement("text", { x: "900", y: "370", textAnchor: "middle", fontSize: "10", fill: hw.servo ? "#047857" : "#64748b" }, hw.servo ? "BARRIER MỞ" : "barrier đóng")),
        React.createElement("path", { d: "M600 300 H660 V330 H700", stroke: wire, strokeWidth: "2", fill: "none" }),
        React.createElement("text", { x: "612", y: "294", fontSize: "9", fill: wire }, "PWM 50Hz"),
        React.createElement(P, { x: 600, y: 300, high: running ? hw.servo > 0 : null }),
        React.createElement("g", null,
            React.createElement("circle", { cx: "880", cy: "440", r: "44", fill: "url(#glow)", opacity: ledOn && running ? 1 : 0 }),
            React.createElement("circle", { cx: "880", cy: "440", r: "18", fill: running ? ledColor : "#e5e7eb", stroke: "#334155", strokeWidth: "2" }),
            React.createElement("text", { x: "880", y: "490", textAnchor: "middle", fontSize: "11", fontWeight: "700", fill: "#334155" }, "D1 \u00B7 LED RGB"),
            [[380, "R", hw.r], [410, "G", hw.g], [440, "B", hw.b]].map(([y, label, high]) => (React.createElement("g", { key: String(label) },
                React.createElement("path", { d: `M600 ${y} H680`, stroke: wire, strokeWidth: "2" }),
                React.createElement("rect", { x: "680", y: Number(y) - 6, width: "50", height: "12", fill: "#fff", stroke: "#334155" }),
                React.createElement("text", { x: "705", y: Number(y) + 4, textAnchor: "middle", fontSize: "8", fill: "#334155" }, "220\u03A9"),
                React.createElement("path", { d: `M730 ${y} H800 V440 H862`, stroke: wire, strokeWidth: "2", fill: "none" }),
                React.createElement("text", { x: "742", y: Number(y) - 4, fontSize: "9", fill: wire }, String(label)),
                React.createElement(P, { x: 600, y: Number(y), high: running ? Boolean(high) : null })))))));
}

});
__define("lib/gate-firmware", function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.renderFirmware = renderFirmware;
function renderFirmware(c) {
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

});
__define("lib/lan-gateway", function (module, exports, require) {
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_LAN = void 0;
exports.loadLanConfig = loadLanConfig;
exports.saveLanConfig = saveLanConfig;
exports.scanViaGateway = scanViaGateway;
exports.gatewayHealth = gatewayHealth;
exports.demoTickets = demoTickets;
const STORAGE = "smartqr_lan_gateway_v1";
exports.DEFAULT_LAN = { enabled: false, url: "http://localhost:8080", gateId: "gate-1", gateKey: "", adminKey: "" };
function loadLanConfig() {
    try {
        return { ...exports.DEFAULT_LAN, ...JSON.parse(window.localStorage.getItem(STORAGE) ?? "{}") };
    }
    catch {
        return exports.DEFAULT_LAN;
    }
}
function saveLanConfig(config) {
    try {
        window.localStorage.setItem(STORAGE, JSON.stringify(config));
    }
    catch { /* storage may be blocked */ }
}
const base = (config) => config.url.trim().replace(/\/$/, "");
async function scanViaGateway(config, qr) {
    let response;
    try {
        response = await fetch(`${base(config)}/api/scan`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(config.gateKey ? { "X-Gate-Key": config.gateKey } : {}), ...(config.adminKey && !config.gateKey ? { "X-Admin-Key": config.adminKey } : {}) },
            body: JSON.stringify({ gate_id: config.gateId, qr: qr.trim() }),
            signal: AbortSignal.timeout(3000)
        });
    }
    catch {
        // On a real gate this is the yellow LED: the LAN or the laptop is down.
        return { valid: false, code: "gateway_unreachable", message: `Không kết nối được Laptop Gateway tại ${base(config)}`, oled: ["MAT KET NOI", "GATEWAY"], via: "lan-gateway" };
    }
    const body = await response.json().catch(() => ({ valid: false, code: "bad_response", message: "Gateway trả dữ liệu lỗi" }));
    return { ...body, via: "lan-gateway" };
}
async function gatewayHealth(config) {
    try {
        const response = await fetch(`${base(config)}/api/health?gate_id=${encodeURIComponent(config.gateId)}`, { headers: config.gateKey ? { "X-Gate-Key": config.gateKey } : {}, signal: AbortSignal.timeout(2000) });
        return response.ok ? await response.json() : null;
    }
    catch {
        return null;
    }
}
async function demoTickets(config) {
    const response = await fetch(`${base(config)}/api/demo/tickets`, { headers: { "X-Admin-Key": config.adminKey }, signal: AbortSignal.timeout(3000) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok)
        throw new Error(body.message ?? "Không lấy được vé demo");
    return body;
}

});
