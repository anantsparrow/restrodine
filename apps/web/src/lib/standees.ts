/** A printed standee code and what it's linked to (see server/internal/api/standees.go). */
export interface StandeeCode {
  code: string;
  link: string;
  batchId: string | null;
  batchName: string | null;
  own: boolean;
  assignedTo: string | null;
  assignedName: string | null;
  restaurantId: string | null;
  restaurantName: string | null;
  restaurantSlug: string | null;
  tableId: string | null;
  tableName: string | null;
  linkedBy: string | null;
  linkedByName: string | null;
  linkedAt: string | null;
  disabledAt: string | null;
  scans: number;
  lastScanAt: string | null;
}

export interface Created { id: string; slug: string; setPasswordLink: string; existingUser: boolean; emailed: boolean }

/** Codes are typed from the sticker: upper case, no spaces. */
export const cleanCode = (v: string) => v.toUpperCase().replace(/[^0-9A-Z]/g, "");

/** The message a new owner gets: how to choose a password, and their menu. */
export function ownerMessage(restaurant: string, email: string, created: Created, origin: string) {
  const menu = `${origin}/r/${created.slug}`;
  return created.setPasswordLink
    ? `Your Restrodine account for ${restaurant} is ready.\nChoose your password here (works for 7 days): ${created.setPasswordLink}\nThen sign in with ${email}.\nYour menu: ${menu}`
    : `${restaurant} is added to your Restrodine account (${email}). Sign in as usual.\nYour menu: ${menu}`;
}

/** A WhatsApp link to the owner's number with the message filled in. A 10-digit number is taken as Indian. */
export function whatsappLink(phone: string, text: string) {
  let digits = phone.replace(/\D/g, "");
  if (digits.length === 10) digits = "91" + digits;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
