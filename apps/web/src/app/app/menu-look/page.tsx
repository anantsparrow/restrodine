"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useMe } from "@/components/app-shell";
import { IconDownload, IconExternal, IconPrint, IconQr } from "@/components/icons";
import { ImagePicker } from "@/components/menu-bits";
import { ThemePicker } from "@/components/theme-picker";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Skeleton, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { downloadQrPng, qrSvg } from "@/lib/qr";
import { useQrLinks } from "@/lib/qr-links";

interface Look { accent: string; theme: string; logo: string | null; cover: string | null; welcome: string }
interface LookData { settings: Look; logoUrl: string | null; coverUrl: string | null; slug: string }

const ACCENTS = ["#0e7470", "#b4532a", "#9a3b5b", "#2f5aa8", "#3d6b2e", "#14171f"];

/** The guest menu's look and its QR code, for plans with the digital menu but no phone ordering. */
export default function MenuLookPage() {
  const { me } = useMe();
  const r = me?.restaurant;
  const { data, loading, reload } = useApi<LookData>("/menu-look");
  const [s, setS] = useState<Look | null>(null);
  const [logo, setLogo] = useState<{ name: string; url: string } | null>(null);
  const [cover, setCover] = useState<{ name: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState("");
  const [svg, setSvg] = useState("");
  // The QR encodes the permanent /q/ link; the readable menu link is for sharing.
  const { links: qr } = useQrLinks();
  const err = useFormError();
  const toast = useToast();

  useEffect(() => {
    if (!data) return;
    setS(data.settings);
    setLogo(data.settings.logo && data.logoUrl ? { name: data.settings.logo, url: data.logoUrl } : null);
    setCover(data.settings.cover && data.coverUrl ? { name: data.settings.cover, url: data.coverUrl } : null);
  }, [data]);
  useEffect(() => {
    if (!r) return;
    // The /q/ link is the one to share and print: it never changes, and scans are counted.
    setLink(qr?.menu ?? "");
    if (qr) void qrSvg(qr.menu).then(setSvg);
  }, [r, qr]);

  if (loading || !data || !s || !r) return <div className="space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-64" /><Skeleton className="h-64" /></div>;
  const set = <K extends keyof Look>(k: K, v: Look[K]) => setS({ ...s, [k]: v });

  async function save() {
    if (!s) return;
    err.clear();
    setBusy(true);
    try {
      await api("/menu-look", { method: "PUT", body: { ...s, logo: logo?.name ?? null, cover: cover?.name ?? null } });
      toast("Menu look saved");
      void reload();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast("Link copied");
    } catch {
      toast("Couldn't copy. Select the link and copy it.");
    }
  }

  return (
    <div className="pb-24">
      <PageHeader title="Menu look and QR" description="How your menu looks when guests scan the QR code on the table."
        actions={<a href={`/r/${r.slug}`} target="_blank" rel="noreferrer"><Button><IconExternal />See guest menu</Button></a>} />

      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Your QR code" description="Guests scan it to see your menu. It never changes, so printed standees keep working when you edit the menu.">
          <div className="flex flex-wrap items-start gap-5">
            <div className="size-40 shrink-0 rounded-lg bg-white p-2 ring-1 ring-line [&_svg]:h-full [&_svg]:w-full" aria-label="QR code for your menu" role="img" dangerouslySetInnerHTML={{ __html: svg }} />
            <div className="min-w-0 flex-1 space-y-3">
              <Field id="menu-link" label="Menu link">
                <Input id="menu-link" readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono text-[13px]" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void copy()}>Copy link</Button>
                <Button disabled={!qr} onClick={() => qr && void downloadQrPng(qr.menu, `${r.slug}-menu-qr.png`)}><IconDownload />Download QR</Button>
                <Link href="/app/print-studio#menu"><Button><IconPrint />Print a standee</Button></Link>
                <Link href="/app/order-standees"><Button variant="primary"><IconQr />Get free standees</Button></Link>
              </div>
            </div>
          </div>
        </Card>

        <Card title="Look" description="Your menu's colours, logo and cover photo.">
          <div className="space-y-5">
            <div className="grid gap-5 sm:grid-cols-[160px_1fr]">
              <div><p className="mb-1.5 text-sm font-medium text-heading">Logo</p><ImagePicker url={logo?.url ?? null} onChange={setLogo} aspect="aspect-square" label="Logo" hint="Square works best" /></div>
              <div><p className="mb-1.5 text-sm font-medium text-heading">Cover photo</p><ImagePicker url={cover?.url ?? null} onChange={setCover} aspect="aspect-[16/7]" label="Cover" hint="Your dining room or a signature dish" /></div>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-heading">Accent colour</legend>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENTS.map((c) => (
                  <button key={c} type="button" aria-label={`Use ${c}`} aria-pressed={s.accent === c} onClick={() => set("accent", c)}
                    className={`size-8 rounded-full ring-offset-2 ${s.accent === c ? "ring-2 ring-heading" : "ring-1 ring-line"}`} style={{ background: c }} />
                ))}
                <label className="ml-2 flex items-center gap-2 text-[13px] text-muted">
                  <input type="color" value={s.accent} onChange={(e) => set("accent", e.target.value)} className="h-8 w-10 cursor-pointer rounded border-0 bg-transparent p-0" aria-label="Custom colour" />
                  <Input value={s.accent} onChange={(e) => set("accent", e.target.value)} className="w-28 font-mono" aria-label="Colour code" invalid={!!err.field("accent")} />
                </label>
              </div>
              {err.field("accent") && <p role="alert" className="mt-1.5 text-[13px] text-bad">{err.field("accent")}</p>}
            </fieldset>
            <Field id="welcome" label="Welcome note" hint="Optional. One line under your name, like your hours or a house special." error={err.field("welcome")}>
              <Textarea id="welcome" rows={2} maxLength={300} value={s.welcome} onChange={(e) => set("welcome", e.target.value)} />
            </Field>
          </div>
        </Card>
        <Standees />
        <div className="xl:col-span-2">
          <ThemePicker value={s.theme || "classic"} onChange={(v) => set("theme", v)} accent={s.accent} slug={data.slug}
            header={{ name: "", address: null, logoUrl: logo?.url ?? null, coverUrl: cover?.url ?? null, welcome: s.welcome }} />
          {err.field("theme") && <p role="alert" className="mt-1.5 text-[13px] text-bad">{err.field("theme")}</p>}
        </div>
        {err.general && <div className="xl:col-span-2"><Banner tone="bad">{err.general}</Banner></div>}
      </div>

      <div className="no-print fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/95 backdrop-blur lg:left-[var(--sidebar,0px)]">
        <div className="flex justify-end gap-2 px-6 py-3 lg:px-8">
          <Button onClick={() => void reload()}>Discard changes</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button>
        </div>
      </div>
    </div>
  );
}

