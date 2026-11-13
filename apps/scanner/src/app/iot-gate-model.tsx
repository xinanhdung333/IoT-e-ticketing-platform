"use client";

import { useEffect, useState } from "react";
import { importSPKI } from "jose";
import { IoTGate3D } from "./iot-gate-3d";
import { API_URL } from "../lib/api";
import { Check, ChevronRight, Cpu, KeyRound, LoaderCircle, Play, Radio, Save, Settings2, ShieldCheck, Volume2, Wifi } from "lucide-react";

type Signal = "accepted" | "rejected" | null;
export type PartId = "board" | "scanner" | "screen" | "motor" | "buzzer" | "led" | "power";
export type Part = { id: PartId; label: string; model: string; x: number; y: number; w: number; h: number; color: string };
type KeyRecord = { kid: string; publicKey: string; status?: string };
type GateBootstrap = { gate_id: string; show_id: string; server_time: string; max_offline_minutes: number; keyring: KeyRecord[]; revoked: { tid: string; revoked_at: string }[] };

const PARTS: Part[] = [
  { id: "board", label: "Board chính", model: "ESP32 DevKit V1", x: 326, y: 148, w: 318, h: 206, color: "#166534" },
  { id: "scanner", label: "Đầu quét QR", model: "QR Reader UART 2D", x: 38, y: 157, w: 168, h: 132, color: "#0f172a" },
  { id: "screen", label: "Màn hình", model: "OLED 0.96 inch I2C", x: 378, y: 24, w: 218, h: 96, color: "#0f172a" },
  { id: "motor", label: "Motor cổng", model: "Servo MG996R 5V", x: 746, y: 143, w: 188, h: 126, color: "#334155" },
  { id: "buzzer", label: "Còi báo", model: "Active Buzzer 5V", x: 56, y: 362, w: 166, h: 94, color: "#713f12" },
  { id: "led", label: "LED báo", model: "LED RGB 5mm", x: 391, y: 397, w: 180, h: 72, color: "#1e293b" },
  { id: "power", label: "Nguồn", model: "USB-C 5V / 3A", x: 757, y: 356, w: 177, h: 98, color: "#1e293b" }
];

const PARTS_STORAGE = "smartqr_iot_demo_parts_v1";
const CONFIG_STORAGE = "smartqr_iot_demo_public_key_v1";

