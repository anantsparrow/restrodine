/**
 * The business behind Restrodine, shown on the legal and contact pages. Set these in the environment of the
 * web server (read at request time). In development they show bracketed placeholders so a missing value is obvious.
 */
export function company() {
  const v = (k: string, fallback: string) => process.env[k]?.trim() || fallback;
  return {
    legalName: v("COMPANY_LEGAL_NAME", "[Company legal name]"),
    address: v("COMPANY_ADDRESS", "[Registered office address]"),
    email: v("COMPANY_EMAIL", "[support email]"),
    phone: v("COMPANY_PHONE", ""),
    gstin: v("COMPANY_GSTIN", ""),
    city: v("COMPANY_JURISDICTION", "[City]"),
    grievanceName: v("COMPANY_GRIEVANCE_OFFICER", "[Grievance officer name]"),
    grievanceEmail: v("COMPANY_GRIEVANCE_EMAIL", v("COMPANY_EMAIL", "[grievance email]")),
    updated: v("LEGAL_UPDATED", "5 December 2026"),
  };
}
