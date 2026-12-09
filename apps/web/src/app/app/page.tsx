"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { can, has, takesOrders, useMe } from "@/components/app-shell";
import type { Me } from "@/lib/types";
import { IconArrowRight, IconCheck } from "@/components/icons";
import { Badge, Card, Delta, Empty, PageHeader, Skeleton } from "@/components/ui";
import { useApi } from "@/lib/client";
import { CYCLE_LABEL, date, daysUntil, money, STATUS } from "@/lib/format";
import { minsSince, sinceLabel, useLive, useNow } from "@/lib/orders";
import { countryName } from "@/lib/regions";
import { qrSvg } from "@/lib/qr";
import { useQrLinks } from "@/lib/qr-links";
import type { Restaurant } from "@/lib/types";

interface Detail { restaurant: Restaurant & { email: string | null; phone: string | null; address: string | null; taxId: string | null }; checklist: { key: string; label: string; hint: string; done: boolean; href: string }[] }

interface Dash {
  sales?: { today: { bills: number; net: number; average: number }; lastWeek: { bills: number; net: number } };
  orders: { open: number; openValue: number; toAccept: number; ready: number };
  kitchen?: { new: number; cooking: number; oldest: string | null };
  bookings?: { count: number; covers: number; toConfirm: number; next: { name: string; partySize: number; startsAt: string; table: string | null } | null };
  deliveries?: { needDriver: number; onTheWay: number };
  registersOpen?: number;
}

