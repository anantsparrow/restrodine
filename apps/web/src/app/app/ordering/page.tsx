"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IconExternal } from "@/components/icons";
import { ImagePicker } from "@/components/menu-bits";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Field, Input, PageHeader, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";
import { ThemePicker } from "@/components/theme-picker";

interface Settings {
  enabled: boolean; payMode: "later" | "now" | "either"; takeaway: boolean; accent: string; theme: string; logo: string | null; cover: string | null;
  welcome: string; askName: boolean; askPhone: boolean; autoAccept: boolean; gateway: "stripe" | "razorpay" | null; gatewayPublic: string | null;
  hours: Record<string, [string, string][]>;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hoursText = (h: Record<string, [string, string][]>) => Object.fromEntries(DAYS.map((_, i) => [String(i), (h[String(i)] ?? []).map(([a, b]) => `${a}-${b}`).join(", ")]));
interface OrderingData { settings: Settings; logoUrl: string | null; coverUrl: string | null; hasSecret: boolean; onlinePayments: boolean; gatewayInUse: string; slug: string; planHasOnlinePayments: boolean; planHasWaiter: boolean }

const ACCENTS = ["#0e7470", "#b4532a", "#9a3b5b", "#2f5aa8", "#3d6b2e", "#14171f"];
const PAY_MODES = [
  { value: "later", label: "At the table or counter", hint: "Guests order, your staff take payment as usual." },
  { value: "either", label: "Guest's choice", hint: "Guests can pay online when they order, or pay later." },
  { value: "now", label: "Online, when they order", hint: "Guests pay as they order. The kitchen gets the order once the payment is through." },
] as const;

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0"><p className="text-sm font-medium text-heading">{title}</p>{hint && <p className="text-[13px] text-muted">{hint}</p>}</div>
      {children}
    </div>
  );
}

