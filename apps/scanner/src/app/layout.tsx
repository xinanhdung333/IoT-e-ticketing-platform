import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "SmartQR Gate Scanner",
  description: "Ứng dụng quét và xác minh vé SmartQR chạy độc lập."
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="vi"><body className={GeistSans.className}>{children}</body></html>;
}
