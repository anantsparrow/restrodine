"use client";
import { AppShell, useMe, type NavGroup } from "@/components/app-shell";
import { IconHome, IconQr } from "@/components/icons";
import { Empty, Skeleton } from "@/components/ui";

const GROUPS: NavGroup[] = [
  { title: null, items: [{ href: "/sales", label: "Home", Icon: IconHome, exact: true }, { href: "/sales/link", label: "Set up a standee", Icon: IconQr }] },
];

/** Restrodine's sales team: sign up restaurants and link standees, usually from a phone at the restaurant. */
export default function SalesLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell area="Sales" groups={GROUPS} workspace={() => ({ name: "Restrodine", sub: "Sales" })}>
      <SalesGate>{children}</SalesGate>
    </AppShell>
  );
}

function SalesGate({ children }: { children: React.ReactNode }) {
  const { me } = useMe();
  if (!me) return <Skeleton className="h-9 w-48" />;
  if (!me.user.isSales && !me.user.isSuperadmin) return <Empty title="Sales team only">This area is for Restrodine&apos;s sales team. Ask an admin to add you.</Empty>;
  return <>{children}</>;
}
