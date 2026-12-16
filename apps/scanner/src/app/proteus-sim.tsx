"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Html5Qrcode } from "html5-qrcode";
import { ArrowLeft, Cpu, Hammer, ImagePlus, Pause, Play, Smartphone, Square, Terminal, Ticket, Volume2, VolumeX } from "lucide-react";
import { renderFirmware, type FirmwareConfig } from "../lib/gate-firmware";
import { demoTickets, loadLanConfig } from "../lib/lan-gateway";

// ---------- hardware model ----------
type Oled = { l1: string; l2: string; l3: string };
type Hw = { r: boolean; g: boolean; b: boolean; buzzer: boolean; servo: number; uart: boolean; i2c: boolean };
type FlashState = "empty" | "building" | "uploading" | "flashed";
type Line = { t: string; text: string; kind?: "ok" | "err" | "dim" };

const GATES = ["gate-1", "gate-2", "gate-3"];
const CFG_STORAGE = "smartqr_sim_firmware_cfg_v1";
const HW_OFF: Hw = { r: false, g: false, b: false, buzzer: false, servo: 0, uart: false, i2c: false };

class Stopped extends Error {}

function fmtTime(ms: number) {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}

function dhcpIp(gatewayUrl: string, gateId: string) {
  // The phone hands out an address in the laptop's subnet; keep it stable per gate.
  const host = (() => { try { return new URL(gatewayUrl).hostname; } catch { return ""; } })();
  const parts = host.split(".");
  const prefix = parts.length === 4 && parts.every(p => /^\d+$/.test(p)) && host !== "127.0.0.1" ? parts.slice(0, 3).join(".") : "192.168.43";
  const n = [...gateId].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  return `${prefix}.${100 + (n % 120)}`;
}

