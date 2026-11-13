import type { Metadata, Viewport } from "next";
import { PassClient } from "./pass-client";

export const metadata: Metadata = {
  title: "Thẻ ra vào · SmartQR",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "SmartQR Pass", statusBarStyle: "black-translucent" }
};

export const viewport: Viewport = { themeColor: "#0b0b0f", width: "device-width", initialScale: 1, maximumScale: 1 };

export default function PassPage({ params }: { params: { token: string } }) {
  return <PassClient token={params.token} />;
}
