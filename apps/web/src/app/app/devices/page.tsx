"use client";
import { has, useMe } from "@/components/app-shell";
import { Tills } from "@/components/devices";
import { PageHeader } from "@/components/ui";

export default function DevicesPage() {
  const { me } = useMe();
  return (
    <div>
      <PageHeader title="Tills" description="The counters and devices that take payments. Kiosks have their own page." />
      <div className="space-y-6">
        {has(me, "multi_pos") && <Tills />}
      </div>
    </div>
  );
}
