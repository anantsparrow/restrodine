import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Restrodine: restaurant management, QR ordering and POS", template: "%s · Restrodine" },
  description: "Run your restaurant or cafe from one place: QR menus and table ordering, POS, kitchen tickets, staff, reservations and reports.",
  applicationName: "Restrodine",
  appleWebApp: { capable: true, title: "Restrodine", statusBarStyle: "default" },
  icons: { apple: "/app-icon/192" },
};

export const viewport: Viewport = { themeColor: "#0e7470" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-screen bg-bg text-ink">{children}</body>
    </html>
  );
}
