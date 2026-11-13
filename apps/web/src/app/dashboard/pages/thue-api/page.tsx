"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity, ArrowRight, Check, Clock3, Copy, Cpu, CreditCard, LayoutGrid, Minus, Play, Settings2, ShieldAlert, Smartphone, Sparkles, Zap } from "lucide-react";
import { money } from "@/lib/api";
import { compareRows, hardwarePlan, plans, PlanKey } from "./plans";

const premium = [
  { icon: Smartphone, title: "Smart Pass", text: "QR đổi mỗi 30 giây, chụp màn hình không dùng được. Bảo vệ thấy ảnh + tên chủ thẻ. Trang thẻ riêng, không cần app." },
  { icon: LayoutGrid, title: "Luật ra vào", text: "Khu vực, giờ mở cửa, phải quét ra mới vào lại, giới hạn sức chứa." },
  { icon: Clock3, title: "Mọi loại vé", text: "Vé 1 lần, mã giảm giá, vé theo giờ tính từ lúc vào, vé tháng gia hạn giữ nguyên link." },
  { icon: Activity, title: "Vận hành trực tiếp", text: "Số người từng khu, lượt vào/ra mỗi phút, cổng bận, widget nhúng cho khách xem." },
  { icon: ShieldAlert, title: "Chống gian lận", text: "Chấm điểm rủi ro mỗi lượt quét; tự chặn hoặc cảnh báo theo ngưỡng bạn đặt." }
];

const steps = [
  ["Chọn gói", "Starter hoặc Business, chọn thời hạn."],
  ["Cấu hình", "Tên tổ chức, website, webhook, quyền của key."],
  ["Thanh toán", "PayOS hoặc MoMo, xong là cấp API key."],
  ["Tích hợp", "Tạo mã, quét tại cổng; sửa cấu hình bất cứ lúc nào."]
];

