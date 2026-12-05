import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { company } from "@/lib/company";

export const metadata: Metadata = { title: "Privacy policy · Restrodine" };
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  const c = company();
  return (
    <LegalPage
      title="Privacy policy"
      updated={c.updated}
      intro={<p>This policy explains what personal data {c.legalName} (&quot;we&quot;) handles when you use Restrodine, why, and the choices you have. It is written to meet India&apos;s Digital Personal Data Protection Act, 2023 and, where it applies, the EU and UK GDPR.</p>}
    >
      <section>
        <h2>1. Two kinds of data</h2>
        <ul>
          <li><strong>Account data</strong> about restaurant owners and staff who use Restrodine. We decide how it is used and are responsible for it.</li>
          <li><strong>Guest data</strong> that a restaurant records about its own diners: names, phone numbers, email addresses, delivery addresses, bookings, orders and loyalty points. The restaurant decides how this is used; we process it only on its instructions to run Restrodine for it. Guests should contact the restaurant first, and we will help the restaurant answer.</li>
        </ul>
      </section>
      <section>
        <h2>2. What we collect</h2>
        <ul>
          <li>Account: name, email, password (stored only as a one-way hash), two-step sign-in settings, the restaurants you belong to and your role.</li>
          <li>Restaurant: business name, address, tax numbers, plan and payment history. Card and bank details are handled by Stripe or Razorpay; we never see full card numbers.</li>
          <li>Usage and security: IP address, browser, sign-in times and an audit log of important actions, kept to protect accounts and investigate problems.</li>
          <li>Guest data, as described above, only when a restaurant or a guest enters it.</li>
        </ul>
      </section>
      <section>
        <h2>3. Why we use it</h2>
        <ul>
          <li>To provide Restrodine: sign you in, run your restaurant&apos;s features, and send service emails such as sign-in links, invites and receipts.</li>
          <li>To bill your subscription and keep tax records.</li>
          <li>To keep the service secure, prevent abuse and fix faults.</li>
          <li>To tell you about important changes. We only send marketing email if you agree, and you can stop it at any time.</li>
        </ul>
        <p>We do not sell personal data and do not use guest data for our own marketing.</p>
      </section>
      <section>
        <h2>4. Cookies</h2>
        <p>We use one essential cookie to keep you signed in. The guest ordering pages store the cart in your browser. Sign-up and password reset use Cloudflare Turnstile to check you&apos;re a person, which may set its own essential cookies. We don&apos;t use advertising cookies.</p>
      </section>
      <section>
        <h2>5. Who we share it with</h2>
        <p>Only service providers who help us run Restrodine, under contracts that protect the data:</p>
        <ul>
          <li>Cloud hosting and backups, where the database and files are stored.</li>
          <li>Our email provider, for service emails.</li>
          <li>Cloudflare, for bot protection.</li>
          <li>Stripe and Razorpay, for subscription payments.</li>
          <li>Services a restaurant connects itself (its own Stripe, Razorpay, Twilio, MSG91 or WhatsApp account), which receive only what is needed to send a payment or message.</li>
        </ul>
        <p>We may disclose data if the law requires it, and will tell the affected restaurant unless we are not allowed to.</p>
      </section>
      <section>
        <h2>6. Where it is stored and how long</h2>
        <p>Data is stored on servers in the region stated in your account, with encrypted backups. Account data is kept while your account is open. When a restaurant closes its account we delete or anonymise its data within 90 days, except bills and invoices we or the restaurant must keep by tax law (usually 8 years in India). Restaurants can erase an individual guest at any time; their figures stay in reports without the personal details.</p>
      </section>
      <section>
        <h2>7. Security</h2>
        <p>Connections use HTTPS. Passwords are hashed, payment and messaging keys are encrypted, access inside each restaurant follows roles, and two-step sign-in is available to everyone and required for our administrators. If a breach affects your data we will tell you and the authorities as the law requires.</p>
      </section>
      <section>
        <h2>8. Your rights</h2>
        <p>You can ask to see, correct, update or delete your personal data, withdraw consent, or name someone to act for you. Account holders can change most details in Settings. For anything else, email {c.grievanceEmail}. We reply within 30 days. If you&apos;re not satisfied, you can complain to the Data Protection Board of India or your local data protection authority.</p>
      </section>
      <section>
        <h2>9. Children</h2>
        <p>Restrodine is for businesses and is not meant for anyone under 18 to sign up.</p>
      </section>
      <section>
        <h2>10. Grievance officer</h2>
        <p>{c.grievanceName}, {c.legalName}, {c.address}. Email {c.grievanceEmail}.</p>
      </section>
      <section>
        <h2>11. Changes</h2>
        <p>If we change this policy in a way that matters, we&apos;ll email account owners before it takes effect.</p>
      </section>
    </LegalPage>
  );
}
