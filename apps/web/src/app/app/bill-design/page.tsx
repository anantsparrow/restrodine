"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { BillPaper, DEFAULT_BILL_STYLE, type BillDoc, type BillStyle } from "@/components/bill-paper";
import { IconLock } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Field, Input, PageHeader, Segmented, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, useApi, useFormError } from "@/lib/client";

/** The look-related bill settings (the rest of billing_settings is on Taxes and bills and is sent back untouched). */
interface Settings {
  billHeader: string; billFooter: string; printLogo: boolean; upiId: string; payAtTable: boolean;
  billQr: QR; billQrLabel: string; billQrUrl: string; showCashier: boolean; showGuest: boolean; showTaxBase: boolean; showSac: boolean;
  [k: string]: unknown;
}
type QR = "order" | "review" | "menu" | "upi" | "custom" | "none";
const QRS: { value: QR; label: string; words: string; hint: string }[] = [
  { value: "order", label: "Pay and rate (the guest's bill)", words: "Scan to rate your visit", hint: "Opens this bill on the guest's phone. They can pay what's due and rate their visit." },
  { value: "review", label: "Google review", words: "Scan to review us on Google", hint: "Opens your Google review page." },
  { value: "menu", label: "Our menu", words: "Scan to see our menu", hint: "Opens your digital menu, so guests can come back and order." },
  { value: "upi", label: "UPI payment", words: "Scan to pay by UPI", hint: "Opens the guest's UPI app with the amount due. Only printed while something is due." },
  { value: "custom", label: "Your own link", words: "", hint: "Any link: Instagram, a loyalty form, your website." },
  { value: "none", label: "No QR code", words: "", hint: "Bills end with the footer." },
];
interface BillingData { settings: Settings; taxId: string | null; country: string; googleReview: boolean }
interface QrReady { onlinePlan: boolean; gateway: boolean; feedbackPlan: boolean; feedbackOn: boolean; googleReviewUrl: string | null }
interface StyleData {
  style: BillStyle;
  qr: QrReady;
  restaurant: { name: string; address: string | null; phone: string | null; legalName: string | null; fssai: string | null; gstin: string | null; scheme: string; country: string; timezone: string; currency: string; logoUrl: string | null; docType: string };
}

