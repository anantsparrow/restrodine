"use client";
import { Kiosks } from "@/components/devices";
import { PageHeader } from "@/components/ui";

export default function KiosksPage() {
  return (
    <div>
      <PageHeader title="Kiosks" description="Touch screens where walk-in guests order, pay by UPI or at the counter, and get an order number." />
      <Kiosks />
    </div>
  );
}
