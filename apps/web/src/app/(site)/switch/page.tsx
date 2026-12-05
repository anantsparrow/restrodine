import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Switching to Restrodine",
  description: "Move your restaurant or cafe from another POS to Restrodine in a day. Free migration, no setup fee.",
};

const STEPS = [
  { when: "Day 1, 20 minutes", title: "Bring your menu over", body: "Upload your menu export or a spreadsheet, or a photo of the printed menu. Categories, sizes, add-ons and prices come across; you check and fix anything odd." },
  { when: "Day 1, 10 minutes", title: "Set taxes and print QR codes", body: "Pick your GST or VAT rates and bill details, add your tables, and print the QR sheet on A4." },
  { when: "Day 1", title: "Run a quiet shift side by side", body: "Keep your old system on for a lunch service. Bill on Restrodine, compare totals at the end, and get your staff used to the screens." },
  { when: "Day 2", title: "Switch over", body: "Import your customer list and loyalty balances, invite your staff with their own roles, and turn the old system off when you're ready." },
];

const MOVES = [
  ["Menu", "Categories, items, sizes, add-ons, prices, food type and short codes"],
  ["Customers", "Names, phone numbers, emails, birthdays and notes"],
  ["Taxes", "Rates per item and the default for new items"],
  ["Tables", "Areas and table names"],
];

const ASKED = [
  ["Do I need new hardware?", "No. Restrodine runs in the browser on the computer, tablet or phone you already have. It prints to the receipt printer you already use."],
  ["What if the internet goes down?", "The POS keeps billing offline and sends everything up when the connection is back."],
  ["Can you do the move for us?", "Yes, at no charge. Email us your export or spreadsheet and we load it and send you a checklist to review."],
  ["Is there a contract?", "No. You pay for a month or a year at a time and nothing renews on its own."],
];

export default function SwitchPage() {
  return (
    <div className="mx-auto max-w-[1120px] px-6 pb-24 pt-16">
      <h1 className="max-w-[720px] text-[40px] font-bold leading-[1.1] tracking-[-0.02em] text-heading">Switching from another POS takes a day, not a month.</h1>
      <p className="mt-4 max-w-[620px] text-[17px] leading-7 text-body">Your menu, customers and tables come with you. There&apos;s no setup fee, and if you&apos;d rather not do it yourself, we move everything over for free.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/signup" className="inline-flex h-10 items-center rounded-md bg-brand px-4 text-sm font-medium text-brand-ink shadow-control hover:bg-brand-hover">Start free trial</Link>
        <Link href="/contact" className="inline-flex h-10 items-center rounded-md px-4 text-sm font-medium text-heading ring-1 ring-inset ring-line-strong hover:bg-subtle">Ask us to move you</Link>
      </div>

      <section className="mt-20">
        <h2 className="text-[22px] font-semibold tracking-tight text-heading">How the move goes</h2>
        <ol className="mt-6 grid gap-x-10 gap-y-8 md:grid-cols-2">
          {STEPS.map((s) => (
            <li key={s.title} className="border-t border-line pt-5">
              <p className="text-[13px] font-medium text-brand">{s.when}</p>
              <h3 className="mt-1 text-[17px] font-semibold text-heading">{s.title}</h3>
              <p className="mt-1.5 text-[15px] leading-7 text-body">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-20 grid gap-10 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <h2 className="text-[22px] font-semibold tracking-tight text-heading">What comes with you</h2>
          <p className="mt-2 text-[15px] leading-7 text-body">Export from your current system as CSV or Excel. If it can&apos;t export, a clear photo of the menu works too.</p>
        </div>
        <dl className="divide-y divide-line border-y border-line">
          {MOVES.map(([k, v]) => (
            <div key={k} className="grid gap-1 py-4 sm:grid-cols-[140px_1fr]">
              <dt className="text-sm font-medium text-heading">{k}</dt>
              <dd className="text-sm text-body">{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-20 max-w-[760px]">
        <h2 className="text-[22px] font-semibold tracking-tight text-heading">Asked before switching</h2>
        <dl className="mt-6 space-y-6">
          {ASKED.map(([q, a]) => (
            <div key={q}>
              <dt className="text-[15px] font-semibold text-heading">{q}</dt>
              <dd className="mt-1 text-[15px] leading-7 text-body">{a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