export function ProteusSim() {
  const [cfg, setCfg] = useState<FirmwareConfig>({ ssid: "SmartQR-Hotspot", pass: "matkhauhotspot", gatewayUrl: "http://localhost:8080", gateId: "gate-1", gateKey: "" });
  const [servoEspIp, setServoEspIp] = useState("");
  const [adminKey, setAdminKey] = useState("");
  const [flash, setFlash] = useState<FlashState>("empty");
  const [flashPct, setFlashPct] = useState(0);
  const [flashed, setFlashed] = useState<FirmwareConfig | null>(null);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [simMs, setSimMs] = useState(0);
  const [hotspot, setHotspot] = useState(true);
  const [sound, setSound] = useState(true);
  const [hw, setHw] = useState<Hw>(HW_OFF);
  const [oled, setOled] = useState<Oled | null>(null);
  const [header, setHeader] = useState({ online: false, count: 0 });
  const [wifi, setWifi] = useState<{ state: "off" | "connecting" | "on"; ip: string }>({ state: "off", ip: "" });
  const [serial, setSerial] = useState<Line[]>([]);
  const [messages, setMessages] = useState<Line[]>([]);
  const [qr, setQr] = useState("");
  const [tab, setTab] = useState<"config" | "code">("config");
  const [note, setNote] = useState("");
  const [link, setLink] = useState({ apiUrl: "http://localhost:4000", serverGateId: "", token: "" });
  const [linkMsg, setLinkMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [linking, setLinking] = useState(false);
  const [gwShow, setGwShow] = useState<{ name: string; gate: string } | null>(null);

  const runToken = useRef(0);
  const pausedRef = useRef(false);
  const hotspotRef = useRef(true);
  const busyRef = useRef(false);
  const gatewayUpRef = useRef(false);
  const countRef = useRef(0);
  const flashedRef = useRef<FirmwareConfig | null>(null);
  const simMsRef = useRef(0);
  const audioRef = useRef<AudioContext | null>(null);
  const soundRef = useRef(true);
  const serialEnd = useRef<HTMLDivElement>(null);
  const wifiOn = useRef(false);
  const uartQueue = useRef<string[]>([]);
  const autoQueuedQr = useRef("");

  useEffect(() => { pausedRef.current = paused; }, [paused]);
  useEffect(() => { hotspotRef.current = hotspot; }, [hotspot]);
  useEffect(() => { soundRef.current = sound; }, [sound]);
  useEffect(() => { serialEnd.current?.scrollIntoView({ block: "nearest" }); }, [serial]);
  useEffect(() => {
    const value = qr.trim();
    if (value.length < 100 || !value.includes(".") || value === autoQueuedQr.current) return;
    const timer = window.setTimeout(() => {
      autoQueuedQr.current = value;
      if (running) sendToUart(value);
      else void verifyQrFromWeb(value);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [qr, running]);

  useEffect(() => {
    const lan = loadLanConfig();
    setAdminKey(lan.adminKey);
    setServoEspIp(window.localStorage.getItem("smartqr_servo_esp_ip") ?? "");
    try {
      const saved = JSON.parse(window.localStorage.getItem(CFG_STORAGE) ?? "null") as FirmwareConfig | null;
      setCfg(saved ?? { ssid: "SmartQR-Hotspot", pass: "matkhauhotspot", gatewayUrl: lan.url, gateId: lan.gateId, gateKey: lan.gateKey });
    } catch { /* keep defaults */ }
  }, []);

  function updateCfg(patch: Partial<FirmwareConfig>) {
    setCfg(current => {
      const next = { ...current, ...patch };
      try { window.localStorage.setItem(CFG_STORAGE, JSON.stringify(next)); } catch { /* storage blocked */ }
      return next;
    });
  }

  function updateServoEspIp(value: string) {
    const normalized = value.trim();
    setServoEspIp(normalized);
    try { window.localStorage.setItem("smartqr_servo_esp_ip", normalized); } catch { /* storage blocked */ }
  }

  // simulation clock, Proteus-style
  useEffect(() => {
    if (!running || paused) return;
    const timer = window.setInterval(() => { simMsRef.current += 50; setSimMs(simMsRef.current); }, 50);
    return () => window.clearInterval(timer);
  }, [running, paused]);

  const println = useCallback((text: string, kind?: Line["kind"]) => setSerial(lines => [...lines.slice(-300), { t: fmtTime(simMsRef.current), text, kind }]), []);
  const msg = (text: string, kind?: Line["kind"]) => setMessages(lines => [...lines.slice(-200), { t: new Date().toLocaleTimeString("vi-VN", { hour12: false }), text, kind }]);

  // ---------- build & upload ----------
  async function buildAndFlash() {
    if (running) stop();
    if (!cfg.gateKey.trim()) { setNote("Nhập X-Gate-Key của cổng trước khi nạp (lấy trong gateway-config.json)."); return; }
    setNote("");
    setFlash("building");
    setFlashPct(0);
    setMessages([]);
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    msg("Compiling sketch esp32-gate.ino for board ESP32 Dev Module...");
    await wait(350); msg("Using library WiFi, HTTPClient, ArduinoJson 7.2.1, U8g2 2.35.30, ESP32Servo 3.0.6", "dim");
    await wait(450); msg("Sketch uses 1,018,214 bytes (77%) of program storage space. Maximum is 1,310,720 bytes.");
    msg("Global variables use 48,320 bytes (14%) of dynamic memory.", "dim");
    setFlash("uploading");
    await wait(300); msg("esptool.py v4.8.1 - Serial port COM3 (USB-SERIAL CH340)");
    msg("Connecting...."); await wait(400);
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
  async function delay(ms: number, token: number) {
    let left = ms;
    while (left > 0) {
      if (runToken.current !== token) throw new Stopped();
      await new Promise(resolve => setTimeout(resolve, 25));
      if (!pausedRef.current) left -= 25;
    }
  }

  function beepTone(ms: number) {
    if (!soundRef.current) return;
    try {
      audioRef.current ??= new AudioContext();
      const ctx = audioRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = 2700;
      gain.gain.value = 0.04;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + ms / 1000);
    } catch { /* audio unavailable */ }
  }

  const show = (l1: string, l2 = "", l3 = "") => {
    setHw(h => ({ ...h, i2c: true }));
    setOled({ l1, l2, l3 });
    setHeader({ online: gatewayUpRef.current, count: countRef.current });
    window.setTimeout(() => setHw(h => ({ ...h, i2c: false })), 120);
  };
  const led = (r: boolean, g: boolean, b: boolean) => setHw(h => ({ ...h, r, g, b }));
  async function beep(ms: number, token: number) {
    setHw(h => ({ ...h, buzzer: true }));
    beepTone(ms);
    await delay(ms, token);
    setHw(h => ({ ...h, buzzer: false }));
  }
  const idle = () => { led(false, false, !gatewayUpRef.current); show(gatewayUpRef.current ? "MOI QUET VE" : "MAT KET NOI", gatewayUpRef.current ? "" : "GATEWAY"); };

  async function connectWifi(token: number, fw: FirmwareConfig) {
    if (wifiOn.current) return;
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
    } else {
      setWifi({ state: "off", ip: "" });
      println("[WIFI] That bai - thu lai sau 5s", "err");
    }
  }

  async function checkHealth(fw: FirmwareConfig) {
    if (!wifiOn.current) { gatewayUpRef.current = false; return; }
    try {
      const response = await fetch(`${fw.gatewayUrl.replace(/\/$/, "")}/api/health?gate_id=${encodeURIComponent(fw.gateId)}`, { headers: { "X-Gate-Key": fw.gateKey }, signal: AbortSignal.timeout(1500) });
      gatewayUpRef.current = response.status === 200;
      const health = await response.json().catch(() => null) as { show_name?: string | null; show_id?: string | null } | null;
      if (health?.show_name || health?.show_id) setGwShow(current => ({ name: health.show_name ?? health.show_id ?? "", gate: current?.gate ?? "" }));
    } catch { gatewayUpRef.current = false; }
  }

  async function handleTicket(raw: string, token: number, fw: FirmwareConfig) {
    const code = raw.trim();
    if (code.length < 10) return;
    println(`[QR] Doc duoc ${code.length} ky tu`);
    led(true, true, false);
    show("DANG KIEM TRA...");
    await connectWifi(token, fw);
    const t0 = performance.now();
    let response: Response | null = null;
    if (wifiOn.current) {
      try {
        response = await fetch(`${fw.gatewayUrl.replace(/\/$/, "")}/api/scan`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Gate-Key": fw.gateKey },
          body: JSON.stringify({ gate_id: fw.gateId, qr: code }),
          signal: AbortSignal.timeout(2000)
        });
      } catch { response = null; }
    } else {
      await delay(2000, token); // HTTP timeout when there is no network
    }
    if (runToken.current !== token) throw new Stopped();
    if (!response) {
      gatewayUpRef.current = false;
      println("[HTTP] Khong goi duoc gateway", "err");
      show("MAT KET NOI", "GATEWAY", "Bao nhan vien");
      await beep(150, token); await delay(80, token); await beep(150, token);
      await delay(1500, token);
      return;
    }
    const res = await response.json().catch(() => null) as { valid?: boolean; code?: string; oled?: string[]; tier?: string; message?: string } | null;
    gatewayUpRef.current = true;
    println(`[HTTP] POST /api/scan -> ${response.status} (${Math.round(performance.now() - t0)} ms)`);
    if (!res) { show("LOI DU LIEU"); await beep(600, token); await delay(1200, token); return; }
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
      if (servoEspIp.trim()) {
        try {
          const base = /^https?:\/\//i.test(servoEspIp.trim()) ? servoEspIp.trim() : `http://${servoEspIp.trim()}`;
          const actuation = await fetch(`${base.replace(/\/$/, "")}/open`, { method: "POST", mode: "cors", signal: AbortSignal.timeout(2500) });
          if (!actuation.ok) throw new Error(`HTTP ${actuation.status}`);
          println(`[SERVO] ESP32 ${servoEspIp}: da nhan lenh mo`, "ok");
        } catch {
          println(`[SERVO] Khong goi duoc ESP32 ${servoEspIp}/open`, "err");
          show("LOI DIEU KHIEN SERVO", "Kiem tra IP/Wi-Fi ESP32");
          await beep(600, token);
          return;
        }
      }
      setHw(h => ({ ...h, servo: 90 }));
      await delay(3000, token);
      setHw(h => ({ ...h, servo: 0 }));
      println("[GATE] Dong barrier");
    } else {
      led(true, false, false);
      show(l1, l2);
      await beep(700, token);
      await delay(1500, token);
    }
  }

  async function firmwareMain(token: number, fw: FirmwareConfig) {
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
    } catch (error) {
      if (!(error instanceof Stopped)) println(`[CRASH] ${error instanceof Error ? error.message : "loi"}`, "err");
    }
  }

  function run() {
    if (!flashedRef.current) { setNote("Chưa nạp code: bấm “Biên dịch & Nạp” trước, giống Proteus phải chọn file firmware cho chip."); return; }
    if (running) { setPaused(false); return; }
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
    autoQueuedQr.current = "";
  }

  function sendToUart(value: string) {
    if (!running) { setNote("Mạch chưa chạy: bấm ▶ rồi quét."); return; }
    if (!value.trim()) return;
    if (busyRef.current) { println("[QR] Bo qua - dang xu ly ve truoc", "dim"); return; }
    setNote("");
    setHw(h => ({ ...h, uart: true }));
    window.setTimeout(() => setHw(h => ({ ...h, uart: false })), 300);
    uartQueue.current.push(value);
  }

  async function verifyQrFromWeb(value: string) {
    const base = cfg.gatewayUrl.replace(/\/$/, "");
    try {
      println(`[QR] Tu dong gui ${value.length} ky tu den gateway`);
      const response = await fetch(`${base}/api/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cfg.gateKey ? { "X-Gate-Key": cfg.gateKey } : {}) },
        body: JSON.stringify({ gate_id: cfg.gateId, qr: value }),
        signal: AbortSignal.timeout(5000)
      });
      const result = await response.json().catch(() => null) as { valid?: boolean; code?: string; message?: string } | null;
      println(`[HTTP] POST /api/scan -> ${response.status}`);
      if (!result) throw new Error(`Gateway tra loi HTTP ${response.status}`);
      if (!result.valid) {
        const reason = result.code ?? result.message ?? "QR khong hop le";
        println(`[VE] TU CHOI - ${reason}`, "err");
        setNote(`Gateway từ chối QR: ${reason}`);
        return;
      }
      println("[VE] HOP LE - MOI VAO", "ok");
      setNote("QR hợp lệ — đang mở servo.");
      if (servoEspIp.trim()) {
        const servoBase = /^https?:\/\//i.test(servoEspIp.trim()) ? servoEspIp.trim() : `http://${servoEspIp.trim()}`;
        const actuation = await fetch(`${servoBase.replace(/\/$/, "")}/open`, { method: "POST", mode: "cors", signal: AbortSignal.timeout(2500) });
        if (!actuation.ok) throw new Error(`ESP32 trả HTTP ${actuation.status}`);
        println(`[SERVO] ESP32 ${servoEspIp}: da nhan lenh mo`, "ok");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Khong goi duoc gateway";
      println(`[AUTO] ${message}`, "err");
      setNote(`Không gửi được request: ${message}`);
    }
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
      const body = await response.json().catch(() => ({})) as { ok?: boolean; message?: string; show_name?: string | null; show_id?: string | null; server_gate_id?: string };
      if (response.status === 401) throw new Error("Sai admin key của gateway (xem gateway-config.json).");
      setLinkMsg({ ok: Boolean(body.ok), text: body.message ?? `Gateway trả lỗi ${response.status}` });
      if (body.ok) {
        setLink(current => ({ ...current, token: "" }));
        setGwShow({ name: body.show_name ?? body.show_id ?? "", gate: body.server_gate_id ?? link.serverGateId });
      }
    } catch (error) {
      setLinkMsg({ ok: false, text: error instanceof Error && error.name !== "TimeoutError" ? error.message : `Không gọi được gateway tại ${cfg.gatewayUrl}` });
    } finally { setLinking(false); }
  }

  async function pickDemo() {
    try {
      const tickets = await demoTickets({ enabled: true, url: cfg.gatewayUrl, gateId: cfg.gateId, gateKey: cfg.gateKey, adminKey });
      const unused = tickets.filter(t => !t.used && t.tid !== "ghost-ticket");
      const pick = unused[Math.floor(Math.random() * unused.length)] ?? tickets[0];
      if (!pick) throw new Error("Gateway chưa có vé demo (npm run gateway:demo).");
      setQr(pick.qr);
      setNote(`Vé của ${pick.buyer_name} (${pick.tier}).`);
    } catch (error) { setNote(error instanceof Error ? error.message : "Không lấy được vé demo"); }
  }

  async function scanImage(file?: File) {
    if (!file) return;
    try {
      const reader = new Html5Qrcode("sim-qr-reader");
      const text = await reader.scanFile(file, false);
      setQr(text);
      autoQueuedQr.current = text.trim();
      sendToUart(text);
    } catch { setNote("Không đọc được QR trong ảnh (dùng PNG/JPG)."); }
  }

  const firmwareText = useMemo(() => renderFirmware(cfg), [cfg]);
  const live = running && !paused;
  const pin = (high: boolean | null) => (!running ? "#94a3b8" : high ? "#dc2626" : "#2563eb");

  return (
    <main className="min-h-screen bg-[#e9ecef] text-zinc-900">
      {/* title + toolbar */}
      <div className="border-b border-zinc-400 bg-gradient-to-b from-zinc-100 to-zinc-200">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-xs text-zinc-600">
          <span className="flex items-center gap-2"><Cpu size={14} /> <b className="text-zinc-800">SmartQR_Gate.pdsprj</b> — Mô phỏng mạch cổng soát vé (kiểu Proteus ISIS)</span>
          <Link href="/" className="flex items-center gap-1 hover:text-zinc-900"><ArrowLeft size={13} />Về trang scanner</Link>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-300 px-3 py-2">
          <button className="flex items-center gap-1.5 rounded border border-zinc-400 bg-white px-3 py-1.5 text-sm font-semibold shadow-sm hover:bg-zinc-50 disabled:opacity-60" onClick={buildAndFlash} disabled={flash === "building" || flash === "uploading"}>
            <Hammer size={15} />{flash === "building" ? "Đang biên dịch..." : flash === "uploading" ? `Đang nạp ${flashPct}%` : "Biên dịch & Nạp"}
          </button>
          <span className={`rounded px-2 py-1 text-xs font-medium ${flash === "flashed" && !dirty ? "bg-emerald-100 text-emerald-800" : dirty ? "bg-amber-100 text-amber-800" : "bg-zinc-300 text-zinc-700"}`}>
            {flash === "flashed" ? (dirty ? "Cấu hình đã đổi - cần nạp lại" : `Chip U1: ${flashed?.gateId} firmware OK`) : "Chip U1: chưa có firmware"}
          </span>
          <span className="mx-1 h-6 w-px bg-zinc-300" />
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 bg-white px-2 py-1 text-xs">
            <Smartphone size={14} className={hotspot ? "text-emerald-600" : "text-zinc-400"} />
            <input type="checkbox" checked={hotspot} onChange={event => setHotspot(event.target.checked)} />Điện thoại phát Wi-Fi
          </label>
          <button className="flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs" onClick={() => setSound(s => !s)}>{sound ? <Volume2 size={14} /> : <VolumeX size={14} />}Còi</button>
          {note && <span className="text-xs text-red-700">{note}</span>}
        </div>
      </div>

      <div className="grid gap-3 p-3 xl:grid-cols-[330px_minmax(0,1fr)_320px]">
        {/* left: firmware */}
        <section className="min-w-0 rounded border border-zinc-400 bg-white shadow-sm">
          <div className="flex border-b border-zinc-300 text-xs font-semibold">
            <button className={`px-3 py-2 ${tab === "config" ? "bg-white text-zinc-900" : "bg-zinc-100 text-zinc-500"}`} onClick={() => setTab("config")}>Cấu hình nạp</button>
            <button className={`px-3 py-2 ${tab === "code" ? "bg-white text-zinc-900" : "bg-zinc-100 text-zinc-500"}`} onClick={() => setTab("code")}>esp32-gate.ino</button>
          </div>
          {tab === "config" ? (
            <div className="grid gap-2.5 p-3 text-xs">
              <p className="text-zinc-500">Giống hằng số đầu file .ino. Đổi xong phải nạp lại, y như chip thật.</p>
              <label className="grid gap-1 font-medium">WIFI_SSID (hotspot điện thoại)<input className="rounded border border-zinc-300 px-2 py-1.5" value={cfg.ssid} onChange={e => updateCfg({ ssid: e.target.value })} /></label>
              <label className="grid gap-1 font-medium">WIFI_PASS<input className="rounded border border-zinc-300 px-2 py-1.5" type="password" value={cfg.pass} onChange={e => updateCfg({ pass: e.target.value })} /></label>
              <label className="grid gap-1 font-medium">GATEWAY_URL (laptop)<input className="rounded border border-zinc-300 px-2 py-1.5 font-mono" value={cfg.gatewayUrl} onChange={e => updateCfg({ gatewayUrl: e.target.value })} /></label>
              <label className="grid gap-1 font-medium">GATE_ID
                <select className="rounded border border-zinc-300 px-2 py-1.5" value={cfg.gateId} onChange={e => updateCfg({ gateId: e.target.value })}>{GATES.map(g => <option key={g}>{g}</option>)}</select>
              </label>
              <label className="grid gap-1 font-medium">IP ESP32 điều khiển servo (để trống = chỉ mô phỏng)<input className="rounded border border-zinc-300 px-2 py-1.5 font-mono" placeholder="vd: 192.168.1.50" value={servoEspIp} onChange={e => updateServoEspIp(e.target.value)} /></label>
              <label className="grid gap-1 font-medium">GATE_KEY (X-Gate-Key)<input className="rounded border border-zinc-300 px-2 py-1.5 font-mono" type="password" value={cfg.gateKey} onChange={e => updateCfg({ gateKey: e.target.value })} /></label>
              {cfg.gateKey.trim().length > 24 && <p className="rounded bg-amber-50 px-2 py-1.5 text-amber-800">Chuỗi này dài như <b>device token</b> của trang Admin. GATE_KEY là khóa ngắn của cổng (in ra khi chạy gateway, ví dụ <code>5A7-L_lR5tEgRYpj</code>). Device token hãy dán vào khung “Liên kết server online” bên dưới.</p>}
              <label className="grid gap-1 font-medium">Admin key của gateway<input className="rounded border border-zinc-300 px-2 py-1.5 font-mono" type="password" value={adminKey} onChange={e => setAdminKey(e.target.value)} /></label>

              <div className="mt-1 grid gap-2 rounded border border-sky-200 bg-sky-50 p-2.5">
                <b className="text-sky-900">Liên kết server online (vé thật)</b>
                <p className="text-sky-800">Trang Admin → Show → Gán cổng &amp; cấp token, rồi dán token vào đây. Gateway tự lưu, bỏ chế độ demo và tải danh sách vé.</p>
                <label className="grid gap-1 font-medium">Gate ID đã gán trên Admin<input className="rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono" placeholder="vd: gate-3" value={link.serverGateId} onChange={e => setLink({ ...link, serverGateId: e.target.value })} /></label>
                <label className="grid gap-1 font-medium">Device token<input className="rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono" type="password" placeholder="dán token vừa copy" value={link.token} onChange={e => setLink({ ...link, token: e.target.value })} /></label>
                <label className="grid gap-1 font-medium">Địa chỉ server API<input className="rounded border border-zinc-300 bg-white px-2 py-1.5 font-mono" value={link.apiUrl} onChange={e => setLink({ ...link, apiUrl: e.target.value })} /></label>
                <button className="rounded bg-sky-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50" onClick={linkServer} disabled={linking || !adminKey || !link.token.trim() || !link.serverGateId.trim()}>{linking ? "Đang đồng bộ..." : "Gửi cho gateway & đồng bộ vé"}</button>
                {!adminKey && <span className="text-sky-800">Cần nhập Admin key của gateway ở trên.</span>}
                {linkMsg && <span className={linkMsg.ok ? "font-medium text-emerald-700" : "font-medium text-red-700"}>{linkMsg.text}</span>}
                {gwShow?.name && <div className="rounded border border-emerald-200 bg-white px-2 py-1.5 text-emerald-800">Gateway đang phục vụ show: <b>{gwShow.name}</b>{gwShow.gate && <> · cổng server <code>{gwShow.gate}</code></>}</div>}
              </div>
            </div>
          ) : (
            <pre className="max-h-[560px] overflow-auto bg-[#fbfbf6] p-3 font-mono text-[10.5px] leading-[1.45] text-zinc-800">{firmwareText}</pre>
          )}
        </section>

        {/* center: schematic */}
        <section className="min-w-0 rounded border border-zinc-400 bg-white shadow-sm">
          <div className="overflow-x-auto">
            <Schematic showName={gwShow?.name ?? ""} hw={hw} oled={oled} header={header} gateId={flashed?.gateId ?? cfg.gateId} running={running} wifi={wifi} hotspot={hotspot} pin={pin} onScan={() => sendToUart(qr)} />
          </div>
          {/* Proteus-like play bar + status */}
          <div className="flex flex-wrap items-center gap-3 border-t border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs">
            <div className="flex overflow-hidden rounded border border-zinc-400 bg-white">
              <button title="Run" className={`grid h-7 w-8 place-items-center border-r border-zinc-300 ${live ? "bg-emerald-100" : ""}`} onClick={run}><Play size={14} className="text-emerald-700" /></button>
              <button title="Pause" className={`grid h-7 w-8 place-items-center border-r border-zinc-300 ${paused ? "bg-amber-100" : ""}`} onClick={() => running && setPaused(p => !p)}><Pause size={14} className="text-amber-700" /></button>
              <button title="Stop" className="grid h-7 w-8 place-items-center" onClick={stop}><Square size={13} className="text-red-700" /></button>
            </div>
            <span className="font-mono text-zinc-700">{running ? (paused ? "PAUSED" : "ANIMATING") : "STOPPED"}: {fmtTime(simMs)}</span>
            <span className="text-zinc-500">Wi-Fi: {wifi.state === "on" ? `${wifi.ip} (DHCP)` : wifi.state === "connecting" ? "đang kết nối" : "mất kết nối"}</span>
            <span className="ml-auto flex items-center gap-3 text-zinc-500"><Legend color="#dc2626" text="HIGH" /><Legend color="#2563eb" text="LOW" /><Legend color="#94a3b8" text="dừng" /></span>
          </div>
        </section>

        {/* right: scanner + terminal */}
        <section className="grid min-w-0 content-start gap-3">
          <div className="rounded border border-zinc-400 bg-white p-3 shadow-sm">
            <h2 className="mb-2 text-sm font-semibold">U2 · Đầu quét GM65 (UART2)</h2>
            <div id="sim-qr-reader" className="hidden" aria-hidden="true" />
            <textarea className="h-20 w-full resize-none rounded border border-zinc-300 p-2 font-mono text-[11px]" placeholder="Dán toàn bộ nội dung QR — tự kiểm tra sau khi dán" value={qr} onChange={e => setQr(e.target.value)} />
            <div className="mt-2 flex flex-wrap gap-2">
              <button className="flex items-center gap-1.5 rounded border border-zinc-300 px-3 py-1.5 text-xs" onClick={pickDemo} disabled={!adminKey}><Ticket size={13} />Vé demo</button>
              <label className="flex cursor-pointer items-center gap-1.5 rounded border border-zinc-300 px-3 py-1.5 text-xs"><ImagePlus size={13} />Ảnh QR
                <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { void scanImage(e.target.files?.[0]); e.currentTarget.value = ""; }} />
              </label>
            </div>
            <p className="mt-2 text-[11px] text-zinc-500">Bấm vào ô này rồi quét bằng GM65. Sau 2 giây không nhận thêm ký tự, trang tự gửi request dù mô phỏng đang dừng.</p>
            <p className="mt-2 text-[11px] text-zinc-500">Mẹo: bấm vào đầu quét trên sơ đồ cũng là “quét”. Thử tắt “Điện thoại phát Wi-Fi” để xem cổng báo MẤT KẾT NỐI.</p>
          </div>

          <div className="overflow-hidden rounded border border-zinc-500 bg-black shadow-sm">
            <div className="flex items-center justify-between bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300"><span className="flex items-center gap-1.5"><Terminal size={12} />Virtual Terminal - UART0 115200</span><button onClick={() => setSerial([])} className="text-zinc-400 hover:text-white">Xóa</button></div>
            <div className="h-64 overflow-auto p-2 font-mono text-[11px] leading-5">
              {serial.map((line, i) => <div key={i} className={line.kind === "ok" ? "text-emerald-400" : line.kind === "err" ? "text-red-400" : line.kind === "dim" ? "text-zinc-500" : "text-zinc-100"}><span className="text-zinc-600">{line.t} </span>{line.text}</div>)}
              {!serial.length && <div className="text-zinc-600">Chưa chạy. Nạp code rồi bấm ▶.</div>}
              <div ref={serialEnd} />
            </div>
          </div>
        </section>
      </div>

      <section className="mx-3 mb-3 overflow-hidden rounded border border-zinc-400 bg-white shadow-sm">
        <div className="bg-zinc-100 px-3 py-1 text-[11px] font-semibold text-zinc-600">Messages - Build &amp; Upload</div>
        <div className="max-h-40 overflow-auto p-2 font-mono text-[11px] leading-5">
          {messages.map((line, i) => <div key={i} className={line.kind === "ok" ? "text-emerald-700" : line.kind === "dim" ? "text-zinc-500" : "text-zinc-800"}><span className="text-zinc-400">{line.t} </span>{line.text}</div>)}
          {!messages.length && <div className="text-zinc-400">Bấm “Biên dịch &amp; Nạp”.</div>}
        </div>
      </section>
    </main>
  );
}

