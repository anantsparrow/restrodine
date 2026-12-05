import type { Metadata } from "next";
import { company } from "@/lib/company";

export const metadata: Metadata = { title: "Contact · Restrodine" };
export const dynamic = "force-dynamic";

export default function ContactPage() {
  const c = company();
  const rows: [string, React.ReactNode][] = [
    ["Support and sales", <a key="e" href={`mailto:${c.email}`} className="text-brand underline underline-offset-2">{c.email}</a>],
    ...(c.phone ? [["Phone", <a key="p" href={`tel:${c.phone.replace(/\s/g, "")}`} className="text-brand underline underline-offset-2">{c.phone}</a>] as [string, React.ReactNode]] : []),
    ["Company", c.legalName],
    ["Registered office", c.address],
    ...(c.gstin ? [["GSTIN", c.gstin] as [string, React.ReactNode]] : []),
    ["Privacy and grievances", <span key="g">{c.grievanceName}, <a href={`mailto:${c.grievanceEmail}`} className="text-brand underline underline-offset-2">{c.grievanceEmail}</a></span>],
  ];
  return (
    <div className="mx-auto max-w-[760px] px-6 pb-24 pt-14">
      <h1 className="text-[32px] font-semibold tracking-tight text-heading">Contact</h1>
      <p className="mt-3 text-[15px] leading-7 text-body">Questions about Restrodine, a bill, or setting up your restaurant: write to us and a person replies, usually within one working day.</p>
      <dl className="mt-8 divide-y divide-line border-y border-line">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-1 py-4 sm:grid-cols-[200px_1fr]">
            <dt className="text-sm text-muted">{k}</dt>
            <dd className="text-[15px] text-heading">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
