import type { ReactNode } from "react";

export function LegalPage({ title, updated, intro, children }: { title: string; updated: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-[760px] px-6 pb-24 pt-14">
      <h1 className="text-[32px] font-semibold tracking-tight text-heading">{title}</h1>
      <p className="mt-2 text-sm text-muted">Last updated {updated}</p>
      {intro && <div className="mt-6 text-[15px] leading-7 text-body">{intro}</div>}
      <div className="legal mt-8 space-y-8 text-[15px] leading-7 text-body [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-heading [&_li]:mt-1 [&_ul]:list-disc [&_ul]:pl-5 [&_a]:text-brand [&_a]:underline [&_a]:underline-offset-2">
        {children}
      </div>
    </article>
  );
}
