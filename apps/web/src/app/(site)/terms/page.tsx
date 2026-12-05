import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal";
import { company } from "@/lib/company";

export const metadata: Metadata = { title: "Terms of service · Restrodine" };
export const dynamic = "force-dynamic";

export default function TermsPage() {
  const c = company();
  return (
    <LegalPage
      title="Terms of service"
      updated={c.updated}
      intro={<p>These terms are an agreement between you (the restaurant, cafe or person signing up) and {c.legalName} (&quot;we&quot;), which runs Restrodine. By creating an account or using Restrodine you accept them. If you sign up for a business, you confirm you can bind that business.</p>}
    >
      <section>
        <h2>1. What Restrodine is</h2>
        <p>Restrodine is software for running a restaurant or cafe: menus, QR ordering, point of sale, kitchen tickets, bills, payments, reservations, delivery, customers, inventory, reports and related tools. Which features you can use depends on your plan.</p>
      </section>
      <section>
        <h2>2. Your account</h2>
        <ul>
          <li>Give accurate details and keep them up to date.</li>
          <li>Keep your password and any two-step sign-in device safe. You are responsible for what happens under your account and your staff&apos;s accounts.</li>
          <li>Owners decide who on their staff can do what. Remove access for people who leave.</li>
          <li>Tell us straight away at {c.email} if you think your account has been misused.</li>
        </ul>
      </section>
      <section>
        <h2>3. Trial, plans and payment</h2>
        <ul>
          <li>New restaurants get a free trial. No card is needed. When the trial ends, choose a plan to keep using Restrodine.</li>
          <li>Plans are paid in advance for a month or a year. Prices are shown on the <Link href="/pricing">pricing page</Link> and include or exclude tax as stated there.</li>
          <li>Plans do not renew on their own: you pay for each new period. If a period ends unpaid, your account stays open for a short grace period and is then limited to billing and settings until you pay. Your data is kept.</li>
          <li>Refunds follow our <Link href="/refunds">refund and cancellation policy</Link>.</li>
          <li>We may change prices for future periods with at least 30 days&apos; notice by email. A period you already paid for keeps its price.</li>
        </ul>
      </section>
      <section>
        <h2>4. Payments from your guests</h2>
        <p>When guests pay online, the money goes to your own Stripe or Razorpay account under your agreement with that provider. We are not a party to those payments, do not hold your funds and cannot refund your guests for you. You are responsible for your prices, taxes, bills, refunds to guests and food safety.</p>
      </section>
      <section>
        <h2>5. Your data</h2>
        <ul>
          <li>Your menu, orders, bills, customers and other records belong to you. You give us permission to store and process them only to run Restrodine for you.</li>
          <li>When you record guests&apos; personal data (names, phone numbers, addresses), you decide why and how it is used, and we process it for you as described in our <Link href="/privacy">privacy policy</Link>. You are responsible for having a lawful reason to collect it and for any consent needed to send guests messages.</li>
          <li>You can export your reports and customer lists at any time. If you close your account, we delete or anonymise your data within 90 days, except records we must keep by law.</li>
        </ul>
      </section>
      <section>
        <h2>6. Acceptable use</h2>
        <p>Don&apos;t use Restrodine to break the law, send spam or messages people didn&apos;t agree to, upload harmful code, try to reach other restaurants&apos; data, overload the service, resell it without our written permission, or copy it to build a competing product. We may suspend an account that does, and will tell you why unless the law or safety stops us.</p>
      </section>
      <section>
        <h2>7. Third-party services</h2>
        <p>Some features connect to services you choose, such as Stripe, Razorpay, Twilio, MSG91 or WhatsApp. Their own terms apply, and we are not responsible for their outages or charges.</p>
      </section>
      <section>
        <h2>8. Availability and changes</h2>
        <p>We work to keep Restrodine running and post incidents on our status page, but we can&apos;t promise it will never be interrupted. We improve the product all the time; if we remove a feature you pay for in a way that matters, we&apos;ll tell you in advance and you can cancel with a refund for the unused part of a yearly plan.</p>
      </section>
      <section>
        <h2>9. Liability</h2>
        <p>Restrodine is provided as it is. To the extent the law allows, we are not liable for indirect or consequential loss, such as lost profit or lost business, and our total liability for any claim is limited to the fees you paid us in the 12 months before it arose. Nothing in these terms limits liability that the law does not allow us to limit.</p>
      </section>
      <section>
        <h2>10. Ending the agreement</h2>
        <p>You can stop using Restrodine at any time. We may end or suspend your account for a serious or repeated breach of these terms, or if required by law.</p>
      </section>
      <section>
        <h2>11. Law and disputes</h2>
        <p>These terms are governed by the laws of India. Courts in {c.city} have jurisdiction. Before going to court, please write to us at {c.email} so we can try to resolve it.</p>
      </section>
      <section>
        <h2>12. Contact</h2>
        <p>{c.legalName}, {c.address}. Email {c.email}{c.phone ? `, phone ${c.phone}` : ""}.</p>
      </section>
    </LegalPage>
  );
}
