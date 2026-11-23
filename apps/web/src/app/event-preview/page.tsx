"use client";

import { useEffect, useRef, useState } from "react";
import { EventPublicTemplate } from "@/app/e/[slug]/event-page-view";
import type { Show } from "@/lib/api";

type PreviewMessage =
  | { channel: "smartqr-public-preview"; kind: "show"; show: Show }
  | { channel: "smartqr-public-preview"; kind: "banners"; banners: string[] };

export default function EventPreviewPage() {
  const [show, setShow] = useState<Show | null>(null);
  const bannersRef = useRef<string[]>([]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const data = event.data as PreviewMessage | undefined;
      if (event.source !== window.parent || event.origin !== window.location.origin || data?.channel !== "smartqr-public-preview") return;
      if (data.kind === "banners") {
        bannersRef.current = data.banners;
        setShow(current => current ? { ...current, bannerUrl: data.banners[0] || current.bannerUrl, landingContent: { ...current.landingContent, banners: data.banners } } : current);
        return;
      }
      setShow({ ...data.show, bannerUrl: bannersRef.current[0] || data.show.bannerUrl, landingContent: { ...data.show.landingContent, banners: bannersRef.current } });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  return show ? <EventPublicTemplate show={show} preview /> : <main className="grid min-h-screen place-items-center bg-zinc-100 text-sm text-zinc-500">Đang tải bản xem trước…</main>;
}