export default function OrderingPage() {
  const { data, loading, reload } = useApi<OrderingData>("/ordering");
  const [s, setS] = useState<Settings | null>(null);
  const [logo, setLogo] = useState<{ name: string; url: string } | null>(null);
  const [cover, setCover] = useState<{ name: string; url: string } | null>(null);
  const [secret, setSecret] = useState("");
  // Ordering hours as typed, per weekday: "12:00-15:00, 19:00-23:00". null: any time.
  const [hours, setHours] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();

  useEffect(() => {
    if (!data) return;
    setS(data.settings);
    setLogo(data.settings.logo && data.logoUrl ? { name: data.settings.logo, url: data.logoUrl } : null);
    setCover(data.settings.cover && data.coverUrl ? { name: data.settings.cover, url: data.coverUrl } : null);
    setSecret("");
    setHours(Object.keys(data.settings.hours ?? {}).length ? hoursText(data.settings.hours) : null);
  }, [data]);

  if (loading || !data || !s) return <div className="space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-64" /><Skeleton className="h-64" /></div>;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });

  async function save() {
    if (!s) return;
    err.clear();
    const parsed: Record<string, [string, string][]> = {};
    if (hours) {
      for (const [d, v] of Object.entries(hours)) {
        const ranges = v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => x.split("-").map((y) => y.trim().padStart(5, "0")) as [string, string]);
        if (ranges.some((r) => r.length !== 2 || !/^\d{2}:\d{2}$/.test(r[0]) || !/^\d{2}:\d{2}$/.test(r[1]))) return err.set({ field: "hours", message: `Check ${DAYS[Number(d)]}: write times like 11:00-15:00, 19:00-23:30.` });
        if (ranges.length) parsed[d] = ranges;
      }
      if (!Object.keys(parsed).length) return err.set({ field: "hours", message: "Add the hours for at least one day, or turn ordering hours off." });
    }
    setBusy(true);
    try {
      await api("/ordering", { method: "PUT", body: { ...s, hours: parsed, logo: logo?.name ?? null, cover: cover?.name ?? null, gatewaySecret: secret || undefined } });
      toast("Ordering settings saved");
      void reload();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  const noGatewayYet = s.payMode !== "later" && !s.gateway;

  return (
    <div className="pb-24">
      <PageHeader
        title="Ordering"
        description="How guests order from their phones after scanning a table's QR code."
        actions={<a href={`/r/${data.slug}`} target="_blank" rel="noreferrer"><Button><IconExternal />See guest menu</Button></a>}
      />

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card title="Taking orders">
          <div className="divide-y divide-line">
            <Row title="Guests can order from their phone" hint={s.enabled ? "On. Orders go to the Orders screen." : "Off. The QR codes show the menu only."}>
              <Switch checked={s.enabled} onChange={(v) => set("enabled", v)} label="Guests can order from their phone" />
            </Row>
            <Row title="Send guest orders straight to the kitchen" hint={s.autoAccept ? "On. Orders skip the Accept step. Orders paid online go once the payment is through." : "Off. Staff accept each phone order on the Orders screen first."}>
              <Switch checked={s.autoAccept} onChange={(v) => set("autoAccept", v)} label="Send guest orders straight to the kitchen" />
            </Row>
            <Row title="Takeaway from the menu link" hint="Orders from the link without a table come in as takeaway.">
              <Switch checked={s.takeaway} onChange={(v) => set("takeaway", v)} label="Takeaway from the menu link" />
            </Row>
            <Row title="Ask for the guest's name" hint="Helps staff call out takeaway orders.">
              <Switch checked={s.askName} onChange={(v) => set("askName", v)} label="Ask for the guest's name" />
            </Row>
            <Row title="Ask for a phone number">
              <Switch checked={s.askPhone} onChange={(v) => set("askPhone", v)} label="Ask for a phone number" />
            </Row>
          </div>
          {!data.planHasWaiter && <p className="mt-4 text-[13px] text-muted">The &ldquo;call a waiter&rdquo; button needs a higher plan. <Link href="/app/billing" className="font-medium text-brand hover:underline">See plans</Link></p>}
        </Card>

        <Card title="Ordering hours" description="Outside these hours guests can still read the menu, but can't order.">
          <Row title="Only take phone orders in these hours" hint={hours ? "On. A day left empty takes no phone orders." : "Off. Guests can order whenever ordering is on."}>
            <Switch checked={!!hours} onChange={(v) => setHours(v ? hoursText({ "0": [["11:00", "23:00"]], "1": [["11:00", "23:00"]], "2": [["11:00", "23:00"]], "3": [["11:00", "23:00"]], "4": [["11:00", "23:00"]], "5": [["11:00", "23:00"]], "6": [["11:00", "23:00"]] }) : null)} label="Only take phone orders in these hours" />
          </Row>
          {hours && (
            <div className="mt-4 space-y-2">
              {DAYS.map((d, i) => (
                <label key={d} className="flex items-center gap-3 text-sm"><span className="w-24 shrink-0 text-muted">{d}</span><Input value={hours[String(i)]} onChange={(e) => setHours({ ...hours, [String(i)]: e.target.value })} aria-label={`${d} ordering hours`} placeholder="No phone orders" /></label>
              ))}
              <p className="text-[13px] text-muted">Times like 11:00-15:00, 19:00-23:30. A late night like 19:00-01:00 runs past midnight.</p>
            </div>
          )}
          {err.field("hours") && <p role="alert" className="mt-2 text-[13px] text-bad">{err.field("hours")}</p>}
        </Card>

        <Card title="Payment" description="When guests pay for phone orders.">
          <div className="space-y-2" role="radiogroup" aria-label="When guests pay">
            {PAY_MODES.map((m) => {
              const locked = m.value !== "later" && !data.planHasOnlinePayments;
              return (
                <label key={m.value} className={`flex cursor-pointer items-start gap-3 rounded-md px-3 py-2.5 ring-1 ring-inset ${s.payMode === m.value ? "bg-brand-soft ring-brand" : "ring-line hover:bg-subtle"} ${locked ? "cursor-not-allowed opacity-50" : ""}`}>
                  <input type="radio" name="pay" className="mt-0.5 accent-[var(--color-brand)]" checked={s.payMode === m.value} disabled={locked} onChange={() => set("payMode", m.value)} />
                  <span><span className="block text-sm font-medium text-heading">{m.label}</span><span className="text-[13px] text-muted">{locked ? "Not in your plan. Upgrade to take online payments." : m.hint}</span></span>
                </label>
              );
            })}
          </div>
          {err.field("payMode") && <p role="alert" className="mt-2 text-[13px] text-bad">{err.field("payMode")}</p>}

          {s.payMode !== "later" && (
            <div className="mt-5 space-y-4 border-t border-line pt-5">
              <div>
                <p className="text-sm font-medium text-heading">Your payment account</p>
                <p className="text-[13px] text-muted">Guests pay into your own Stripe or Razorpay account. Restrodine never holds the money.</p>
              </div>
              <Field id="gw" label="Gateway" error={err.field("gateway")}>
                <Select id="gw" value={s.gateway ?? ""} onChange={(e) => { setS({ ...s, gateway: (e.target.value || null) as Settings["gateway"], gatewayPublic: null }); setSecret(""); }}>
                  <option value="">Not connected</option><option value="razorpay">Razorpay</option><option value="stripe">Stripe</option>
                </Select>
              </Field>
              {s.gateway === "razorpay" && (
                <Field id="gw-pub" label="Key id" hint="From Razorpay Dashboard, Account and settings, API keys. Starts with rzp_." error={err.field("gatewayPublic")}>
                  <Input id="gw-pub" value={s.gatewayPublic ?? ""} onChange={(e) => set("gatewayPublic", e.target.value)} placeholder="rzp_live_..." autoComplete="off" spellCheck={false} />
                </Field>
              )}
              {s.gateway && (
                <Field id="gw-sec" label={s.gateway === "stripe" ? "Secret key" : "Key secret"} error={err.field("gatewaySecret")}
                  hint={data.hasSecret && data.settings.gateway === s.gateway ? "Saved and encrypted. Leave empty to keep it, or paste a new one to replace it." : s.gateway === "stripe" ? "From Stripe Dashboard, Developers, API keys. A restricted key (rk_) with Checkout write access is safest." : "Shown once when you create the key in Razorpay."}>
                  <Input id="gw-sec" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={data.hasSecret && data.settings.gateway === s.gateway ? "••••••••••••" : s.gateway === "stripe" ? "sk_live_..." : ""} autoComplete="off" />
                </Field>
              )}
              {noGatewayYet && (
                <Banner tone={data.gatewayInUse === "simulator" ? "neutral" : "warn"}>
                  {data.gatewayInUse === "simulator"
                    ? "No account connected. On this test server, guests see a test payment page instead."
                    : "Connect an account, or guests won't be offered online payment."}
                </Banner>
              )}
            </div>
          )}
        </Card>

        <Card title="Look" description="Your guest menu's colours, logo and cover photo.">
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
        <div className="xl:col-span-2">
          <ThemePicker value={s.theme || "classic"} onChange={(v) => set("theme", v)} accent={s.accent} slug={data!.slug}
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
