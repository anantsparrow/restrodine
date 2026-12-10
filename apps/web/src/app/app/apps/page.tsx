"use client";
import Link from "next/link";
import { IconDownload } from "@/components/icons";
import { newerVersion, useDesktopStatus } from "@/components/desktop";
import { Badge, Banner, Card, PageHeader } from "@/components/ui";
import { useApi } from "@/lib/client";
import { date } from "@/lib/format";

interface Release { version: string; url: string; size: number; sha256: string; publishedAt: string; notes?: string }

const linkBtn = "inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium";

export default function AppsPage() {
  const { data: rel, error } = useApi<Release>("/public/desktop-app");
  const desktop = useDesktopStatus();
  // Only the Windows app compares itself with the Windows download.
  const windows = desktop && desktop.platform !== "android" ? desktop : null;
  const update = windows && rel && newerVersion(rel.version, windows.version);
  const { data: apk, error: apkError } = useApi<Release>("/public/android-app");
  const phone = desktop && desktop.platform === "android" ? desktop : null;
  const apkUpdate = phone && apk && newerVersion(apk.version, phone.version);

  return (
    <div>
      <PageHeader title="Apps" description="Restrodine on the billing computer, on waiters' phones and on kitchen screens." />
      <div className="space-y-6">
        <Card flush title="Restrodine for Windows" description="For the billing counter. Keeps billing, kitchen tickets, the cash register and printing going when the internet drops, and sends everything online when it's back.">
          <div className="flex flex-col gap-6 px-5 py-5 md:flex-row md:items-start md:justify-between">
            <ul className="max-w-[560px] space-y-2 text-sm text-ink">
              <li><span className="font-medium text-heading">Works offline.</span> Bills get this computer&apos;s own number series, so two counters never clash.</li>
              <li><span className="font-medium text-heading">Prints by itself.</span> Finds USB and network receipt printers; no separate print agent.</li>
              <li><span className="font-medium text-heading">Set up once.</span> After installing, the owner or a manager signs in while online. Staff then switch on the till with their PIN.</li>
              <li className="text-muted">Windows 10 or 11, 64-bit. QR, kiosk and online orders reach it while it&apos;s online.</li>
            </ul>
            <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
              {rel ? (
                <>
                  <a href={rel.url} className={`${linkBtn} bg-brand text-brand-ink shadow-control hover:bg-brand-hover`}><IconDownload />Download for Windows</a>
                  <p className="text-[13px] text-muted">Version {rel.version} · {Math.round(rel.size / 1e6)} MB · {date(rel.publishedAt)}</p>
                </>
              ) : error ? (
                <p className="max-w-[260px] text-[13px] text-muted">{error.message}</p>
              ) : (
                <span className={`${linkBtn} bg-subtle text-muted`}>Checking the latest version…</span>
              )}
            </div>
          </div>
          {windows && (
            <div className="border-t border-line px-5 py-3 text-sm">
              {update ? (
                <span className="flex flex-wrap items-center gap-2"><Badge tone="warn">Update</Badge>This computer has version {windows.version}. Download version {rel!.version} above and run it; nothing on this computer is lost.</span>
              ) : (
                <span className="flex items-center gap-2 text-muted"><Badge tone="ok">Up to date</Badge>This computer is running version {windows.version}.</span>
              )}
            </div>
          )}
          {rel && !desktop && (
            <div className="border-t border-line px-5 py-3">
              <Banner tone="neutral">Windows may say &quot;Windows protected your PC&quot; the first time. Choose More info, then Run anyway.</Banner>
            </div>
          )}
        </Card>

        <Card flush title="Restrodine for Android" description="For a phone or tablet at the counter. The same billing as the Windows app, printing to Bluetooth and USB receipt printers, and it keeps working when the internet drops.">
          <div className="flex flex-col gap-6 px-5 py-5 md:flex-row md:items-start md:justify-between">
            <ul className="max-w-[560px] space-y-2 text-sm text-ink">
              <li><span className="font-medium text-heading">Works offline.</span> Bills, kitchen tickets and the cash register keep going, and everything goes online when the internet is back.</li>
              <li><span className="font-medium text-heading">Prints by itself.</span> Pair a Bluetooth receipt printer with the phone, or plug one in by USB.</li>
              <li><span className="font-medium text-heading">Set up once.</span> The owner or a manager signs in while online. Staff then switch on the till with their PIN.</li>
              <li className="text-muted">Android 8 or newer, 64-bit phones and tablets. Installed from this page, not the Play Store.</li>
            </ul>
            <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
              {apk ? (
                <>
                  <a href={apk.url} className={`${linkBtn} bg-brand text-brand-ink shadow-control hover:bg-brand-hover`}><IconDownload />Download for Android</a>
                  <p className="text-[13px] text-muted">Version {apk.version} · {Math.round(apk.size / 1e6)} MB · {date(apk.publishedAt)}</p>
                </>
              ) : apkError ? (
                <p className="max-w-[260px] text-[13px] text-muted">{apkError.message}</p>
              ) : (
                <span className={`${linkBtn} bg-subtle text-muted`}>Checking the latest version…</span>
              )}
            </div>
          </div>
          {phone && (
            <div className="border-t border-line px-5 py-3 text-sm">
              {apkUpdate ? (
                <span className="flex flex-wrap items-center gap-2"><Badge tone="warn">Update</Badge>This phone has version {phone.version}. Download version {apk!.version} above and install it; nothing on this phone is lost.</span>
              ) : (
                <span className="flex items-center gap-2 text-muted"><Badge tone="ok">Up to date</Badge>This phone is running version {phone.version}.</span>
              )}
            </div>
          )}
          {apk && !phone && (
            <div className="border-t border-line px-5 py-3">
              <Banner tone="neutral">Open this page on the phone and tap Download. Android asks once to allow installing apps from your browser: allow it, then tap Install.</Banner>
            </div>
          )}
        </Card>

        <Card flush title="Phones and tablets" description="Nothing to install from a store: open these in the phone's browser and add them to the home screen.">
          <div className="divide-y divide-line">
            <Row title="Captain app" text="Waiters take orders at the table and send them to the kitchen." href="/captain" />
            <Row title="Kitchen screen" text="Tickets on a tablet or TV in the kitchen, instead of paper." href="/app/kitchen" />
            <Row title="Customer display" text="Shows the bill to the guest at the counter. Open it from the POS." href="/app/pos" />
          </div>
        </Card>

        <Card flush title="Printing from a Mac or Linux computer" description="The Windows app prints by itself. On other computers, a small print agent does the same job.">
          <div className="px-5 py-4 text-sm"><Link href="/app/printers" className="font-medium text-brand hover:underline">Set it up on the Printers page</Link></div>
        </Card>
      </div>
    </div>
  );
}

function Row({ title, text, href }: { title: string; text: string; href: string }) {
  return (
    <div className="flex items-center justify-between gap-4 px-5 py-3.5">
      <div className="min-w-0"><p className="text-sm font-medium text-heading">{title}</p><p className="text-[13px] text-muted">{text}</p></div>
      <Link href={href} className="inline-flex h-8 shrink-0 items-center rounded-md px-3 text-[13px] font-medium text-heading ring-1 ring-inset ring-line-strong hover:bg-subtle">Open</Link>
    </div>
  );
}