function Row({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-6 py-3 first:pt-0 last:pb-0"><div className="min-w-0"><p className="text-sm font-medium text-heading">{title}</p>{hint && <p className="text-[13px] text-muted">{hint}</p>}</div>{children}</div>;
}

export default function BillDesignPage() {
  const { data: billing, reload: reloadBilling } = useApi<BillingData>("/billing-settings");
  const { data: styleData, reload: reloadStyle } = useApi<StyleData>("/bill-style");
  const [s, setS] = useState<Settings | null>(null);
  const [st, setSt] = useState<BillStyle | null>(null);
  const [paper, setPaper] = useState<"80" | "a4">("80");
  const [sample, setSample] = useState<"table" | "takeaway">("takeaway");
  const [due, setDue] = useState<"paid" | "due">("paid");
  const [google, setGoogle] = useState("");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  useEffect(() => { if (billing) setS(billing.settings); }, [billing]);
  useEffect(() => { if (styleData) { setSt({ ...DEFAULT_BILL_STYLE, ...styleData.style }); setGoogle(styleData.qr.googleReviewUrl ?? ""); } }, [styleData]);
  if (!billing || !styleData || !s || !st) return <div className="space-y-4"><Skeleton className="h-10 w-48" /><Skeleton className="h-96" /></div>;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const setStyle = (v: Partial<BillStyle>) => setSt({ ...st, ...v });
  const india = billing.country === "IN";
  const re = styleData.restaurant;
  const kinds = QRS.filter((q) => q.value !== "upi" || india);
  const q = QRS.find((x) => x.value === s.billQr) ?? QRS[0];
  const qr = styleData.qr;
  // The Google review link is kept with the Feedback settings, which come with the Feedback part of the plan.
  const reviewBlocked = !qr.feedbackPlan;
  const googleChanged = google.trim() !== (qr.googleReviewUrl ?? "");

  async function save() {
    if (!s || !st || !billing) return;
    err.clear();
    setBusy(true);
    try {
      // The review link first: a Google review QR can only be saved once there is a link.
      if (s.billQr === "review" && qr.feedbackPlan && googleChanged) {
        await api("/feedback-settings", { method: "PUT", body: { enabled: qr.feedbackOn, googleReviewUrl: google.trim() } });
      }
      // Everything else in the bill settings goes back as it was loaded.
      await api("/billing-settings", { method: "PUT", body: { ...s, taxId: billing.taxId ?? "" } });
      await api("/bill-style", { method: "PUT", body: st });
      toast("Saved. New bills and reprints use this design.");
      void reloadBilling();
      void reloadStyle();
    } catch (e) { err.set(e); } finally { setBusy(false); }
  }
  function discard() {
    setS(billing!.settings);
    setSt({ ...DEFAULT_BILL_STYLE, ...styleData!.style });
    setGoogle(styleData!.qr.googleReviewUrl ?? "");
  }

  const required = [
    "Restaurant name and address",
    india ? "GSTIN and legal name, if you've added one" : "Tax registration number, if you've added one",
    ...(india ? ["FSSAI licence number, if you've added one"] : []),
    india ? "Bill type: Bill, Tax invoice or Bill of supply" : "Bill type",
    "Bill number and date",
    "Each item with quantity and amount",
    "Each tax with its rate, and the total",
    "\"Duplicate copy\" on reprints",
    ...(india ? ["A business guest's GSTIN on B2B bills"] : []),
  ];

  return (
    <div className="pb-24">
      <PageHeader title="Bill design" description="How guests' bills look: printed on the receipt printer, from the browser, and the PDF sent on WhatsApp. Kitchen tickets have their own style under Printers." />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card title="Always on the bill" description={<>Tax rules expect these on bills, so they can't be switched off here. Change the details in <Link href="/app/settings" className="text-brand hover:underline">Settings</Link>{india && <> and <Link href="/app/gst" className="text-brand hover:underline">GST and invoices</Link></>}.</>}>
            <ul className="grid gap-x-6 gap-y-2 text-sm text-body sm:grid-cols-2">
              {required.map((r) => <li key={r} className="flex items-center gap-2"><IconLock className="size-3.5 shrink-0 text-muted" />{r}</li>)}
            </ul>
            <p className="mt-4 text-[13px] text-muted">{india ? "GSTIN and FSSAI are optional: leave them empty if you don't have them and they're simply left off the bill. " : "The tax number is optional: without one it's simply left off the bill. "}Without a {india ? "GSTIN" : "tax number"}, the bill is titled BILL instead of TAX INVOICE.</p>
          </Card>

          <Card title="Top of the bill">
            <div className="divide-y divide-line">
              <Row title="Logo" hint={<>Your logo from <Link href="/app/settings" className="text-brand hover:underline">Settings</Link>, above the name. Receipt printers print it in black and white.</>}>
                <Switch checked={s.printLogo} onChange={(v) => set("printLogo", v)} label="Logo" />
              </Row>
              <Row title="Restaurant name size"><Segmented label="Restaurant name size" value={st.nameSize} onChange={(v) => setStyle({ nameSize: v })} options={[{ value: "large", label: "Large" }, { value: "normal", label: "Normal" }]} /></Row>
              <Row title="Phone number" hint="Your restaurant's phone, under the address."><Switch checked={st.phone} onChange={(v) => setStyle({ phone: v })} label="Phone number" /></Row>
              <div className="pt-3"><Field id="hdr" label="Extra lines at the top" hint="Under the address, like your website or opening hours."><Textarea id="hdr" rows={2} value={s.billHeader} onChange={(e) => set("billHeader", e.target.value)} maxLength={300} /></Field></div>
            </div>
          </Card>

          <Card title="Order details">
            <div className="divide-y divide-line">
              <div className="space-y-1.5 pb-3">
                <Segmented label="Token number on the bill" value={st.token} onChange={(v) => setStyle({ token: v })} options={[{ value: "off", label: "No token" }, { value: "takeaway", label: "Takeaway and delivery" }, { value: "all", label: "Every order" }]} />
                <p className="text-[13px] text-muted">The order number printed big, so the guest knows which number to listen for. Tokens on kitchen tickets are set separately under <Link href="/app/printers" className="text-brand hover:underline">Printers</Link>.</p>
              </div>
              <Row title="Who served" hint={"\"Served by\" and the staff member's name."}><Switch checked={s.showCashier} onChange={(v) => set("showCashier", v)} label="Who served" /></Row>
              <Row title="Guest's name and phone" hint="When the order has them. Delivery bills always show them."><Switch checked={s.showGuest} onChange={(v) => set("showGuest", v)} label="Guest's name and phone" /></Row>
            </div>
          </Card>

          <Card title="Items">
            <div className="divide-y divide-line">
              <Row title="Add-ons under each item" hint="Like + Extra cheese. Their price is always in the item's amount."><Switch checked={st.addOns} onChange={(v) => setStyle({ addOns: v })} label="Add-ons under each item" /></Row>
              <Row title="Rate column" hint="The price of one, next to the quantity, on receipt paper. A4 bills always have it."><Switch checked={st.rate} onChange={(v) => setStyle({ rate: v })} label="Rate column" /></Row>
              <Row title="Total items" hint="How many items, under the list."><Switch checked={st.itemCount} onChange={(v) => setStyle({ itemCount: v })} label="Total items" /></Row>
            </div>
          </Card>

          <Card title="Totals and payment">
            <div className="divide-y divide-line">
              <Row title="Amount each tax is on" hint={"Like \"CGST 2.5% on 1,124.00\"."}><Switch checked={s.showTaxBase} onChange={(v) => set("showTaxBase", v)} label="Amount each tax is on" /></Row>
              {india && <Row title="SAC code" hint="Restaurant service code 996331, on bills with a GSTIN. Required if your yearly turnover is above ₹5 crore."><Switch checked={s.showSac} onChange={(v) => set("showSac", v)} label="SAC code" /></Row>}
              <Row title={"\"You saved\" line"} hint="Under the total, when the bill has a discount or coupon."><Switch checked={st.savings} onChange={(v) => setStyle({ savings: v })} label="You saved line" /></Row>
              <Row title="How it was paid" hint="Paid by cash, card or UPI, with cash given and change. A balance still due is always shown."><Switch checked={st.payments} onChange={(v) => setStyle({ payments: v })} label="How it was paid" /></Row>
            </div>
          </Card>

          <Card title="Bottom of the bill">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="qr" label="QR code" error={err.field("billQr")} hint={q.hint}>
                <Select id="qr" value={s.billQr} onChange={(e) => set("billQr", e.target.value as QR)}>
                  {kinds.map((k) => k.value === "review" && reviewBlocked && s.billQr !== "review"
                    ? <option key={k.value} value={k.value} disabled>{k.label} (needs Feedback in your plan)</option>
                    : <option key={k.value} value={k.value}>{k.label}</option>)}
                </Select>
              </Field>
              {s.billQr !== "none" && (
                <Field id="qrlabel" label="Words above the QR" error={err.field("billQrLabel")} hint={s.billQr === "custom" ? "Say what scanning does." : "Leave empty for the usual words."}>
                  <Input id="qrlabel" value={s.billQrLabel} onChange={(e) => set("billQrLabel", e.target.value)} maxLength={60} placeholder={q.words || "Like: Follow us on Instagram"} />
                </Field>
              )}
              {s.billQr === "custom" && (
                <Field id="qrurl" label="Link" error={err.field("billQrUrl")}>
                  <Input id="qrurl" value={s.billQrUrl} onChange={(e) => set("billQrUrl", e.target.value.trim())} maxLength={300} placeholder="https://instagram.com/yourcafe" />
                </Field>
              )}
              {s.billQr === "review" && (reviewBlocked ? (
                <div className="sm:col-span-2"><Banner tone="warn">Google review links come with Feedback, which isn&apos;t in your plan. Choose another QR code.</Banner></div>
              ) : (
                <div className="sm:col-span-2">
                  <Field id="google" label="Google review link" error={err.field("googleReviewUrl")} hint="From your Google Business Profile: Ask for reviews, then copy the link. Also used by Feedback.">
                    <Input id="google" value={google} onChange={(e) => setGoogle(e.target.value)} maxLength={500} placeholder="https://g.page/r/..." />
                  </Field>
                </div>
              ))}
              {s.billQr === "upi" && (
                <div className="sm:col-span-2">
                  <Field id="bd-upi2" label="UPI ID" error={err.field("upiId")} hint="Guests pay straight to this UPI ID. The QR carries the amount due and the bill number.">
                    <Input id="bd-upi2" value={s.upiId} onChange={(e) => set("upiId", e.target.value.trim())} maxLength={100} placeholder="yourcafe@okaxis" className="font-mono" />
                  </Field>
                </div>
              )}
              {s.billQr === "menu" && <p className="text-[13px] text-muted sm:col-span-2">Links to your menu page, on your own domain if you have one.</p>}
              {s.billQr === "order" && <div className="sm:col-span-2"><PayAndRate s={s} set={set} india={india} qr={styleData.qr} err={err} /></div>}
              <div className="sm:col-span-2"><Field id="ftr" label="Footer" hint="Like Thank you, visit again!"><Textarea id="ftr" rows={2} value={s.billFooter} onChange={(e) => set("billFooter", e.target.value)} maxLength={300} /></Field></div>
            </div>
          </Card>
          {err.general && <Banner tone="bad">{err.general}</Banner>}
        </div>

        <div className="space-y-3 xl:sticky xl:top-4">
          <div className="flex flex-wrap gap-2">
            <Segmented label="Paper" value={paper} onChange={setPaper} options={[{ value: "80", label: "80 mm" }, { value: "a4", label: "A4" }]} />
            <Segmented label="Sample order" value={sample} onChange={setSample} options={[{ value: "takeaway", label: "Takeaway" }, { value: "table", label: "Table" }]} />
            <Segmented label="Payment" value={due} onChange={setDue} options={[{ value: "paid", label: "Paid" }, { value: "due", label: "Not paid yet" }]} />
          </div>
          <div className="max-h-[calc(100vh-8rem)] overflow-auto rounded-md bg-subtle p-4">
            <div className={paper === "a4" ? "origin-top-left scale-[0.47]" : ""} style={paper === "a4" ? { height: 0 } : undefined}>
              <BillPaper doc={sampleDoc(s, st, re, sample === "table", due === "due", google.trim(), q)} narrow={paper === "80"} />
            </div>
            {paper === "a4" && <div style={{ height: 520 }} aria-hidden="true" />}
          </div>
          <p className="text-[12px] text-muted">A made-up order with your restaurant's details. The receipt printer and the PDF print the same lines.</p>
        </div>
      </div>

      <div className="no-print fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg/95 backdrop-blur lg:left-[var(--sidebar,0px)]">
        <div className="flex justify-end gap-2 px-6 py-3 lg:px-8">
          <Button onClick={() => setSt({ ...DEFAULT_BILL_STYLE })}>Use the standard layout</Button>
          <Button onClick={discard}>Discard changes</Button>
          <Button variant="primary" busy={busy} onClick={() => void save()}>Save</Button>
        </div>
      </div>
    </div>
  );
}

/** What the "Pay and rate" QR lets guests do, and what each part needs, set up right here where it can be. */
function PayAndRate({ s, set, india, qr, err }: { s: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void; india: boolean; qr: QrReady; err: ReturnType<typeof useFormError> }) {
  const online = qr.onlinePlan && qr.gateway;
  const upi = india && s.upiId.trim() !== "";
  const link = "text-brand hover:underline";
  return (
    <div className="space-y-4 rounded-md bg-subtle px-4 py-4">
      <div>
        <p className="text-sm font-medium text-heading">What guests can do with this QR</p>
        <p className="text-[13px] text-muted">It opens the guest&apos;s own bill on their phone. {s.billQrLabel.trim() ? "" : "The words above it change by themselves: \"Scan to pay and rate us\" while something is due, \"Scan to rate your visit\" once it's paid."}</p>
      </div>

      <div className="space-y-3 border-t border-line pt-3">
        <div className="flex items-start justify-between gap-4">
          <div><p className="text-sm font-medium text-heading">1. Pay the bill</p><p className="text-[13px] text-muted">Let guests pay what&apos;s due from their phone.</p></div>
          <Switch checked={s.payAtTable} onChange={(v) => set("payAtTable", v)} label="Let guests pay from their phone" />
        </div>
        {s.payAtTable ? (
          <div className="space-y-3 pl-3">
            {india && (
              <Field id="bd-upi" label="UPI ID" error={err.field("upiId")} hint="Guests pay straight to this UPI ID with any UPI app. Leave empty to not offer UPI.">
                <Input id="bd-upi" value={s.upiId} onChange={(e) => set("upiId", e.target.value.trim())} maxLength={100} placeholder="yourcafe@okaxis" className="font-mono" />
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="text-heading">Card and online payment</span>
              {!qr.onlinePlan ? <Badge>Not in your plan</Badge> : qr.gateway ? <Badge tone="ok">Connected</Badge> : <Badge tone="warn">Not connected</Badge>}
              {qr.onlinePlan && !qr.gateway && <span className="text-muted">Connect Razorpay or Stripe under <Link href="/app/ordering" className={link}>Ordering</Link>.</span>}
            </div>
            {!upi && !online && <Banner tone="warn">Guests can open their bill but have no way to pay yet. {india ? "Add a UPI ID above or connect" : "Connect"} a payment gateway.</Banner>}
          </div>
        ) : <p className="pl-3 text-[13px] text-muted">Off: guests can see their bill, but pay at the counter.</p>}
      </div>

      <div className="space-y-2 border-t border-line pt-3">
        <p className="text-sm font-medium text-heading">2. Rate the visit</p>
        <div className="flex flex-wrap items-center gap-2 pl-3 text-[13px]">
          {!qr.feedbackPlan ? <><Badge>Not in your plan</Badge><span className="text-muted">The QR shows the bill{s.payAtTable ? " and payment" : ""} only.</span></>
            : qr.feedbackOn ? <><Badge tone="ok">On</Badge><span className="text-muted">Once the bill is paid, guests rate the food and service. Happy guests are sent to your Google review page. Change it under <Link href="/app/feedback" className={link}>Feedback</Link>.</span></>
            : <><Badge tone="warn">Off</Badge><span className="text-muted">Turn ratings on under <Link href="/app/feedback" className={link}>Feedback</Link>.</span></>}
        </div>
      </div>
    </div>
  );
}

/** A made-up order, laid out exactly as the server would hand it to the bill: the preview. */
function sampleDoc(s: Settings, st: BillStyle, re: StyleData["restaurant"], table: boolean, unpaid: boolean, google: string, q: (typeof QRS)[number]): BillDoc {
  const india = re.country === "IN";
  const line = (id: string, name: string, unitPrice: number, quantity: number, extra: { variant?: string; modifiers?: { name: string; price: number }[] } = {}) =>
    ({ id, kotId: "k", name, variant: extra.variant ?? null, modifiers: extra.modifiers ?? [], unitPrice, quantity, note: null, lineTotal: unitPrice * quantity, voided: false });
  const items = [
    line("1", "Paneer Tikka", 30000, 1, { modifiers: [{ name: "Extra mint chutney", price: 2000 }] }),
    line("2", "Butter Naan", 6000, 3),
    line("3", "Dal Makhani", 18000, 1, { variant: "Half" }),
  ];
  const subtotal = items.reduce((n, i) => n + i.lineTotal, 0); // 66,000
  const discount = Math.round(subtotal * 0.1);
  const taxable = subtotal - discount;
  const taxes = india
    ? [{ name: "CGST", rateBp: 250, base: taxable, amount: Math.round(taxable * 0.025) }, { name: "SGST", rateBp: 250, base: taxable, amount: Math.round(taxable * 0.025) }]
    : [{ name: "Tax", rateBp: 500, base: taxable, amount: Math.round(taxable * 0.05) }];
  const raw = taxable + taxes.reduce((n, t) => n + t.amount, 0);
  const total = Math.round(raw / 100) * 100;
  // When the QR prints, as the server decides it (billQR): a UPI QR only while something is due, a review
  // QR only with a link, a custom one only with a link.
  const qrOn = s.billQr === "order" || s.billQr === "menu" || (s.billQr === "review" && google !== "") || (s.billQr === "custom" && s.billQrUrl !== "")
    || (s.billQr === "upi" && unpaid && s.upiId !== "");
  const orderWords = !unpaid ? "Scan to rate your visit" : s.payAtTable ? "Scan to pay and rate us" : "Scan to see your bill and rate us";
  const words = s.billQrLabel || (s.billQr === "order" ? orderWords : s.billQr === "custom" ? "Scan me" : q.words);
  const token = st.token === "all" || (st.token === "takeaway" && !table);
  return {
    restaurant: { name: re.name, branch: "", address: re.address, phone: st.phone ? re.phone : null, taxId: re.gstin, country: re.country, timezone: re.timezone, logoUrl: s.printLogo ? re.logoUrl : null },
    order: { number: 42, type: table ? "dine_in" : "takeaway", status: "completed", table: table ? "T4" : null, customerName: s.showGuest ? "Rahul" : null, customerPhone: s.showGuest ? "9876543210" : null,
      cashier: s.showCashier ? "Ravi" : null, createdAt: new Date().toISOString() },
    items, currency: re.currency, header: s.billHeader, footer: s.billFooter,
    payUrl: qrOn ? "https://restrodine.net/r/sample" : undefined, qrLabel: qrOn ? words : undefined, taxBase: s.showTaxBase,
    docType: re.docType, duplicate: false, token: token ? 42 : 0, style: st,
    gst: { gstin: re.gstin, legalName: re.legalName, fssai: re.fssai, scheme: re.scheme, sac: india && re.gstin && s.showSac ? "996331" : null, stateCode: "", state: "", customerGstin: null, customerCompany: null },
    bill: {
      billNo: "26-27/00042", billedAt: new Date().toISOString(), subtotal, discountKind: "percent", discountValue: 1000, discountAmount: discount, discountReason: null,
      serviceCharge: 0, serviceBp: 0, taxInclusive: false, taxes, taxTotal: taxes.reduce((n, t) => n + t.amount, 0), rounding: total - raw, total, paid: unpaid ? 0 : total, balance: unpaid ? total : 0, coupon: "WELCOME10",
      payments: unpaid ? [] : [{ id: "p1", kind: "payment", method: "cash", amount: total, tendered: Math.ceil(total / 50000) * 50000, reference: null, reason: null, voided: false, voidReason: null, by: null, createdAt: new Date().toISOString() }],
    },
  };
}