export default function ApiPricingPage() {
  const [testKey, setTestKey] = useState("");
  const [resourceType, setResourceType] = useState("iot_device");
  const [resourceId, setResourceId] = useState("door-001-session");
  const [explorerResult, setExplorerResult] = useState("");
  const [sdkTab, setSdkTab] = useState<keyof typeof sdkSamples>("node");

  async function runExplorer() {
    setExplorerResult("Đang gọi API...");
    try {
      const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000"}/api/v1/qr-codes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-KEY": testKey, "X-API-Explorer": "true", "Idempotency-Key": `explorer-${Date.now()}` },
        body: JSON.stringify({ resource_type: resourceType, resource_id: resourceId, ttl_seconds: 3600, metadata: { source: "api-explorer", use_case: "iot" }, allowed_gate_ids: ["gate-main"] })
      });
      const text = await response.text();
      let result: unknown = text;
      try { result = text ? JSON.parse(text) : null; } catch { /* keep text */ }
      setExplorerResult(JSON.stringify(result, null, 2));
    } catch (error) {
      setExplorerResult(error instanceof Error ? error.message : "Explorer failed");
    }
  }

  return (
    <main className="shell !w-[calc(100%-32px)] !max-w-[1200px] min-w-0 py-8 md:py-10">
      <section className="text-center">
        <p className="text-sm font-medium text-zinc-500">SmartQR API v1</p>
        <h1 className="mx-auto mt-2 max-w-3xl text-3xl font-semibold tracking-tight md:text-4xl">Vé QR và kiểm soát ra vào cho mọi website, app, phần cứng</h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-zinc-600">Không chỉ tạo mã: thẻ chống chụp màn hình, khu vực và giờ mở cửa, đếm người trực tiếp, chống gian lận. Chọn gói, cấu hình và thanh toán trong 3 bước.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <a href="#bang-gia" className="btn btn-primary text-sm">Xem bảng giá</a>
          <Link href="/dashboard/api-rental" className="btn btn-secondary text-sm"><Settings2 size={15} />Quản lý gói đã mua</Link>
        </div>
      </section>

      <section id="bang-gia" className="mx-auto mt-10 grid max-w-6xl gap-4 md:grid-cols-2 lg:grid-cols-3">
        {(Object.entries(plans) as Array<[PlanKey, (typeof plans)[PlanKey]]>).map(([key, plan]) => {
          const featured = key === "business";
          return (
            <article key={key} className={`relative flex flex-col rounded-2xl border p-6 ${featured ? "border-zinc-900 bg-zinc-900 text-white shadow-xl" : "border-zinc-200 bg-white"}`}>
              {featured && <span className="absolute -top-3 right-6 rounded-full bg-amber-400 px-3 py-1 text-[11px] font-bold text-zinc-950">Phổ biến cho sự kiện</span>}
              <h2 className={`text-sm font-semibold uppercase tracking-widest ${featured ? "text-zinc-300" : "text-zinc-500"}`}>{plan.label}</h2>
              <p className="mt-3 flex items-baseline gap-1"><span className="text-4xl font-black tracking-tight">{money(plan.price)}</span><span className={featured ? "text-zinc-400" : "text-zinc-500"}>/tháng</span></p>
              <p className={`mt-2 text-sm ${featured ? "text-zinc-300" : "text-zinc-600"}`}>{plan.tagline}</p>
              <ul className="mt-5 grid gap-2.5 text-sm">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex gap-2"><Check size={16} className={`mt-0.5 shrink-0 ${featured ? "text-amber-300" : "text-emerald-600"}`} />{feature}</li>
                ))}
              </ul>
              <Link href={`/dashboard/pages/thue-api/dang-ky?plan=${key}`} className={`btn mt-6 h-11 justify-center text-sm font-semibold ${featured ? "bg-white text-zinc-900 hover:bg-zinc-100" : "btn-primary"}`}>
                Mua gói {plan.label}<ArrowRight size={16} />
              </Link>
            </article>
          );
        })}
        {/* API + hardware bundle: Business plan + gates shipped (Gate Kit). */}
        <article className="relative flex flex-col rounded-2xl border-2 border-dashed border-zinc-300 bg-zinc-50 p-6">
          <span className="absolute -top-3 right-6 rounded-full bg-emerald-500 px-3 py-1 text-[11px] font-bold text-white">Mới · kèm phần cứng</span>
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-widest text-zinc-500"><Cpu size={15} />{hardwarePlan.label}</h2>
          <p className="mt-3 flex flex-wrap items-baseline gap-1"><span className="text-sm text-zinc-500">Từ</span><span className="text-4xl font-black tracking-tight">{money(hardwarePlan.unitPrice)}</span></p>
          <p className="text-xs text-zinc-500">{hardwarePlan.priceNote}</p>
          <p className="mt-2 text-sm text-zinc-600">{hardwarePlan.tagline}</p>
          <ul className="mt-5 grid gap-2.5 text-sm">
            {hardwarePlan.features.map((feature) => (
              <li key={feature} className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0 text-emerald-600" />{feature}</li>
            ))}
          </ul>
          <div className="mt-6 grid gap-2">
            <Link href="/dashboard/pages/thue-api/dang-ky?plan=gatekit" className="btn btn-primary h-11 justify-center text-sm font-semibold">Mua Gate Kit<ArrowRight size={16} /></Link>
            <Link href="/dashboard/pages/linh-kien" className="btn btn-secondary h-10 justify-center bg-white text-sm">Xem linh kiện trong bộ</Link>
          </div>
        </article>
      </section>
      <p className="mt-4 text-center text-xs text-zinc-500">Cần nhiều hơn 30.000 mã/tháng? Liên hệ để có gói doanh nghiệp.</p>

      <section className="mt-12">
        <h2 className="text-center text-xl font-semibold tracking-tight">Có sẵn trong mọi gói</h2>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {premium.map((item) => (
            <div key={item.title} className="panel p-4">
              <span className="grid size-9 place-items-center rounded-lg bg-zinc-900 text-white"><item.icon size={17} /></span>
              <h3 className="mt-3 text-sm font-semibold">{item.title}</h3>
              <p className="mt-1 text-xs leading-5 text-zinc-600">{item.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto mt-12 max-w-4xl">
        <h2 className="text-center text-xl font-semibold tracking-tight">So sánh gói</h2>
        <div className="panel mt-5 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
              <tr><th className="p-3 font-medium">Tính năng</th><th className="p-3 text-center font-medium">Starter</th><th className="p-3 text-center font-medium">Business</th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {compareRows.map(([label, a, b]) => (
                <tr key={label}>
                  <td className="p-3 text-zinc-700">{label}</td>
                  {[a, b].map((value, i) => (
                    <td key={i} className="p-3 text-center">
                      {value === true ? <Check size={16} className="mx-auto text-emerald-600" aria-label="Có" /> : value === false ? <Minus size={16} className="mx-auto text-zinc-300" aria-label="Không" /> : <span className="font-medium">{value}</span>}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="bg-zinc-50">
                <td className="p-3" />
                {(Object.keys(plans) as PlanKey[]).map((key) => (
                  <td key={key} className="p-3 text-center"><Link href={`/dashboard/pages/thue-api/dang-ky?plan=${key}`} className="btn btn-secondary h-9 bg-white text-xs">Mua {plans[key].label}</Link></td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-12">
        <h2 className="text-center text-xl font-semibold tracking-tight">Bắt đầu trong 4 bước</h2>
        <ol className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map(([title, text], i) => (
            <li key={title} className="panel p-4">
              <span className="grid size-7 place-items-center rounded-full bg-zinc-900 text-xs font-semibold text-white">{i + 1}</span>
              <h3 className="mt-3 text-sm font-semibold">{title}</h3>
              <p className="mt-1 text-xs leading-5 text-zinc-600">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-12">
        <div className="flex items-center gap-2"><Sparkles size={18} /><h2 className="text-xl font-semibold tracking-tight">Dùng thử cho lập trình viên</h2></div>
        <div className="mt-5 grid items-start gap-6 lg:grid-cols-2">
          <div className="panel grid gap-4 p-5">
            <div className="flex items-center justify-between">
              <div><h3 className="font-semibold">API Explorer</h3><p className="mt-1 text-sm text-zinc-600">Chỉ nhận key <code>sk_test_...</code>, không trừ quota thật.</p></div>
              <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-600">Test</span>
            </div>
            <label className="grid gap-2 text-sm font-medium">Test API key<input className="field" value={testKey} onChange={(event) => setTestKey(event.target.value)} placeholder="sk_test_..." /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-2 text-sm font-medium">resource_type<input className="field" value={resourceType} onChange={(event) => setResourceType(event.target.value)} /></label>
              <label className="grid gap-2 text-sm font-medium">resource_id<input className="field" value={resourceId} onChange={(event) => setResourceId(event.target.value)} /></label>
            </div>
            <button className="btn btn-primary" onClick={() => void runExplorer()} disabled={!testKey.trim()}><Play size={16} /> Gửi thử</button>
            <pre className="min-h-[160px] overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-4 text-xs leading-6 text-zinc-100">{explorerResult || "Response sẽ hiện ở đây."}</pre>
          </div>
          <div className="grid gap-6">
            <QuickStartCard />
            <div className="panel flex items-center justify-between gap-3 p-5 text-sm">
              <div className="flex items-center gap-3"><CreditCard size={18} /><span>Đã mua gói? Sửa tên, website, webhook hoặc thanh toán đơn đang chờ.</span></div>
              <Link href="/dashboard/api-rental" className="btn btn-secondary shrink-0 text-xs">Quản lý</Link>
            </div>
          </div>
        </div>
        <div className="mt-6"><SdkGuide activeTab={sdkTab} onTabChange={setSdkTab} /></div>
      </section>
    </main>
  );
}

function QuickStartCard() {
  return (
    <section className="panel p-5">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-white">
          <Zap size={16} />
        </div>
        <div>
          <h2 className="font-semibold">Sau khi tạo thuê bao</h2>
          <p className="mt-1 text-xs text-zinc-500">3 bước để bắt đầu check-in</p>
        </div>
      </div>
      <div className="mt-4 grid gap-3">
        {[
          ["01", "Lưu API key", "Raw key chỉ hiển thị một lần sau khi thanh toán."],
          ["02", "Tạo QR", "Gọi POST /api/v1/qr-codes từ backend của bạn."],
          ["03", "Verify tại cổng", "Gửi mã tới POST /api/v1/tickets/verify; server kiểm tra chữ ký Ed25519 và số lượt dùng."]
        ].map(([number, title, description]) => (
          <div key={number} className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-[10px] font-semibold text-white">{number}</span>
            <div>
              <p className="text-sm font-medium">{title}</p>
              <p className="mt-0.5 text-xs leading-5 text-zinc-500">{description}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const nodeSample = `import { SmartQrClient } from "@smartqr/sdk";

const smartqr = new SmartQrClient({
  apiKey: process.env.SMARTQR_API_KEY,
  signingSecret: process.env.SMARTQR_SIGNING_SECRET
});

const qr = await smartqr.createQrCode({
  resource_type: "iot_device",
  resource_id: "door-001-session",
  metadata: { tenant: "gym-abc", plan: "gold" },
  allowed_gate_ids: ["gate-main"],
  ttl_seconds: 3600
}, { idempotencyKey: "session-door-001" });

const decision = await smartqr.verifyTicket({
  ticket_code: qr.ticket_code,
  gate_id: "gate-main"
});`;

const sdkSamples = {
  node: {
    label: "Node.js",
    package: "npm install @smartqr/sdk",
    code: nodeSample
  },
  python: {
    label: "Python",
    package: "pip install requests",
    code: `import os
from smartqr_client import SmartQrClient

client = SmartQrClient(
    os.environ["SMARTQR_API_KEY"],
    "http://localhost:4000"
)

qr = client.create_qr(
    "iot_device",
    "door-001-session",
    ttl_seconds=3600
)
print(qr["ticket_code"])`
  },
  php: {
    label: "PHP",
    package: "require './packages/sdk-php/SmartQrClient.php';",
    code: `<?php
require './SmartQrClient.php';

$client = new SmartQrClient(
    getenv('SMARTQR_API_KEY'),
    'http://localhost:4000'
);

$qr = $client->createQrCode([
    'resource_type' => 'iot_device',
    'resource_id' => 'door-001-session',
    'ttl_seconds' => 3600,
]);
echo $qr['ticket_code'];`
  },
  curl: {
    label: "cURL",
    package: "Không cần cài package",
    code: `curl -X POST http://localhost:4000/api/v1/qr-codes \\
  -H "Content-Type: application/json" \\
  -H "X-API-KEY: $SMARTQR_API_KEY" \\
  -H "Idempotency-Key: door-001-session" \\
  -d '{
    "resource_type": "iot_device",
    "resource_id": "door-001-session",
    "ttl_seconds": 3600
  }'`
  },
  fetch: {
    label: "JavaScript Fetch",
    package: "Web API tích hợp sẵn",
    code: `const response = await fetch(
  "http://localhost:4000/api/v1/qr-codes",
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY": process.env.SMARTQR_API_KEY,
      "Idempotency-Key": "door-001-session"
    },
    body: JSON.stringify({
      resource_type: "iot_device",
      resource_id: "door-001-session",
      ttl_seconds: 3600
    })
  }
);
const qr = await response.json();`
  }
} as const;

function SdkGuide({
  activeTab,
  onTabChange
}: {
  activeTab: keyof typeof sdkSamples;
  onTabChange: (tab: keyof typeof sdkSamples) => void;
}) {
  const sample = sdkSamples[activeTab];

  return (
    <section className="panel p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">SDK & ví dụ tích hợp</h2>
          <p className="mt-1 text-sm text-zinc-600">Chọn ngôn ngữ phù hợp với backend hoặc hệ thống IoT của bạn.</p>
        </div>
        <Link className="text-sm font-medium text-zinc-900 underline" href="/dashboard/api-keys">Quản lý API key</Link>
      </div>
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="SDK SmartQR">
        {(Object.keys(sdkSamples) as Array<keyof typeof sdkSamples>).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            className={`rounded-lg border px-3 py-2 text-xs font-medium transition ${activeTab === tab ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400"}`}
            onClick={() => onTabChange(tab)}
          >
            {sdkSamples[tab].label}
          </button>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
        <code className="overflow-x-auto text-xs text-zinc-700">{sample.package}</code>
        <button className="btn btn-secondary shrink-0 text-xs" onClick={() => void navigator.clipboard.writeText(sample.code)}>
          <Copy size={13} /> Copy
        </button>
      </div>
      <pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-zinc-950 p-4 text-xs leading-6 text-zinc-100"><code>{sample.code}</code></pre>
    </section>
  );
}

