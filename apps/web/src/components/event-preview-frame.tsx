"use client";

import { useEffect, useRef, useState } from "react";
import type { Show } from "@/lib/api";

export function EventPreviewFrame({ show, device }: { show: Show; device: "desktop" | "mobile" }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const latestShow = useRef(show);
  const [ready, setReady] = useState(false);
  const [box, setBox] = useState({ width: 400, height: 560 });
  latestShow.current = show;

  useEffect(() => {
    const node = wrapperRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!ready) return;
    const current = latestShow.current;
    const { bannerUrl, landingContent, ...fields } = current;
    const { banners: _banners, ...content } = landingContent ?? {};
    frameRef.current?.contentWindow?.postMessage({
      channel: "smartqr-public-preview",
      kind: "show",
      device,
      show: { ...fields, bannerUrl: "", landingContent: content }
    }, window.location.origin);
  }, [show, device, ready]);

  useEffect(() => {
    if (!ready) return;
    frameRef.current?.contentWindow?.postMessage({
      channel: "smartqr-public-preview",
      kind: "banners",
      banners: show.landingContent?.banners ?? []
    }, window.location.origin);
  }, [show.landingContent?.banners, ready]);

  const frameWidth = device === "desktop" ? 1280 : 390;
  const scale = Math.min(1, box.width / frameWidth);
  const frameHeight = Math.ceil(box.height / scale);

  return (
    <div ref={wrapperRef} className="h-[min(68vh,720px)] min-h-[420px] overflow-hidden rounded-lg border border-zinc-200 bg-white">
      <iframe
        ref={frameRef}
        title={`Xem trước trang sự kiện trên ${device === "desktop" ? "máy tính" : "điện thoại"}`}
        src="/event-preview"
        onLoad={() => setReady(true)}
        className="origin-top-left border-0"
        style={{ width: frameWidth, height: frameHeight, transform: `scale(${scale})` }}
      />
    </div>
  );
}
