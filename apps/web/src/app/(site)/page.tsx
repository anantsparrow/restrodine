import Link from "next/link";
import { Evening } from "@/components/evening";
import { TicketRail } from "@/components/marketing";
import { money } from "@/lib/format";
import { getPublicPlans } from "@/lib/server";

/** The feature list, set like a menu card. Each line shows the cheapest plan that includes it. */
const MENU: { title: string; items: [string, string | null][] }[] = [
  { title: "At the table", items: [["Order from the table with a QR code", "qr_ordering"], ["Pay online into your own Razorpay or Stripe", "online_payments"], ["Call a waiter or ask for the bill", "waiter_requests"], ["Book a table online and get a confirmation", "reservations"]] },
  { title: "In the kitchen", items: [["Kitchen tickets, printed or on a screen", "kot"], ["Kitchen screen with ticket timers", "kitchen_display"], ["Separate tickets for the bar, tandoor and grill", "multi_kitchen"], ["Recipes that take stock as dishes sell", "inventory"]] },
  { title: "At the counter", items: [["Billing for dine-in, takeaway and delivery", "pos"], ["GST bills with CGST and SGST shown", null], ["Cash drawer with a shift close", "cash_register"], ["A screen facing the guest with the UPI code", "customer_display"], ["Several tills at one branch", "multi_pos"], ["Delivery orders, drivers and cash on delivery", "delivery"]] },
  { title: "Running the business", items: [["Sales by day, hour, dish and staff", "reports"], ["Exports for your accountant", "report_export"], ["Guest history and what they usually order", "customers"], ["Expenses against the day's takings", "expenses"], ["More than one branch under one login", "multi_branch"]] },
];

const FAQ: [string, string][] = [
  ["Do I need to buy hardware?", "No. Restrodine runs in the browser on the phones, tablets and computers you already have. Kitchen tickets and bills print on any receipt printer your computer can print to."],
  ["Does it make GST bills?", "Yes. Set your tax rates once and every bill shows the taxable value, CGST and SGST, rounding, and a bill number that runs without gaps through the financial year."],
  ["Where does the money from online payments go?", "Straight to your own Razorpay or Stripe account. Restrodine never holds your money."],
  ["Can staff use their own phones?", "Yes. Each person gets their own login and a role, so a waiter takes orders, a cashier settles bills and a chef only sees the kitchen."],
  ["What happens when the trial ends?", "Pick a plan to carry on. If you don't, nothing is deleted, and your account opens again the moment you subscribe."],
];

