import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Mark } from "@/components/logo";

const apiUrl = process.env.API_INTERNAL_URL ?? "http://localhost:8890";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Menu", robots: { index: false } };

interface Resolved { status: "linked" | "unlinked" | "disabled" | "unknown"; code: string; slug?: string; tableToken?: string | null; domain?: string | null; path?: string }

/**
 * A printed standee: restrodine.net/q/CODE. Linked codes go straight to the restaurant's menu (or its table);
 * others explain themselves, and staff can set them up from here.
 */
export default async function Standee({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  // The API counts scans per phone, so it needs the guest's address rather than this server's.
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",").pop()?.trim() ?? "";
  let data: Resolved = { status: "unknown", code: code.toUpperCase() };
  let failed = false;
  try {
    const res = await fetch(`${apiUrl}/public/q/${encodeURIComponent(code)}`, { cache: "no-store", headers: ip ? { "x-forwarded-for": ip } : {} });
    if (res.ok) data = await res.json();
    else failed = true;
  } catch {
    failed = true;
  }
  if (data.status === "linked" && data.slug) {
    const t = data.tableToken ? `?t=${encodeURIComponent(data.tableToken)}` : "";
    const path = data.path ?? "";
    redirect(data.domain ? `https://${data.domain}${path || "/"}${t}` : `/r/${data.slug}${path}${t}`);
  }

  const text = failed
    ? { title: "Couldn't open the menu", body: "Something went wrong on our side. Try scanning again in a moment." }
    : data.status === "unlinked"
      ? { title: "This standee isn't set up yet", body: "Ask the staff for the menu. If you're setting up this restaurant, sign in to link it." }
      : data.status === "disabled"
        ? { title: "This QR code is no longer in use", body: "Ask the staff for the menu." }
        : { title: "We don't know this QR code", body: "Check you scanned the Restrodine code on the table, or ask the staff for the menu." };

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center px-6 text-center">
      <Mark size={40} />
      <h1 className="mt-6 text-xl font-semibold text-heading">{text.title}</h1>
      <p className="mt-2 text-sm text-muted">{text.body}</p>
      {data.status !== "unknown" && <p className="mt-6 font-mono text-[13px] tracking-widest text-faint">{data.code}</p>}
      {data.status === "unlinked" && (
        <Link href={`/sales/link/${data.code}`} className="mt-8 inline-flex h-10 items-center rounded-md bg-heading px-5 text-sm font-medium text-bg">Set up this standee</Link>
      )}
    </main>
  );
}
