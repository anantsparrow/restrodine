"use client";
import { DesktopSync } from "@/components/desktop";
import { InstallButton } from "@/components/pwa";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { AppShell, can, has, takesOrders, useMe, type NavGroup, type NavItem } from "@/components/app-shell";
import { IconBook, IconCard, IconFlame, IconGear, IconGrid, IconHome, IconLock, IconMapPin, IconPhone, IconReceipt, IconRegister, IconUsers, IconCash, IconWallet, IconPercent, IconCalendar, IconScooter, IconUser, IconChart, IconLayers, IconGift, IconScreen, IconMessage, IconGlobe, IconKey, IconPrint, IconDownload, IconQr } from "@/components/icons";
import { daysUntil, STATUS } from "@/lib/format";
import type { Me } from "@/lib/types";

const GROUPS: NavGroup[] = [
  { title: null, items: [{ href: "/app", label: "Home", Icon: IconHome, exact: true }, { href: "/app/today", label: "Today", Icon: IconChart, show: (me) => can(me, "reports.view") && has(me, "reports") }] },
  {
    title: "Service",
    items: [
      { href: "/app/pos", label: "POS", Icon: IconRegister, show: (me) => can(me, "pos.use") && has(me, "pos") },
      { href: "/captain", label: "Captain app", Icon: IconPhone, show: (me) => (can(me, "orders.manage") || can(me, "pos.use")) && has(me, "pos") && has(me, "tables") },
      { href: "/app/orders", label: "Orders", Icon: IconReceipt, show: (me) => can(me, "orders.view") && takesOrders(me) },
      { href: "/app/kitchen", label: "Kitchen", Icon: IconFlame, show: (me) => can(me, "kitchen.view") && has(me, "kitchen_display") },
      { href: "/app/tables", label: "Tables", Icon: IconGrid, show: (me) => has(me, "tables", "qr_ordering") },
      { href: "/app/menu", label: "Menu", Icon: IconBook, show: (me) => can(me, "menu.view") && has(me, "menu") },
      { href: "/app/sold-out", label: "Sold out", Icon: IconLayers, show: (me) => has(me, "menu") && (can(me, "menu.manage") || can(me, "kitchen.view") || can(me, "orders.manage") || can(me, "pos.use")) },
      { href: "/app/ordering", label: "Ordering", Icon: IconPhone, show: (me) => can(me, "settings.manage") && has(me, "qr_ordering") },
      { href: "/app/menu-look", label: "Menu look and QR", Icon: IconPhone, show: (me) => can(me, "settings.manage") && has(me, "qr_menu") && !has(me, "qr_ordering") },
      { href: "/app/kiosks", label: "Kiosks", Icon: IconScreen, show: (me) => can(me, "settings.manage") && has(me, "kiosk") },
    ],
  },
  {
    title: "Guests",
    items: [
      { href: "/app/reservations", label: "Reservations", Icon: IconCalendar, show: (me) => can(me, "reservations.manage") && has(me, "reservations") },
      { href: "/app/waitlist", label: "Waitlist", Icon: IconUsers, show: (me) => (can(me, "reservations.manage") || can(me, "pos.use")) && has(me, "waitlist") },
      { href: "/app/feedback", label: "Feedback", Icon: IconMessage, show: (me) => (can(me, "customers.view") || can(me, "reports.view")) && has(me, "feedback") },
      { href: "/app/deliveries", label: "Deliveries", Icon: IconScooter, show: (me) => can(me, "delivery.manage") && has(me, "delivery") },
      { href: "/app/customers", label: "Customers", Icon: IconUser, show: (me) => can(me, "customers.view") && has(me, "customers") },
      { href: "/app/loyalty", label: "Loyalty", Icon: IconGift, show: (me) => can(me, "customers.view") && has(me, "loyalty") },
      { href: "/app/coupons", label: "Coupons", Icon: IconPercent, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/messages", label: "Messages", Icon: IconMessage, show: (me) => can(me, "settings.manage") && has(me, "sms", "whatsapp") },
    ],
  },
  {
    title: "Money",
    items: [
      { href: "/app/register", label: "Register", Icon: IconCash, show: (me) => can(me, "cash.manage") && has(me, "cash_register") },
      { href: "/app/expenses", label: "Expenses", Icon: IconWallet, show: (me) => can(me, "expenses.manage") && has(me, "expenses") },
      { href: "/app/inventory", label: "Inventory", Icon: IconLayers, show: (me) => can(me, "inventory.view") && has(me, "inventory") },
      { href: "/app/reports", label: "Reports", Icon: IconChart, show: (me) => can(me, "reports.view") && has(me, "reports") },
      { href: "/app/taxes", label: "Taxes and bills", Icon: IconPercent, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/gst", label: "GST and invoices", Icon: IconReceipt, show: (me) => can(me, "settings.manage") && me.restaurant?.country === "IN" && takesOrders(me) },
      { href: "/app/accounting", label: "GST returns and Tally", Icon: IconBook, show: (me) => can(me, "reports.view") && has(me, "accounting_export") },
    ],
  },
  {
    title: "Restaurant",
    items: [
      { href: "/app/staff", label: "Staff", Icon: IconUsers, show: (me) => can(me, "staff.manage") },
      { href: "/app/roles", label: "Roles", Icon: IconLock, show: (me) => can(me, "staff.manage") },
      { href: "/app/branches", label: "Branches", Icon: IconMapPin, show: (me) => can(me, "branches.manage") },
      { href: "/app/print-studio", label: "Print studio", Icon: IconLayers, show: (me) => can(me, "settings.manage") },
      { href: "/app/order-standees", label: "Order standees", Icon: IconQr, show: (me) => can(me, "settings.manage") && has(me, "qr_menu", "qr_ordering") },
      { href: "/app/integrations", label: "Integrations", Icon: IconCard, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/printers", label: "Printers", Icon: IconPrint, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/bill-design", label: "Bill design", Icon: IconReceipt, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/apps", label: "Apps", Icon: IconDownload, show: (me) => can(me, "settings.manage") && takesOrders(me) },
      { href: "/app/devices", label: "Tills", Icon: IconScreen, show: (me) => can(me, "settings.manage") && has(me, "multi_pos") },
      { href: "/app/domain", label: "Domain", Icon: IconGlobe, show: (me) => can(me, "settings.manage") && has(me, "custom_domain") },
      { href: "/app/developers", label: "API and webhooks", Icon: IconKey, show: (me) => can(me, "api.manage") && has(me, "api") },
    ],
  },
  {
    // Plans with only the digital menu see what the full software adds; each opens the upgrade page.
    title: "Unlock full Restrodine",
    items: [
      { href: "/app/upgrade?to=pos", label: "POS and billing", Icon: IconRegister, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
      { href: "/app/upgrade?to=orders", label: "Table ordering", Icon: IconPhone, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
      { href: "/app/upgrade?to=kitchen", label: "Kitchen", Icon: IconFlame, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
      { href: "/app/upgrade?to=tables", label: "Tables", Icon: IconGrid, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
      { href: "/app/upgrade?to=reports", label: "Reports", Icon: IconChart, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
      { href: "/app/upgrade?to=inventory", label: "Inventory", Icon: IconLayers, locked: true, show: (me) => !!me.restaurant && !takesOrders(me) },
    ],
  },
  { title: "Account", items: [{ href: "/app/billing", label: "Billing", Icon: IconCard, show: (me) => can(me, "billing.manage") }] },
];
const BOTTOM: NavItem[] = [{ href: "/app/settings", label: "Settings", Icon: IconGear, show: (me) => can(me, "settings.manage") }];

function Banner({ me }: { me: Me }) {
  const r = me.restaurant;
  if (!r) return null;
  const payer = can(me, "billing.manage");
  const link = (text: string) => (payer ? <Link href="/app/billing" className="font-medium underline underline-offset-2">{text}</Link> : <span>Ask the owner to renew.</span>);
  if (r.status === "suspended")
    return <div role="alert" className="border-b border-bad/20 bg-bad-soft px-6 py-2.5 text-sm text-bad lg:px-8"><span className="font-medium">This restaurant is suspended.</span> {r.suspendedReason}</div>;
  if (r.status === "expired")
    return <div role="alert" className="border-b border-bad/20 bg-bad-soft px-6 py-2.5 text-sm text-bad lg:px-8"><span className="font-medium">Your subscription has ended.</span> Your data is safe. {link("Choose a plan to continue")}</div>;
  if (r.status === "past_due")
    return <div role="status" className="border-b border-warn/20 bg-warn-soft px-6 py-2.5 text-sm text-warn lg:px-8"><span className="font-medium">Your plan ran out on {new Date(r.currentPeriodEnd ?? "").toLocaleDateString("en-IN", { day: "numeric", month: "short" })}.</span> Renew in the next few days to avoid interruption. {link("Renew now")}</div>;
  return null;
}

function PlanPill({ me }: { me: Me | null }) {
  const r = me?.restaurant;
  if (!r) return null;
  const days = r.status === "trialing" ? daysUntil(r.trialEndsAt) : null;
  const text = r.status === "trialing" ? `Trial · ${days != null && days > 0 ? `${days} day${days === 1 ? "" : "s"} left` : "ends today"}` : STATUS[r.status]?.label;
  const inner = (
    <>
      <span className="text-muted">{r.plan.name}</span>
      <span className={`font-medium ${r.status === "trialing" ? "text-brand" : r.status === "active" ? "text-heading" : "text-bad"}`}>{text}</span>
    </>
  );
  const cls = "hidden h-8 items-center gap-2 rounded-md px-2.5 text-[13px] ring-1 ring-inset ring-line sm:inline-flex";
  return can(me, "billing.manage") ? <Link href="/app/billing" className={`${cls} hover:bg-subtle`}>{inner}</Link> : <span className={cls}>{inner}</span>;
}

// Pages that only make sense for plans that take orders. A digital-menu-only plan opening one by its
// address lands on the upgrade page instead of an error.
const ORDER_PAGES: Record<string, string> = {
  "/app/pos": "pos", "/app/register": "pos", "/app/expenses": "pos", "/app/coupons": "pos", "/app/taxes": "pos", "/app/gst": "pos",
  "/app/printers": "pos", "/app/bill-design": "pos", "/app/integrations": "pos", "/app/apps": "pos", "/app/devices": "pos",
  "/app/orders": "orders", "/app/ordering": "orders", "/app/kiosks": "orders", "/app/deliveries": "orders",
  "/app/kitchen": "kitchen", "/app/tables": "tables", "/app/reservations": "tables", "/app/waitlist": "tables",
  "/app/reports": "reports", "/app/today": "reports", "/app/accounting": "reports", "/app/customers": "reports", "/app/loyalty": "reports",
  "/app/feedback": "reports", "/app/messages": "reports", "/app/inventory": "inventory",
};

function PlanGate({ children }: { children: React.ReactNode }) {
  const { me } = useMe();
  const path = usePathname();
  const router = useRouter();
  const key = Object.keys(ORDER_PAGES).find((p) => path === p || path.startsWith(p + "/"));
  const blocked = !!key && !!me?.restaurant && !takesOrders(me);
  useEffect(() => {
    if (blocked && key) router.replace(`/app/upgrade?to=${ORDER_PAGES[key]}`);
  }, [blocked, key, router]);
  return blocked ? null : <>{children}</>;
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell
      area="Restaurant"
      groups={GROUPS}
      bottom={BOTTOM}
      tabs={["/app", "/app/pos", "/app/orders", "/app/tables"]}
      workspace={(me) => ({ name: me?.restaurant?.name ?? (me ? "No restaurant" : "…"), sub: me?.role?.name ?? "", logoUrl: me?.restaurant?.logoUrl })}
      banner={(me) => <Banner me={me} />}
      headerRight={(me) => <><DesktopSync /><InstallButton /><PlanPill me={me} /></>}
    >
      <PlanGate>{children}</PlanGate>
    </AppShell>
  );
}