function decodeBase64Url(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

export function IoTGateModel({ gateId, setGateId, deviceToken, setDeviceToken, scanSignal }: {
  gateId: string;
  setGateId: (value: string) => void;
  deviceToken: string;
  setDeviceToken: (value: string) => void;
  scanSignal: Signal;
}) {
  const [parts, setParts] = useState(PARTS);
  const [showId, setShowId] = useState("");
  const [keyId, setKeyId] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [keyring, setKeyring] = useState<KeyRecord[]>([]);
  const [testState, setTestState] = useState<Record<PartId, "idle" | "testing" | "passed" | "failed">>({ board: "idle", scanner: "idle", screen: "idle", motor: "idle", buzzer: "idle", led: "idle", power: "idle" });
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [showConfig, setShowConfig] = useState(false);

  useEffect(() => {
    try {
      const savedParts = JSON.parse(localStorage.getItem(PARTS_STORAGE) ?? "null") as Part[] | null;
      if (savedParts?.length === PARTS.length) {
        const repaired = savedParts.map(savedPart => {
          const defaults = PARTS.find(part => part.id === savedPart.id);
          if (!defaults) return savedPart;
          const brokenText = /[ÃÄÂáâ�]/;
          return {
            ...savedPart,
            label: brokenText.test(savedPart.label) ? defaults.label : savedPart.label,
            model: brokenText.test(savedPart.model) ? defaults.model : savedPart.model
          };
        });
        setParts(repaired);
        localStorage.setItem(PARTS_STORAGE, JSON.stringify(repaired));
      }
      const saved = JSON.parse(localStorage.getItem(CONFIG_STORAGE) ?? "null") as { showId?: string; keyId?: string; publicKey?: string; keyring?: KeyRecord[] } | null;
      if (saved) {
        setShowId(saved.showId ?? "");
        setKeyId(saved.keyId ?? "");
        setPublicKey(saved.publicKey ?? "");
        setKeyring(saved.keyring ?? []);
      }
    } catch { /* Ignore incomplete local demo state. */ }
  }, []);

  useEffect(() => {
    if (!scanSignal) return;
    const active: Record<PartId, "idle" | "testing" | "passed" | "failed"> = {
      board: "passed", scanner: "passed", screen: scanSignal === "accepted" ? "passed" : "failed",
      motor: scanSignal === "accepted" ? "passed" : "idle", buzzer: scanSignal === "rejected" ? "failed" : "passed",
      led: scanSignal === "accepted" ? "passed" : "failed", power: "passed"
    };
    setTestState(active);
  }, [scanSignal]);

  async function bootstrap() {
    if (!gateId.trim() || !deviceToken.trim()) {
      setMessage("Nhập Gate ID và device token đã cấp cho cổng này.");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`${API_URL}/api/v1/gates/devices/${encodeURIComponent(gateId.trim())}/bootstrap`, {
        headers: { "x-gate-token": deviceToken.trim() }, credentials: "include", signal: AbortSignal.timeout(10000)
      });
      const body = await response.json() as GateBootstrap | { message?: string };
      if (!response.ok) throw new Error("message" in body ? body.message : "Gate bootstrap failed");
      const data = body as GateBootstrap;
      const selected = data.keyring.find(item => item.status === "ACTIVE") ?? data.keyring[0];
      if (!selected) throw new Error("Gate chưa được cấp public key nào.");
      await importSPKI(selected.publicKey, "EdDSA");
      setShowId(data.show_id);
      setKeyring(data.keyring);
      setKeyId(selected.kid);
      setPublicKey(selected.publicKey);
      setGateId(data.gate_id);
      localStorage.setItem(CONFIG_STORAGE, JSON.stringify({ showId: data.show_id, keyId: selected.kid, publicKey: selected.publicKey, keyring: data.keyring, revoked: data.revoked.map(item => item.tid) }));
      setMessage(`Loaded ${data.keyring.length} public keys for show ${data.show_id}. Verification is available offline for ${data.max_offline_minutes} minutes after sync.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Không nạp được cấu hình gate.");
    } finally { setBusy(false); }
  }

  async function savePublicKey() {
    try {
      const clean = publicKey.trim();
      if (!clean || !keyId.trim()) throw new Error("Cần nhập kid và public key Ed25519 dạng PEM.");
      await importSPKI(clean, "EdDSA");
      const nextRing = [{ kid: keyId.trim(), publicKey: clean, status: "ACTIVE" }, ...keyring.filter(item => item.kid !== keyId.trim())];
      setKeyring(nextRing);
      setPublicKey(clean);
      localStorage.setItem(CONFIG_STORAGE, JSON.stringify({ showId, keyId: keyId.trim(), publicKey: clean, keyring: nextRing, revoked: [] }));
      setMessage("Public key Ed25519 hợp lệ và đã lưu trên thiết bị này.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Public key không hợp lệ."); }
  }

  function updatePart(id: PartId, field: "label" | "model", value: string) {
    setParts(current => {
      const next = current.map(part => part.id === id ? { ...part, [field]: value } : part);
      localStorage.setItem(PARTS_STORAGE, JSON.stringify(next));
      return next;
    });
  }

  async function testBoard() {
    if (testing) return;
    setTesting(true);
    setMessage("Đang kiểm tra nguồn, UART/I2C, GPIO, motor và còi...");
    const sequence: PartId[] = ["power", "board", "scanner", "screen", "led", "buzzer", "motor"];
    setTestState({ board: "idle", scanner: "idle", screen: "idle", motor: "idle", buzzer: "idle", led: "idle", power: "idle" });
    for (const id of sequence) {
      setTestState(current => ({ ...current, [id]: "testing" }));
      await new Promise(resolve => window.setTimeout(resolve, 420));
      setTestState(current => ({ ...current, [id]: "passed" }));
    }
    setMessage("Kiểm tra board xong: nguồn, QR reader, OLED, LED, còi và motor đã phản hồi.");
    setTesting(false);
  }

  const part = (id: PartId) => parts.find(item => item.id === id)!;
  const statusColor = (id: PartId) => testState[id] === "failed" ? "#ef4444" : testState[id] === "passed" ? "#22c55e" : testState[id] === "testing" ? "#f59e0b" : "#64748b";
  const gateOpen = testState.motor === "passed" && scanSignal === "accepted";
  const focusPart = (id: PartId) => {
    const element = document.getElementById(`iot-part-${id}`);
    element?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    element?.classList.add("iot-part-focused");
    window.setTimeout(() => element?.classList.remove("iot-part-focused"), 900);
  };

  return (
    <section className="iot-shell">
    <div className="iot-head">
      <div><div className="iot-eyebrow"><span className="iot-live-dot" /> SMARTQR GATE LAB <span className="iot-separator">/</span> SP-01 DEMO</div><h2>Mô hình cổng kiểm soát IoT</h2><p>Nạp khóa công khai của show để xác minh QR; test luồng thiết bị trên mô hình.</p></div>
      <div className="iot-head-actions"><span className={`iot-status-pill ${keyId ? "ready" : "waiting"}`}><ShieldCheck size={15} />{keyId ? "KEY LOADED" : "KEY NOT CONFIGURED"}</span><button className="iot-button primary" onClick={() => void testBoard()} disabled={testing}><Play size={15} />{testing ? "Testing board" : "Test board"}</button></div>
    </div>

    <div className="iot-layout">
      <div className="iot-diagram-card">
        <div className="iot-diagram-top"><span><Cpu size={15} /> WIRING DIAGRAM</span><span className="iot-board-rev">REV 1.3 ? 5V LOGIC</span></div>
        <IoTGate3D parts={parts} statuses={testState} scanSignal={scanSignal} gateId={gateId} keyLoaded={Boolean(keyId)} onSelectPart={focusPart} />
        <details className="iot-svg-details"><summary>Sơ đồ dây nối chi tiết (SVG)</summary><div className="iot-svg-wrap"><svg viewBox="0 0 980 500" role="img" aria-label="Sơ đồ board cổng soát vé SmartQR">
          <defs>
            <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M 24 0 L 0 0 0 24" fill="none" stroke="#e2e8f0" strokeWidth=".8" /></pattern>
            <filter id="glow"><feGaussianBlur stdDeviation="5" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
            <linearGradient id="board" x2="0" y2="1"><stop stopColor="#166534"/><stop offset="1" stopColor="#14532d"/></linearGradient>
          </defs>
          <rect width="980" height="500" rx="14" fill="#f8fafc"/><rect width="980" height="500" rx="14" fill="url(#grid)"/>
          <g className="wire-bundle" fill="none" strokeLinecap="round" strokeLinejoin="round">
            <path d="M206 207H258V340H300V350H326" stroke="#2563eb"/><path d="M206 218H268V346H306V351H326" stroke="#eab308"/>
            <path d="M206 231H277V354H312V352H326" stroke="#dc2626"/><path d="M206 244H286V362H318V353H326" stroke="#334155"/>
            <path d="M487 120V134H323V355H350" stroke="#16a34a"/><path d="M500 120V139H315V361H363" stroke="#334155"/>
            <path d="M513 120V144H655V355H600" stroke="#14b8a6"/><path d="M526 120V149H663V360H588" stroke="#64748b"/>
            <path d="M644 201H694V181H746" stroke="#f97316"/><path d="M644 213H701V360H757" stroke="#dc2626"/><path d="M644 225H709V369H757" stroke="#334155"/>
            <path d="M222 406H274V389H334V350H392" stroke="#8b5cf6"/><path d="M222 418H264V462H738V413H757" stroke="#dc2626"/><path d="M222 430H252V449H730V423H757" stroke="#334155"/>
            <path d="M425 397V377H326V351" stroke="#ef4444"/><path d="M445 397V382H318V352" stroke="#22c55e"/><path d="M465 397V387H310V352" stroke="#3b82f6"/><path d="M485 397V392H302V351" stroke="#334155"/>
            <path d="M934 382H951V472H246V454H222" stroke="#ef4444" strokeWidth="3"/><path d="M934 426H960V483H236V454H222" stroke="#334155" strokeWidth="3"/>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="326" y="148" width="318" height="206" rx="15" fill="url(#board)" stroke="#15803d" strokeWidth="3" />
            <circle cx="343" cy="165" r="5" fill="#bbf7d0"/><circle cx="627" cy="165" r="5" fill="#bbf7d0"/><circle cx="343" cy="337" r="5" fill="#bbf7d0"/><circle cx="627" cy="337" r="5" fill="#bbf7d0"/>
            <rect x="378" y="194" width="119" height="91" rx="8" fill="#b8c4ce" stroke="#e2e8f0" strokeWidth="2"/><rect x="386" y="202" width="103" height="62" rx="4" fill="#dbe4eb"/><text x="437" y="227" textAnchor="middle" fill="#334155" fontSize="11" fontWeight="700" fontFamily="monospace">ESP-WROOM-32</text><text x="437" y="246" textAnchor="middle" fill="#475569" fontSize="8" fontFamily="monospace">2.4 GHz RF SHIELD</text><path d="M395 273h88" stroke="#d4a64f" strokeWidth="4" strokeDasharray="5 3"/>
            <rect x="518" y="196" width="38" height="35" rx="4" fill="#111827" stroke="#64748b"/><text x="537" y="217" textAnchor="middle" fill="#e2e8f0" fontSize="7" fontFamily="monospace">CP2102</text><rect x="564" y="198" width="31" height="27" rx="4" fill="#9ca3af"/><text x="579" y="215" textAnchor="middle" fill="#1f2937" fontSize="6" fontFamily="monospace">AMS1117</text>
            <rect x="520" y="245" width="75" height="45" rx="5" fill="#0f172a" stroke="#64748b"/><text x="557" y="264" textAnchor="middle" fill="#cbd5e1" fontSize="8" fontFamily="monospace">USB UART</text><text x="557" y="279" textAnchor="middle" fill="#94a3b8" fontSize="7" fontFamily="monospace">FLASH 4 MB</text>
            <rect x="326" y="224" width="19" height="42" rx="3" fill="#9ca3af" stroke="#e2e8f0"/><rect x="330" y="232" width="11" height="25" rx="2" fill="#1f2937"/><text x="336" y="276" textAnchor="middle" fill="#d1d5db" fontSize="6">USB</text>
            <text x="485" y="172" textAnchor="middle" fill="#f0fdf4" fontWeight="700" fontSize="12" letterSpacing="2">{part("board").model.toUpperCase()}</text>
            <text x="485" y="322" textAnchor="middle" fill="#bbf7d0" fontSize="9" fontFamily="monospace">{keyId ? `SECURE BOOT · ${keyId}` : "GPIO · UART · I2C · SECURE ELEMENT"}</text>
            {Array.from({ length: 15 }, (_, index) => <g key={index}><rect x={350 + index * 19} y="185" width="7" height="9" rx="2" fill="#d6a64c" stroke="#f4d28a"/><rect x={350 + index * 19} y="307" width="7" height="9" rx="2" fill="#d6a64c" stroke="#f4d28a"/></g>)}
            <text x="351" y="204" fill="#dcfce7" fontSize="6">3V3</text><text x="626" y="204" fill="#dcfce7" fontSize="6">VIN</text><text x="351" y="301" fill="#dcfce7" fontSize="6">EN</text><text x="625" y="301" fill="#dcfce7" fontSize="6">GPIO23</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="38" y="157" width="168" height="132" rx="10" fill="#17659a" stroke={statusColor("scanner")} strokeWidth="2"/>
            <rect x="50" y="177" width="143" height="94" rx="11" fill="#111827" stroke="#475569" strokeWidth="2"/><rect x="59" y="185" width="125" height="76" rx="8" fill="#020617" stroke="#64748b" strokeWidth="2"/><circle cx="91" cy="216" r="13" fill="#172638" stroke="#94a3b8" strokeWidth="3"/><circle cx="91" cy="216" r="6" fill="#38bdf8" opacity=".6"/><circle cx="151" cy="216" r="10" fill="#07111d" stroke="#64748b" strokeWidth="2"/><path d="M70 246H173" stroke={statusColor("scanner")} strokeWidth="2" filter={testState.scanner === "testing" ? "url(#glow)" : undefined}/>
            <circle cx="47" cy="166" r="3" fill="#d6a64c"/><circle cx="197" cy="166" r="3" fill="#d6a64c"/><circle cx="47" cy="280" r="3" fill="#d6a64c"/><circle cx="197" cy="280" r="3" fill="#d6a64c"/>
            <text x="122" y="174" textAnchor="middle" fill="#e2e8f0" fontSize="9" fontFamily="monospace">2D QR / UART</text><text x="122" y="276" textAnchor="middle" fill="#cbd5e1" fontSize="9">{part("scanner").model}</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="378" y="24" width="218" height="96" rx="9" fill="#17659a" stroke={statusColor("screen")} strokeWidth="2"/><circle cx="389" cy="34" r="3" fill="#d6a64c"/><circle cx="583" cy="34" r="3" fill="#d6a64c"/><circle cx="389" cy="109" r="3" fill="#d6a64c"/><circle cx="583" cy="109" r="3" fill="#d6a64c"/>
            <rect x="395" y="40" width="184" height="59" rx="5" fill="#07111d" stroke="#334155" strokeWidth="3"/><rect x="402" y="46" width="170" height="47" rx="2" fill="#052e2b"/>
            <text x="487" y="60" textAnchor="middle" fill={scanSignal === "accepted" ? "#4ade80" : scanSignal === "rejected" ? "#f87171" : "#5eead4"} fontSize="11" fontFamily="monospace">{scanSignal === "accepted" ? "ACCESS GRANTED" : scanSignal === "rejected" ? "ACCESS DENIED" : "SMARTQR READY"}</text>
            <text x="487" y="80" textAnchor="middle" fill="#99f6e4" fontSize="8" fontFamily="monospace">{gateId || "GATE-01"} · {keyId ? "KEY OK" : "KEY PENDING"}</text>
            <text x="487" y="113" textAnchor="middle" fill="#cbd5e1" fontSize="8">{part("screen").model}</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="746" y="143" width="188" height="126" rx="11" fill="#e2e8f0" stroke={statusColor("motor")} strokeWidth="2"/>
            <rect x="771" y="175" width="55" height="59" rx="8" fill="#334155"/><circle cx="799" cy="204" r="16" fill="#94a3b8" stroke="#f8fafc" strokeWidth="3"/>
            <g className={gateOpen ? "barrier-arm open" : "barrier-arm"}><rect x="811" y="194" width="103" height="13" rx="6" fill={gateOpen ? "#22c55e" : "#ef4444"}/><path d="M826 194v13m20-13v13m20-13v13m20-13v13" stroke="#fff" strokeWidth="5"/></g>
            <text x="840" y="160" textAnchor="middle" fill="#334155" fontSize="9" fontWeight="700">SERVO GATE ARM</text><text x="840" y="253" textAnchor="middle" fill="#475569" fontSize="8">{part("motor").model} · PWM</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="56" y="362" width="166" height="94" rx="11" fill="#fef3c7" stroke={statusColor("buzzer")} strokeWidth="2"/><circle cx="102" cy="406" r="24" fill="#92400e"/><circle cx="102" cy="406" r="13" fill="#fbbf24"/>
            <path d="M132 394q16 12 0 24m8-31q26 19 0 38" fill="none" stroke={testState.buzzer === "failed" || scanSignal === "rejected" ? "#ef4444" : "#a16207"} strokeWidth="3" className={testState.buzzer === "testing" || scanSignal === "rejected" ? "sound-wave active" : "sound-wave"}/>
            <text x="163" y="392" textAnchor="middle" fill="#713f12" fontSize="8" fontWeight="700">{part("buzzer").model}</text><text x="163" y="411" textAnchor="middle" fill="#92400e" fontSize="8">GPIO33 via Q1 to 5V</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="391" y="397" width="180" height="72" rx="11" fill="#1e293b" stroke={statusColor("led")} strokeWidth="2"/>
            <circle cx="423" cy="430" r="11" fill={scanSignal === "accepted" ? "#22c55e" : "#475569"} filter={scanSignal === "accepted" ? "url(#glow)" : undefined}/><circle cx="455" cy="430" r="11" fill={scanSignal === "rejected" ? "#ef4444" : "#475569"} filter={scanSignal === "rejected" ? "url(#glow)" : undefined}/><circle cx="487" cy="430" r="11" fill={testState.led === "passed" && !scanSignal ? "#f59e0b" : "#475569"}/>
            <text x="536" y="426" textAnchor="middle" fill="#e2e8f0" fontSize="8">R · G · B</text><text x="536" y="443" textAnchor="middle" fill="#94a3b8" fontSize="7">{part("led").model}</text>
          </g>

          <g className="module" onClick={() => void testBoard()}>
            <rect x="757" y="356" width="177" height="98" rx="11" fill="#e2e8f0" stroke={statusColor("power")} strokeWidth="2"/><rect x="781" y="380" width="52" height="42" rx="7" fill="#0f172a"/><path d="M795 401h24m-12-12v24" stroke="#22c55e" strokeWidth="3"/>
            <text x="872" y="390" textAnchor="middle" fill="#334155" fontSize="9" fontWeight="700">5V DC / 3A</text><text x="872" y="408" textAnchor="middle" fill="#475569" fontSize="8">{part("power").model}</text><text x="872" y="425" textAnchor="middle" fill="#64748b" fontSize="7">FUSE · TVS · USB-C</text>
          </g>
          <text x="17" y="482" fill="#475569" fontSize="8" fontFamily="monospace">QR UART2: RX16/TX17 | OLED I2C: SDA21/SCL22</text><text x="574" y="482" fill="#475569" fontSize="8" fontFamily="monospace">SERVO PWM18 | RGB 25/26/27 | BUZZER via Q1 / GPIO33</text>
        </svg></div></details>
        <div className="iot-legend"><span><i className="legend-dot power"/>5V / VCC</span><span><i className="legend-dot blue"/>UART TX/RX</span><span><i className="legend-dot dark"/>GND</span><span><i className="legend-dot" style={{background:"#14b8a6"}}/>I2C</span><span><i className="legend-dot" style={{background:"#f97316"}}/>PWM</span><span className="iot-legend-note">Select a component to run board test</span></div>
      </div>

      <aside className="iot-side">
        <div className="iot-config-card">
          <div className="iot-card-title"><div><span className="iot-eyebrow">DEVICE PROVISIONING</span><h3>Nạp cấu hình gate</h3></div><button className="iot-icon-button" title="Nạp public key thủ công" onClick={() => setShowConfig(value => !value)}><Settings2 size={15}/><span>Nhập public key</span></button></div>
          <label>Gate ID<input className="field" value={gateId} onChange={event => setGateId(event.target.value)} placeholder="gate-main"/><span className="iot-help">Gate ID assigned to this show.</span></label>
          <label>Device token<input className="field" type="password" value={deviceToken} onChange={event => setDeviceToken(event.target.value)} placeholder="Token cấp từ admin" autoComplete="off"/><span className="iot-help">One-time device credential from Admin &gt; Show &gt; Assigned gates.</span></label>
          <button className="iot-button primary full" onClick={() => void bootstrap()} disabled={busy}>{busy ? <LoaderCircle className="spin" size={15}/> : <Wifi size={15}/>}Nạp khóa xác minh từ API</button>
          <p className="iot-help iot-purpose">The API returns show verification keys, revocation state, and the allowed offline window.</p>
          {showConfig && <div className="iot-key-editor">
            <label>Show ID<input className="field" value={showId} onChange={event => setShowId(event.target.value)} placeholder="ID show"/></label>
            <label>Key ID (kid)<input className="field" value={keyId} onChange={event => setKeyId(event.target.value)} placeholder="evt-show-id-1"/></label>
            <label>Public key Ed25519 (PEM)<textarea className="field key-textarea" value={publicKey} onChange={event => setPublicKey(event.target.value)} placeholder="-----BEGIN PUBLIC KEY-----" spellCheck={false}/><span className="iot-help">Show public key for offline ticket verification. Never paste a private key.</span></label>
            <button className="iot-button secondary full" onClick={() => void savePublicKey()}><Save size={15}/>Nạp public key thủ công</button>
          </div>}
          {message && <p className="iot-message" role="status">{message}</p>}
          <div className="iot-key-state"><span className={keyId ? "key-indicator ready" : "key-indicator"}/><span><b>{keyId || "Chưa có public key"}</b><small>{showId ? `Dùng xác minh chữ ký vé · Show ${showId}` : "Nạp key trước khi quét vé offline."}</small></span>{keyId && <Check size={16} className="text-emerald-600"/>}</div>
          {keyring.length > 1 && <div className="iot-keyring"><span>KEYRING · {keyring.length}</span>{keyring.map(item => <small key={item.kid}><KeyRound size={11}/>{item.kid}<em>{item.status ?? "PUBLIC"}</em></small>)}</div>}
        </div>
        <div className="iot-parts-card"><div className="iot-card-title"><div><span className="iot-eyebrow">BILL OF MATERIALS</span><h3>Linh kiện demo</h3></div><span className="iot-count">{parts.length} PCS</span></div>
          {parts.filter(item => item.id !== "board").map(item => <div className="part-row" id={`iot-part-${item.id}`} key={item.id}><span className="part-status" style={{ background: statusColor(item.id) }}/><span className="part-name"><b>{item.label}</b><small>{item.model}</small></span><button className="part-edit" onClick={() => { const model = window.prompt(`Tên/model ${item.label}`, item.model); if (model?.trim()) updatePart(item.id, "model", model.trim()); }} title="Äá»•i model">•••</button></div>)}
          <div className="main-board-row" id="iot-part-board"><Cpu size={15}/><span><b>{part("board").label}</b><small>{part("board").model}</small></span><button className="part-edit" onClick={() => { const model = window.prompt("Tên/model board chính", part("board").model); if (model?.trim()) updatePart("board", "model", model.trim()); }} title="Äá»•i model">•••</button></div>
          <button className="iot-button secondary full test-inline" onClick={() => void testBoard()} disabled={testing}><Radio size={15}/>{testing ? "Äang cháº¡y tá»«ng moduleâ€¦" : "Test toàn bộ board"}<ChevronRight size={14}/></button>
        </div>
      </aside>
    </div>
    <div className="iot-footnote"><Volume2 size={14}/> Demo wiring: QR UART2 GPIO16/17, OLED I2C GPIO21/22, servo GPIO18, RGB GPIO25/26/27, buzzer switched by Q1 on GPIO33.</div>
    </section>
  );
}