/** The QR codes linked to this restaurant (its own and standees from Restrodine), with how often each is scanned. */
function Standees() {
  const { data } = useApi<{ standees: { code: string; table: string | null; purpose: string; own: boolean; scans: number; thisMonth: number }[]; scansThisMonth: number }>("/standees");
  if (!data || data.standees.length === 0) return null;
  const label = (s: { table: string | null; purpose: string; own: boolean }) =>
    s.table ? `Table ${s.table}` : s.purpose === "wait" ? "Waitlist door" : s.purpose === "book" ? "Booking" : s.own ? "Menu QR" : "Standee";
  return (
    <Card title="Your QR codes" description={`Scanned ${data.scansThisMonth.toLocaleString("en-IN")} time${data.scansThisMonth === 1 ? "" : "s"} this month.`} flush className="xl:col-span-2">
      <div className="overflow-x-auto">
        <table className="data-table in-card">
          <thead><tr><th>Where</th><th>Code</th><th className="r">This month</th><th className="r">All time</th></tr></thead>
          <tbody>
            {data.standees.map((s) => (
              <tr key={s.code}><td>{label(s)}</td><td className="font-mono text-[13px] tracking-widest text-muted">{s.code}</td><td className="r num">{s.thisMonth}</td><td className="r num">{s.scans}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
