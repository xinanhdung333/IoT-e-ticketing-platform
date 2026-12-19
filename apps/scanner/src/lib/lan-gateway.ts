// Client for the SmartQR Laptop Gateway (apps/local-gateway).
// In the real setup each ESP32 gate makes exactly this call over the ESP32 Wi-Fi LAN.
export type LanConfig = { enabled: boolean; url: string; gateId: string; gateKey: string; adminKey: string };
export type LanScanResult = {
  valid: boolean;
  code: string;
  message: string;
  oled?: string[];
  tid?: string | null;
  tier?: string | null;
  buyer_name?: string | null;
  gate_id?: string;
  ms?: number;
  via?: "lan-gateway";
};
export type LanHealth = { status: string; server_online: boolean; mode: string; show_id: string | null; show_name?: string | null; ready: boolean; tickets_total: number; tickets_used: number; pending_sync: number };

const STORAGE = "smartqr_lan_gateway_v1";
export const DEFAULT_LAN: LanConfig = { enabled: false, url: "http://localhost:2411", gateId: "gate-1", gateKey: "", adminKey: "" };

export function loadLanConfig(): LanConfig {
  try { return { ...DEFAULT_LAN, ...(JSON.parse(window.localStorage.getItem(STORAGE) ?? "{}") as Partial<LanConfig>) }; }
  catch { return DEFAULT_LAN; }
}

export function saveLanConfig(config: LanConfig) {
  try { window.localStorage.setItem(STORAGE, JSON.stringify(config)); } catch { /* storage may be blocked */ }
}

const base = (config: LanConfig) => config.url.trim().replace(/\/$/, "");

export async function scanViaGateway(config: LanConfig, qr: string): Promise<LanScanResult> {
  let response: Response;
  try {
    response = await fetch(`${base(config)}/api/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(config.gateKey ? { "X-Gate-Key": config.gateKey } : {}), ...(config.adminKey && !config.gateKey ? { "X-Admin-Key": config.adminKey } : {}) },
      body: JSON.stringify({ gate_id: config.gateId, qr: qr.trim() }),
      signal: AbortSignal.timeout(3000)
    });
  } catch {
    // On a real gate this is the yellow LED: the LAN or the laptop is down.
    return { valid: false, code: "gateway_unreachable", message: `Không kết nối được Laptop Gateway tại ${base(config)}`, oled: ["MAT KET NOI", "GATEWAY"], via: "lan-gateway" };
  }
  const body = await response.json().catch(() => ({ valid: false, code: "bad_response", message: "Gateway trả dữ liệu lỗi" })) as LanScanResult;
  return { ...body, via: "lan-gateway" };
}

export async function gatewayHealth(config: LanConfig): Promise<LanHealth | null> {
  try {
    const response = await fetch(`${base(config)}/api/health?gate_id=${encodeURIComponent(config.gateId)}`, { headers: config.gateKey ? { "X-Gate-Key": config.gateKey } : {}, signal: AbortSignal.timeout(2000) });
    return response.ok ? await response.json() as LanHealth : null;
  } catch { return null; }
}

export async function demoTickets(config: LanConfig): Promise<{ tid: string; buyer_name: string; tier: string; qr: string; used: boolean }[]> {
  const response = await fetch(`${base(config)}/api/demo/tickets`, { headers: { "X-Admin-Key": config.adminKey }, signal: AbortSignal.timeout(3000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { message?: string }).message ?? "Không lấy được vé demo");
  return body as { tid: string; buyer_name: string; tier: string; qr: string; used: boolean }[];
}
