import type { Metadata } from "next";
import { WidgetClient } from "./widget-client";

export const metadata: Metadata = { title: "Số người hiện tại · SmartQR", robots: { index: false, follow: false } };

export default function WidgetPage({ params }: { params: { token: string } }) {
  return <WidgetClient token={params.token} />;
}
