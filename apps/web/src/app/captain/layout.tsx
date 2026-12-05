import type { Metadata } from "next";
import { ToastProvider } from "@/components/toast";

export const metadata: Metadata = { title: "Captain" };

export default function CaptainLayout({ children }: { children: React.ReactNode }) {
  return <ToastProvider><div className="min-h-screen bg-app">{children}</div></ToastProvider>;
}