export default async function Landing() {
  const { plans: all } = await getPublicPlans();
  // Cheapest first, comparing a yearly-only plan by a twelfth of its year.
  const perMonth = (p: (typeof all)[number]) => p.priceMonthly ?? (p.priceYearly != null ? p.priceYearly / 12 : 0);
  const plans = [...all].sort((a, b) => perMonth(a) - perMonth(b));
  const trial = plans.find((p) => p.isDefault)?.trialDays ?? 0;
  // Plans that run the restaurant (billing), not the menu-only plan. With one such plan every feature is in it,
  // so the feature list doesn't name a plan on each line.
  const full = plans.filter((p) => p.features.includes("pos"));
  const startsOn = (feature: string | null) =>
    full.length < 2 ? null : (feature === null ? full[0]?.name : full.find((p) => p.features.includes(feature))?.name) ?? null;

  return (
    <>
      <section className="overflow-hidden bg-[#eef1f0]">
        <div className="mx-auto max-w-[1160px] px-6 pt-20 pb-14 sm:pt-24">
          <h1 className="max-w-[780px] text-[42px] leading-[1.05] font-semibold tracking-[-0.035em] text-heading sm:text-[64px]">
            Software for restaurants that get busy.
          </h1>
          <p className="mt-6 max-w-[560px] text-[18px] leading-[1.55] text-ink">
            Orders from the table, the counter and delivery reach the right kitchen screen at once. Bills, stock and the night&apos;s cash count add themselves up as you go.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
            <Link href="/signup" className="inline-flex h-11 items-center rounded-lg bg-brand px-5 text-[15px] font-medium text-brand-ink shadow-control hover:bg-brand-hover">Start your free trial</Link>
            <Link href="/pricing" className="text-[15px] font-medium text-heading underline decoration-line-strong underline-offset-4 hover:decoration-heading">See pricing</Link>
          </div>
          <p className="mt-4 text-[13px] text-muted">{trial ? `${trial} days free, no card needed.` : "No card needed."} Works on the phones and tablets you have.</p>
        </div>
        <TicketRail />
      </section>

      <section id="evening" className="scroll-mt-16 border-b border-line">
        <div className="mx-auto max-w-[1160px] px-6 py-24">
          <h2 className="max-w-[560px] text-[34px] leading-[1.1] font-semibold tracking-[-0.025em] text-heading">Follow one order through a Friday night.</h2>
          <p className="mt-4 max-w-[520px] text-[16px] leading-relaxed text-muted">Table 6 orders two masala dosas and a filter coffee. Pick a moment to see what each person sees.</p>
          <Evening />
        </div>
      </section>

      <section id="features" className="scroll-mt-16 border-b border-line bg-[#eef1f0]">
        <div className="mx-auto max-w-[1160px] px-6 py-24">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <h2 className="max-w-[560px] text-[34px] leading-[1.1] font-semibold tracking-[-0.025em] text-heading">{full.length < 2 ? "Everything in it, in one plan." : "Everything in it, and the plan each part comes with."}</h2>
            {plans.length > 0 && <Link href="/pricing" className="text-[15px] font-medium text-heading underline decoration-line-strong underline-offset-4 hover:decoration-heading">{full.length < 2 ? "See pricing" : "Compare plans in detail"}</Link>}
          </div>
          <div className="mt-12 grid gap-x-16 gap-y-12 rounded-2xl bg-bg px-8 py-10 shadow-[0_1px_2px_rgb(20_30_28/0.06)] ring-1 ring-[#dfe4e3] sm:px-12 md:grid-cols-2">
            {MENU.map((sec) => (
              <div key={sec.title}>
                <h3 className="border-b border-heading pb-2 text-[17px] font-semibold text-heading">{sec.title}</h3>
                <ul className="mt-3">
                  {sec.items.map(([label, key]) => {
                    const plan = startsOn(key);
                    return (
                      <li key={label} className="flex items-baseline gap-2 py-[7px] text-[15px]">
                        <span className="text-ink">{label}</span>
                        {plan && (
                          <>
                            <span className="min-w-6 flex-1 translate-y-[-3px] border-b border-dotted border-line-strong" aria-hidden="true" />
                            <span className="shrink-0 text-[13px] text-muted"><span className="sr-only">Included from </span>{plan}</span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {plans.length > 0 && (
        <section id="pricing" className="scroll-mt-16 border-b border-line">
          <div className="mx-auto max-w-[1160px] px-6 py-24">
            <h2 className="text-[34px] leading-[1.1] font-semibold tracking-[-0.025em] text-heading">{plans.some((p) => p.priceMonthly != null) ? "One monthly price per restaurant." : "One yearly price per restaurant."}</h2>
            <p className="mt-3 max-w-[520px] text-[16px] text-muted">Every member of staff, phone and tablet is included.</p>
            <div className={`mt-12 grid border-y border-line md:divide-x md:divide-line ${plans.length >= 3 ? "md:grid-cols-3" : plans.length === 2 ? "md:grid-cols-2" : ""}`}>
              {plans.map((p) => (
                <div key={p.id} className="border-b border-line py-8 last:border-b-0 md:border-b-0 md:px-8 md:first:pl-0 md:last:pr-0">
                  <p className="text-[17px] font-semibold text-heading">{p.name}</p>
                  <p className="mt-1 min-h-[40px] text-[14px] leading-snug text-muted">{p.description}</p>
                  <p className="mt-6 flex items-baseline gap-1.5">
                    <span className="text-[34px] font-semibold tracking-[-0.03em] text-heading tabular-nums">{p.priceMonthly != null ? money(p.priceMonthly, p.currency) : p.priceYearly != null ? money(p.priceYearly, p.currency) : "Ask us"}</span>
                    {p.priceMonthly != null ? <span className="text-[14px] text-muted">a month</span> : p.priceYearly != null && <span className="text-[14px] text-muted">a year</span>}
                  </p>
                  <Link href="/signup" className={`mt-6 inline-flex h-10 items-center rounded-lg px-4 text-[14px] font-medium ${p.isDefault ? "bg-brand text-brand-ink hover:bg-brand-hover" : "bg-bg text-heading ring-1 ring-line-strong hover:bg-subtle"}`}>
                    {p.trialDays > 0 ? `Try ${p.name} free for ${p.trialDays} days` : `Choose ${p.name}`}
                  </Link>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="border-b border-line">
        <div className="mx-auto grid max-w-[1160px] gap-10 px-6 py-24 lg:grid-cols-[1fr_1.6fr]">
          <h2 className="text-[34px] leading-[1.1] font-semibold tracking-[-0.025em] text-heading">Questions owners ask before they switch.</h2>
          <div className="divide-y divide-line border-y border-line">
            {FAQ.map(([q, a]) => (
              <details key={q} className="group py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-[16px] font-medium text-heading [&::-webkit-details-marker]:hidden">
                  {q}
                  <svg viewBox="0 0 16 16" className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
                </summary>
                <p className="mt-2.5 max-w-[620px] text-[15px] leading-relaxed text-muted">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section>
        <div className="mx-auto flex max-w-[1160px] flex-wrap items-end justify-between gap-8 px-6 py-24">
          <div>
            <h2 className="max-w-[640px] text-[34px] leading-[1.1] font-semibold tracking-[-0.025em] text-heading">Set it up this afternoon, use it at dinner.</h2>
            <p className="mt-3 max-w-[520px] text-[16px] text-muted">Add your menu, print the table codes and invite your staff. Everything on your plan is open during the trial.</p>
          </div>
          <Link href="/signup" className="inline-flex h-11 items-center rounded-lg bg-brand px-5 text-[15px] font-medium text-brand-ink shadow-control hover:bg-brand-hover">Create your restaurant</Link>
        </div>
      </section>
    </>
  );
}