function Legend({ color, text }: { color: string; text: string }) {
  return <span className="flex items-center gap-1"><i className="inline-block size-2.5" style={{ background: color }} />{text}</span>;
}

// ---------- schematic ----------
function Schematic({ showName, hw, oled, header, gateId, running, wifi, hotspot, pin, onScan }: {
  showName: string; hw: Hw; oled: Oled | null; header: { online: boolean; count: number }; gateId: string; running: boolean;
  wifi: { state: "off" | "connecting" | "on"; ip: string }; hotspot: boolean; pin: (high: boolean | null) => string; onScan: () => void;
}) {
  const wire = "#0b5d36";
  const P = ({ x, y, high }: { x: number; y: number; high: boolean | null }) => <rect x={x - 4} y={y - 4} width={8} height={8} fill={pin(high)} />;
  const ledColor = hw.r && hw.g ? "#facc15" : hw.r ? "#ef4444" : hw.g ? "#22c55e" : hw.b ? "#3b82f6" : "#e5e7eb";
  const ledOn = hw.r || hw.g || hw.b;
  const pinsLeft: [string, number][] = [["VIN 5V", 210], ["GND", 240], ["GPIO16 RX2", 290], ["GPIO17 TX2", 320], ["GPIO19", 400]];
  const pinsRight: [string, number][] = [["GPIO21 SDA", 220], ["GPIO22 SCL", 250], ["GPIO18 PWM", 300], ["GPIO25", 380], ["GPIO26", 410], ["GPIO27", 440]];
  return (
    <svg viewBox="0 0 980 560" className="block w-full min-w-[760px]" style={{ background: "#fbfbf3" }} fontFamily="ui-monospace, Consolas, monospace">
      <defs>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.9" fill="#d4d4c4" /></pattern>
        <radialGradient id="glow"><stop offset="0%" stopColor={ledColor} stopOpacity="0.9" /><stop offset="100%" stopColor={ledColor} stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="980" height="560" fill="url(#grid)" />

      {/* network: phone hotspot + laptop gateway */}
      <g fontSize="11">
        <rect x="20" y="20" width="150" height="62" rx="6" fill="#fff" stroke="#334155" />
        <text x="32" y="40" fontWeight="700" fill="#0f172a">📱 Điện thoại</text>
        <text x="32" y="56" fill={hotspot ? "#047857" : "#b91c1c"}>{hotspot ? "Hotspot: BẬT" : "Hotspot: TẮT"}</text>
        <text x="32" y="72" fill="#64748b">+ 4G cho laptop</text>
        <rect x="200" y="20" width="230" height="78" rx="6" fill="#fff" stroke="#334155" />
        <text x="212" y="40" fontWeight="700" fill="#0f172a">💻 Laptop Gateway</text>
        <text x="212" y="56" fill="#475569">SQLite + API :8080</text>
        <text x="212" y="72" fill={header.online && running ? "#047857" : "#b91c1c"}>{running ? (header.online ? "ESP32 thấy gateway" : "chưa thấy gateway") : "—"}</text>
        <text x="212" y="89" fill="#7c2d12" fontWeight="700">{showName ? `Show: ${showName.length > 26 ? showName.slice(0, 25) + "…" : showName}` : "Show: chưa đồng bộ"}</text>
        <path d="M170 51 H200" stroke={hotspot ? "#0284c7" : "#cbd5e1"} strokeWidth="2" strokeDasharray="4 4" />
        <path d="M95 82 V120 H470 V150" fill="none" stroke={wifi.state === "on" ? "#0284c7" : "#cbd5e1"} strokeWidth="2" strokeDasharray="4 4">
          {wifi.state === "on" && running && <animate attributeName="stroke-dashoffset" from="16" to="0" dur="0.8s" repeatCount="indefinite" />}
        </path>
        <text x="300" y="114" fill="#0369a1">Wi-Fi {wifi.state === "on" ? `· ESP32 ${wifi.ip}` : wifi.state === "connecting" ? "· đang kết nối" : "· ngắt"}</text>
      </g>

      {/* U1 ESP32 */}
      <g>
        <rect x="380" y="150" width="200" height="320" fill="#fffbea" stroke="#7f1d1d" strokeWidth="2" />
        <text x="480" y="172" textAnchor="middle" fontSize="13" fontWeight="700" fill="#7f1d1d">U1</text>
        <text x="480" y="188" textAnchor="middle" fontSize="11" fill="#7f1d1d">ESP32-DEVKIT-V1</text>
        <rect x="430" y="390" width="100" height="56" fill="#e2e8f0" stroke="#64748b" />
        <text x="480" y="415" textAnchor="middle" fontSize="10" fill="#334155">ESP-WROOM-32</text>
        <text x="480" y="432" textAnchor="middle" fontSize="10" fill={running ? "#047857" : "#94a3b8"}>{running ? `RUN ${gateId}` : "HALT"}</text>
        {pinsLeft.map(([label, y]) => <g key={label}><line x1="360" y1={y} x2="380" y2={y} stroke="#7f1d1d" /><text x="386" y={y + 4} fontSize="10" fill="#7f1d1d">{label}</text></g>)}
        {pinsRight.map(([label, y]) => <g key={label}><line x1="580" y1={y} x2="600" y2={y} stroke="#7f1d1d" /><text x="574" y={y + 4} fontSize="10" textAnchor="end" fill="#7f1d1d">{label}</text></g>)}
      </g>

      {/* U2 GM65 scanner */}
      <g className="cursor-pointer" onClick={onScan}>
        <rect x="70" y="250" width="170" height="100" fill="#fff" stroke="#1e3a8a" strokeWidth="2" />
        <text x="155" y="270" textAnchor="middle" fontSize="12" fontWeight="700" fill="#1e3a8a">U2 · GM65</text>
        <text x="155" y="286" textAnchor="middle" fontSize="10" fill="#475569">QR scanner UART 9600</text>
        <rect x="95" y="298" width="120" height="36" rx="4" fill={hw.uart ? "#fecaca" : "#f1f5f9"} stroke="#94a3b8" />
        <line x1="100" y1="316" x2="210" y2="316" stroke={hw.uart ? "#ef4444" : "#cbd5e1"} strokeWidth="2" />
        <text x="155" y="346" textAnchor="middle" fontSize="9" fill="#64748b">bấm để quét</text>
      </g>
      <path d="M240 290 H360" stroke={wire} strokeWidth="2" fill="none" /><text x="250" y="285" fontSize="9" fill={wire}>TX→RX2</text>
      <path d="M240 320 H360" stroke={wire} strokeWidth="2" fill="none" /><text x="250" y="315" fontSize="9" fill={wire}>RX←TX2</text>
      <P x={360} y={290} high={running ? hw.uart : null} />
      <P x={360} y={320} high={running ? false : null} />

      {/* power rails */}
      <path d="M300 210 H360 M300 240 H360" stroke={wire} strokeWidth="2" />
      <text x="262" y="214" fontSize="10" fill="#b91c1c">+5V</text><text x="262" y="244" fontSize="10" fill="#334155">GND</text>
      <P x={360} y={210} high={running ? true : null} /><P x={360} y={240} high={running ? false : null} />

      {/* BZ1 buzzer */}
      <g>
        <circle cx="200" cy="440" r="30" fill="#fff" stroke="#713f12" strokeWidth="2" />
        <circle cx="200" cy="440" r="8" fill={hw.buzzer ? "#f59e0b" : "#d6d3d1"} />
        <text x="200" y="490" textAnchor="middle" fontSize="11" fontWeight="700" fill="#713f12">BZ1 Buzzer</text>
        {hw.buzzer && <g stroke="#f59e0b" strokeWidth="2" fill="none"><path d="M140 420 q-12 20 0 40" /><path d="M128 410 q-20 30 0 60" /></g>}
      </g>
      <path d="M230 440 H300 V400 H360" stroke={wire} strokeWidth="2" fill="none" />
      <P x={360} y={400} high={running ? hw.buzzer : null} />

      {/* U3 OLED */}
      <g>
        <rect x="700" y="90" width="250" height="150" fill="#fff" stroke="#1e3a8a" strokeWidth="2" />
        <text x="712" y="108" fontSize="11" fontWeight="700" fill="#1e3a8a">U3 · SSD1306 128x64 I2C</text>
        <rect x="725" y="116" width="200" height="104" fill="#020617" stroke={hw.i2c ? "#38bdf8" : "#1e293b"} strokeWidth="2" />
        {oled && running ? (
          <g fill="#7dd3fc" fontFamily="ui-monospace, Consolas, monospace">
            <text x="731" y="132" fontSize="10">{`${gateId} ${header.online ? "ONLINE" : "MAT LAN"}`}</text>
            <text x="917" y="132" fontSize="10" textAnchor="end">{header.count}</text>
            <line x1="729" y1="137" x2="921" y2="137" stroke="#7dd3fc" />
            <text x="731" y="163" fontSize="15" fontWeight="700">{oled.l1.slice(0, 18)}</text>
            <text x="731" y="186" fontSize="11">{oled.l2.slice(0, 26)}</text>
            <text x="731" y="208" fontSize="11">{oled.l3.slice(0, 26)}</text>
          </g>
        ) : <text x="825" y="172" textAnchor="middle" fontSize="10" fill="#334155">(tắt)</text>}
      </g>
      <path d="M600 220 H660 V150 H700" stroke={wire} strokeWidth="2" fill="none" /><text x="612" y="214" fontSize="9" fill={wire}>SDA</text>
      <path d="M600 250 H680 V190 H700" stroke={wire} strokeWidth="2" fill="none" /><text x="612" y="264" fontSize="9" fill={wire}>SCL</text>
      <P x={600} y={220} high={running ? hw.i2c : null} /><P x={600} y={250} high={running ? hw.i2c : null} />

      {/* M1 servo + barrier */}
      <g>
        <rect x="700" y="300" width="120" height="60" fill="#fff" stroke="#334155" strokeWidth="2" />
        <text x="760" y="320" textAnchor="middle" fontSize="11" fontWeight="700" fill="#334155">M1 · SG90</text>
        <text x="760" y="336" textAnchor="middle" fontSize="10" fill="#64748b">{hw.servo}°</text>
        <circle cx="840" cy="330" r="9" fill="#475569" />
        <g style={{ transform: `rotate(${-hw.servo}deg)`, transformOrigin: "840px 330px", transition: "transform .5s cubic-bezier(.2,.8,.2,1)" }}>
          <rect x="840" y="325" width="84" height="10" rx="3" fill="#ef4444" />
          {[0, 1, 2].map(i => <rect key={i} x={852 + i * 24} y="325" width="11" height="10" fill="#fff" />)}
        </g>
        <text x="900" y="370" textAnchor="middle" fontSize="10" fill={hw.servo ? "#047857" : "#64748b"}>{hw.servo ? "BARRIER MỞ" : "barrier đóng"}</text>
      </g>
      <path d="M600 300 H660 V330 H700" stroke={wire} strokeWidth="2" fill="none" /><text x="612" y="294" fontSize="9" fill={wire}>PWM 50Hz</text>
      <P x={600} y={300} high={running ? hw.servo > 0 : null} />

      {/* D1 RGB LED + resistors */}
      <g>
        <circle cx="880" cy="440" r="44" fill="url(#glow)" opacity={ledOn && running ? 1 : 0} />
        <circle cx="880" cy="440" r="18" fill={running ? ledColor : "#e5e7eb"} stroke="#334155" strokeWidth="2" />
        <text x="880" y="490" textAnchor="middle" fontSize="11" fontWeight="700" fill="#334155">D1 · LED RGB</text>
        {[[380, "R", hw.r], [410, "G", hw.g], [440, "B", hw.b]].map(([y, label, high]) => (
          <g key={String(label)}>
            <path d={`M600 ${y} H680`} stroke={wire} strokeWidth="2" />
            <rect x="680" y={Number(y) - 6} width="50" height="12" fill="#fff" stroke="#334155" />
            <text x="705" y={Number(y) + 4} textAnchor="middle" fontSize="8" fill="#334155">220Ω</text>
            <path d={`M730 ${y} H800 V440 H862`} stroke={wire} strokeWidth="2" fill="none" />
            <text x="742" y={Number(y) - 4} fontSize="9" fill={wire}>{String(label)}</text>
            <P x={600} y={Number(y)} high={running ? Boolean(high) : null} />
          </g>
        ))}
      </g>
    </svg>
  );
}
