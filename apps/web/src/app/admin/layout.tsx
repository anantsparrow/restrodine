"use client";
import { AppShell, useMe, type NavGroup, type NavItem } from "@/components/app-shell";
import { IconCard, IconChart, IconGear, IconLayers, IconLock, IconMessage, IconPrint, IconQr, IconStore } from "@/components/icons";
import { Empty, Skeleton } from "@/components/ui";

const GROUPS: NavGroup[] = [
  { title: null, items: [{ href: "/admin", label: "Overview", Icon: IconChart, exact: true }] },
  {
    title: "Platform",
    items: [
      { href: "/admin/restaurants", label: "Restaurants", Icon: IconStore },
      { href: "/admin/standees", label: "Standees", Icon: IconQr },
      { href: "/admin/standee-orders", label: "Standee orders", Icon: IconPrint },
      { href: "/admin/plans", label: "Plans", Icon: IconLayers },
      { href: "/admin/payments", label: "Payments", Icon: IconCard },
      { href: "/admin/whatsapp", label: "WhatsApp", Icon: IconMessage },
    ],
  },
];
const BOTTOM: NavItem[] = [{ href: "/security", label: "Two-step sign-in", Icon: IconLock }, { href: "/admin/settings", label: "Settings", Icon: IconGear }];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell area="Platform admin" groups={GROUPS} bottom={BOTTOM} workspace={() => ({ name: "Restrodine", sub: "Platform admin" })}>
      <AdminGate>{children}</AdminGate>
    </AppShell>
  );
}

function AdminGate({ children }: { children: React.ReactNode }) {
  const { me } = useMe();
  if (!me) return <Skeleton className="h-9 w-48" />;
  if (!me.user.isSuperadmin) return <Empty title="Platform admins only">This area is for the people who run Restrodine.</Empty>;
  return <>{children}</>;
}