/** What's happening right now, each tile a way into the screen that deals with it. */
function Today({ cur }: { cur: string }) {
  const { data, reload } = useApi<Dash>("/dashboard");
  useLive(() => void reload());
  const now = useNow();
  if (!data) return <Skeleton className="mb-6 h-28" />;
  const tiles: { href: string; label: string; value: React.ReactNode; sub: React.ReactNode; alert?: boolean }[] = [];
  if (data.sales) tiles.push({ href: "/app/reports", label: "Sales today", value: money(data.sales.today.net, cur), sub: data.sales.lastWeek.net ? <Delta current={data.sales.today.net} previous={data.sales.lastWeek.net} /> : data.sales.today.bills ? `${data.sales.today.bills} bill${data.sales.today.bills === 1 ? "" : "s"}, avg ${money(data.sales.today.average, cur)}` : "No bills yet" });
  tiles.push({ href: "/app/orders", label: "Open orders", value: data.orders.open, sub: data.orders.toAccept ? <span className="text-warn">{data.orders.toAccept} waiting to be accepted</span> : data.orders.ready ? `${data.orders.ready} ready to serve` : "All accepted", alert: data.orders.toAccept > 0 });
  if (data.kitchen) tiles.push({ href: "/app/kitchen", label: "Kitchen", value: data.kitchen.new + data.kitchen.cooking, sub: data.kitchen.oldest ? `Oldest ticket ${sinceLabel(minsSince(now, data.kitchen.oldest))}` : "Nothing cooking", alert: !!data.kitchen.oldest && minsSince(now, data.kitchen.oldest) > 30 });
  if (data.bookings) tiles.push({ href: "/app/reservations", label: "Bookings today", value: data.bookings.count, sub: data.bookings.toConfirm ? <span className="text-warn">{data.bookings.toConfirm} to confirm</span> : data.bookings.next ? `Next: ${data.bookings.next.name}, ${data.bookings.next.partySize} at ${new Date(data.bookings.next.startsAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}` : `${data.bookings.covers} guests`, alert: data.bookings.toConfirm > 0 });
  if (data.deliveries) tiles.push({ href: "/app/deliveries", label: "Deliveries", value: data.deliveries.needDriver + data.deliveries.onTheWay, sub: data.deliveries.needDriver ? <span className="text-warn">{data.deliveries.needDriver} need a driver</span> : `${data.deliveries.onTheWay} on the way`, alert: data.deliveries.needDriver > 0 });
  return (
    <section aria-label="Today" className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
      {tiles.map((t) => (
        <Link key={t.href} href={t.href} className={`rounded-[10px] bg-bg p-4 shadow-card ring-1 transition-colors hover:ring-line-strong ${t.alert ? "ring-warn/50" : "ring-line"}`}>
          <p className="text-[13px] text-muted">{t.label}</p>
          <p className="num mt-1 text-2xl font-semibold text-heading tabular-nums">{t.value}</p>
          <p className="mt-0.5 truncate text-[13px] text-muted">{t.sub}</p>
        </Link>
      ))}
    </section>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function Home() {
  const { me } = useMe();
  const router = useRouter();
  const { data } = useApi<Detail>(me?.restaurant ? "/restaurant" : null);

  // The owner finishes setup once, right after signing up.
  useEffect(() => {
    if (me?.restaurant && !me.restaurant.onboarded && can(me, "settings.manage")) router.replace("/app/onboarding");
  }, [me, router]);

  if (!me) return <Skeleton className="h-9 w-64" />;
  if (!me.restaurant)
    return (
      <>
        <PageHeader title="No restaurant yet" />
        <Empty title="You're not part of a restaurant" action={<Link href="/signup" className="text-sm font-medium text-brand hover:underline">Create a restaurant</Link>}>
          Ask your manager for an invite link, or create your own restaurant.
        </Empty>
      </>
    );

  const r = me.restaurant;
  const first = me.user.name.split(" ")[0];
  // Staff get their own tools here. Setup, the plan and the business's numbers are the owner's and managers'.
  if (!can(me, "settings.manage")) return <StaffHome me={me} first={first} />;
  const steps = data?.checklist.filter((c) => c.key !== "plan" || can(me, "billing.manage")) ?? [];
  const left = steps.filter((s) => !s.done).length;
  const trialDays = r.status === "trialing" ? daysUntil(r.trialEndsAt) : null;

  return (
    <div>
      <PageHeader title={`${greeting()}, ${first}`} description={`${r.name} · ${me.role?.name}`} />
      {r.onboarded && takesOrders(me) && <Today cur={r.currency} />}
      <div className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
        {!takesOrders(me) ? <MenuHome me={me} /> : <Card title="Your first week" description={data ? (left === 0 ? "All done. Your restaurant is ready for service." : `${steps.length - left} of ${steps.length} done`) : " "} flush>
          {data && steps.length > 0 && <div className="h-1 bg-subtle"><div className="h-full bg-brand transition-[width]" style={{ width: `${((steps.length - left) / steps.length) * 100}%` }} /></div>}
          {!data ? (
            <div className="space-y-3 p-5"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/3" /></div>
          ) : (
            <ul>
              {steps.map((s) => (
                <li key={s.key} className="border-b border-line last:border-0">
                  <Link href={s.href} className="flex min-h-14 items-center gap-3 px-5 py-2.5 hover:bg-subtle">
                    <span className={`flex size-5 shrink-0 items-center justify-center rounded-full ${s.done ? "bg-brand text-brand-ink" : "ring-1 ring-inset ring-line-strong"}`}>
                      {s.done && <IconCheck className="size-3" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm ${s.done ? "text-muted line-through decoration-line-strong" : "font-medium text-heading"}`}>{s.label}</span>
                      {!s.done && <span className="block text-[13px] text-muted">{s.hint}</span>}
                    </span>
                    <IconArrowRight className="text-faint" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>}

        <div className="space-y-6">
          <Card title="Plan" actions={can(me, "billing.manage") && <Link href="/app/billing" className="text-[13px] font-medium text-brand hover:underline">Manage</Link>}>
            <div className="flex items-center gap-2">
              <span className="text-base font-semibold text-heading">{r.plan.name}</span>
              <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label}</Badge>
            </div>
            <p className="mt-1.5 text-[13px] text-muted">
              {r.status === "trialing"
                ? trialDays != null && trialDays > 0 ? `Your free trial ends in ${trialDays} day${trialDays === 1 ? "" : "s"}, on ${date(r.trialEndsAt)}.` : "Your free trial ends today."
                : r.currentPeriodEnd ? `${CYCLE_LABEL[r.billingCycle ?? "monthly"]} plan, paid until ${date(r.currentPeriodEnd)}.` : ""}
            </p>
          </Card>
          <Card title="Restaurant" actions={can(me, "settings.manage") && <Link href="/app/settings" className="text-[13px] font-medium text-brand hover:underline">Edit</Link>}>
            <dl className="space-y-2.5 text-[13px]">
              {[
                ["Country", countryName(r.country)],
                ["Currency", r.currency],
                ["Time zone", r.timezone],
                ["Phone", data?.restaurant.phone ?? "Not added"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="truncate text-right text-heading">{v}</dd></div>
              ))}
            </dl>
          </Card>
        </div>
      </div>
    </div>
  );
}

function StaffHome({ me, first }: { me: Me; first: string }) {
  const tools = [
    { href: "/app/pos", title: "POS", text: "Take orders and payments at the counter.", show: can(me, "pos.use") && has(me, "pos") },
    { href: "/captain", title: "Captain app", text: "Take orders at the table on your phone.", show: (can(me, "orders.manage") || can(me, "pos.use")) && has(me, "pos") && has(me, "tables") },
    { href: "/app/orders", title: "Orders", text: "Every order, live, from the counter, tables and phones.", show: can(me, "orders.view") && takesOrders(me) },
    { href: "/app/kitchen", title: "Kitchen", text: "Tickets to cook, and marking dishes ready.", show: can(me, "kitchen.view") && has(me, "kitchen_display") },
    { href: "/app/reservations", title: "Reservations", text: "Today's bookings and the waitlist.", show: can(me, "reservations.manage") && has(me, "reservations") },
    { href: "/app/deliveries", title: "Deliveries", text: "Orders to dispatch and drivers.", show: can(me, "delivery.manage") && has(me, "delivery") },
    { href: "/app/register", title: "Register", text: "Open and close the cash drawer.", show: can(me, "cash.manage") && has(me, "cash_register") },
    { href: "/app/menu", title: "Menu", text: "See dishes and mark them sold out.", show: can(me, "menu.view") && has(me, "menu") },
  ].filter((t) => t.show);
  // On a phone, a waiter's work is the Captain app: go straight there.
  // ?home=1 (the Captain app's own link back) keeps this page.
  const captain = tools.some((t) => t.href === "/captain");
  useEffect(() => {
    if (captain && window.matchMedia("(max-width: 639px)").matches && !new URLSearchParams(window.location.search).has("home")) window.location.replace("/captain");
  }, [captain]);
  return (
    <div>
      <PageHeader title={`${greeting()}, ${first}`} description={`${me.restaurant!.name} · ${me.role?.name}`} />
      {tools.length === 0 ? (
        <Empty title="Nothing to do here yet">Your manager hasn't given your role any tools. Ask them to check Roles.</Empty>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {tools.map((t) => (
            <li key={t.href}>
              <Link href={t.href} className="flex h-full items-start justify-between gap-3 rounded-[10px] bg-bg p-5 shadow-card ring-1 ring-line hover:ring-line-strong">
                <span><span className="block text-base font-semibold text-heading">{t.title}</span><span className="mt-1 block text-[13px] text-muted">{t.text}</span></span>
                <IconArrowRight className="mt-1 shrink-0 text-faint" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Home for plans with only the digital menu: the QR code guests scan, and what the full software adds. */
function MenuHome({ me }: { me: Me }) {
  const r = me.restaurant!;
  const [link, setLink] = useState("");
  const [svg, setSvg] = useState("");
  const { links: qr } = useQrLinks();
  useEffect(() => {
    setLink(qr?.menu ?? "");
    if (qr) void qrSvg(qr.menu).then(setSvg);
  }, [r.slug, r.domain, qr]);
  const btn = "inline-flex h-9 items-center rounded-md px-3.5 text-sm font-medium ring-1 ring-inset ring-line-strong hover:bg-subtle";
  return (
    <div className="space-y-6">
      <Card title="Your QR menu" description="Guests scan this to see your menu. Edits show up straight away, and printed QR codes never need changing.">
        <div className="flex flex-wrap items-start gap-5">
          <div className="size-36 shrink-0 rounded-lg bg-white p-2 ring-1 ring-line [&_svg]:h-full [&_svg]:w-full" role="img" aria-label="QR code for your menu" dangerouslySetInnerHTML={{ __html: svg }} />
          <div className="min-w-0 flex-1">
            <a href={link} target="_blank" rel="noreferrer" className="block truncate font-mono text-[13px] text-brand hover:underline">{link}</a>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/app/menu" className={`${btn} bg-heading text-bg ring-heading hover:bg-heading/90`}>Edit menu</Link>
              <Link href="/app/menu-look" className={btn}>Menu look and QR</Link>
              <Link href="/app/print-studio#menu" className={btn}>Print a standee</Link>
            </div>
          </div>
        </div>
      </Card>
      <Card title="Run the whole restaurant on Restrodine" description="Billing, KOTs, table ordering from this same QR, kitchen screen and reports. Your menu carries over as it is.">
        <Link href="/app/upgrade" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">See what the full plan adds <IconArrowRight /></Link>
      </Card>
    </div>
  );
}
