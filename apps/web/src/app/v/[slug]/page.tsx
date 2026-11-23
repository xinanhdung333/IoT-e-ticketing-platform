import { notFound } from "next/navigation";
import VoucherClaimForm from "./voucher-claim-form";

const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
export default async function VoucherPublicPage({ params, searchParams }: { params: { slug: string }; searchParams: { voucher?: string } }) {
  const response = await fetch(`${apiUrl}/api/v1/vouchers/public/${encodeURIComponent(params.slug)}`, { cache: "no-store" });
  if (!response.ok) notFound();
  const campaign = await response.json();
  return <main className="mx-auto min-h-screen max-w-2xl px-4 py-10 sm:py-16"><article className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm"><div className="h-2" style={{ backgroundColor: campaign.themeColor }}/><div className="space-y-6 p-5 sm:p-8"><p className="text-sm font-medium text-zinc-500">Chiến dịch voucher</p><h1 className="text-3xl font-semibold tracking-tight">{campaign.name}</h1><p className="whitespace-pre-wrap text-zinc-600">{campaign.description}</p><p className="rounded-lg bg-zinc-50 p-4 text-sm">Áp dụng tại: {campaign.stores.map((store: any) => `${store.name} (${store.address})`).join(" · ")}</p>{searchParams.voucher ? <VoucherClaimForm campaign={campaign} token={searchParams.voucher}/> : <VoucherClaimForm campaign={campaign}/>}</div></article></main>;
}
