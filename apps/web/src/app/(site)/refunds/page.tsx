import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { company } from "@/lib/company";

export const metadata: Metadata = { title: "Refunds and cancellation · Restrodine" };
export const dynamic = "force-dynamic";

export default function RefundsPage() {
  const c = company();
  return (
    <LegalPage title="Refunds and cancellation" updated={c.updated} intro={<p>This policy covers payments you make to {c.legalName} for a Restrodine plan.</p>}>
      <section>
        <h2>Free trial</h2>
        <p>Every new restaurant starts with a free trial and no card. Nothing is charged unless you choose a plan.</p>
      </section>
      <section>
        <h2>Cancelling</h2>
        <p>Plans are paid for one month or one year at a time and never renew on their own, so there is nothing to cancel: if you don&apos;t pay for the next period, your plan simply ends at the end of the one you paid for. Your data is kept so you can come back.</p>
      </section>
      <section>
        <h2>Refunds</h2>
        <ul>
          <li><strong>Yearly plans:</strong> ask within 7 days of paying for a full refund. After that, we refund the unused whole months if we remove a feature you rely on or can&apos;t provide the service.</li>
          <li><strong>Monthly plans:</strong> not refundable once the month has started, except as below.</li>
          <li><strong>Charged twice or charged by mistake:</strong> always refunded in full.</li>
          <li><strong>Our fault:</strong> if Restrodine is unavailable for more than 24 hours in a row because of us, we add the lost days to your plan, or refund them if you prefer.</li>
        </ul>
      </section>
      <section>
        <h2>How to ask</h2>
        <p>Email {c.email} from the account owner&apos;s address with the invoice number (RD-…). We reply within 2 working days. Approved refunds go back to the original payment method within 5 to 7 working days; your bank may take longer to show it.</p>
      </section>
      <section>
        <h2>Payments from your guests</h2>
        <p>Money your guests pay for food goes to your own payment account, not to us. Refunds to guests are made by the restaurant from the bill in Restrodine or in its Stripe or Razorpay dashboard.</p>
      </section>
    </LegalPage>
  );
}
