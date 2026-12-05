/** Countries we sell in first, with the currency and time zone a new restaurant there usually wants. */
export const COUNTRIES: { code: string; name: string; currency: string; tz: string }[] = [
  { code: "IN", name: "India", currency: "INR", tz: "Asia/Kolkata" },
  { code: "AE", name: "United Arab Emirates", currency: "AED", tz: "Asia/Dubai" },
  { code: "SA", name: "Saudi Arabia", currency: "SAR", tz: "Asia/Riyadh" },
  { code: "QA", name: "Qatar", currency: "QAR", tz: "Asia/Qatar" },
  { code: "KW", name: "Kuwait", currency: "KWD", tz: "Asia/Kuwait" },
  { code: "BH", name: "Bahrain", currency: "BHD", tz: "Asia/Bahrain" },
  { code: "OM", name: "Oman", currency: "OMR", tz: "Asia/Muscat" },
  { code: "GB", name: "United Kingdom", currency: "GBP", tz: "Europe/London" },
  { code: "US", name: "United States", currency: "USD", tz: "America/New_York" },
  { code: "CA", name: "Canada", currency: "CAD", tz: "America/Toronto" },
  { code: "AU", name: "Australia", currency: "AUD", tz: "Australia/Sydney" },
  { code: "SG", name: "Singapore", currency: "SGD", tz: "Asia/Singapore" },
  { code: "MY", name: "Malaysia", currency: "MYR", tz: "Asia/Kuala_Lumpur" },
  { code: "DE", name: "Germany", currency: "EUR", tz: "Europe/Berlin" },
  { code: "FR", name: "France", currency: "EUR", tz: "Europe/Paris" },
  { code: "IE", name: "Ireland", currency: "EUR", tz: "Europe/Dublin" },
  { code: "ZA", name: "South Africa", currency: "ZAR", tz: "Africa/Johannesburg" },
  { code: "NG", name: "Nigeria", currency: "NGN", tz: "Africa/Lagos" },
  { code: "KE", name: "Kenya", currency: "KES", tz: "Africa/Nairobi" },
  { code: "PK", name: "Pakistan", currency: "PKR", tz: "Asia/Karachi" },
  { code: "BD", name: "Bangladesh", currency: "BDT", tz: "Asia/Dhaka" },
  { code: "LK", name: "Sri Lanka", currency: "LKR", tz: "Asia/Colombo" },
  { code: "NP", name: "Nepal", currency: "NPR", tz: "Asia/Kathmandu" },
];

export const CURRENCIES = ["INR", "USD", "EUR", "GBP", "AED", "SAR", "QAR", "KWD", "BHD", "OMR", "SGD", "AUD", "CAD", "MYR", "ZAR", "NGN", "KES", "PKR", "BDT", "LKR", "NPR"];

/** Every IANA time zone the browser knows, falling back to the ones above. */
export function timeZones(): string[] {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {}
  // Browsers list some zones under old names (Chrome has Asia/Calcutta, not Asia/Kolkata), so ours are always added.
  return [...new Set([...all, ...COUNTRIES.map((c) => c.tz), "UTC"])].sort();
}

/** Old zone names some browsers still report, mapped to the current ones. */
const ZONE_ALIAS: Record<string, string> = { "Asia/Calcutta": "Asia/Kolkata", "Asia/Katmandu": "Asia/Kathmandu", "Asia/Saigon": "Asia/Ho_Chi_Minh", "Asia/Rangoon": "Asia/Yangon" };
export const canonicalZone = (tz: string) => ZONE_ALIAS[tz] ?? tz;

export const countryName = (code: string) => COUNTRIES.find((c) => c.code === code)?.name ?? code;
