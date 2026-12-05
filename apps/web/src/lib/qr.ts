import QRCode from "qrcode";

/** Where guests reach the restaurant: its own domain once connected, otherwise this site under /r/{slug}. */
export const menuLink = (slug: string, domain?: string | null) => (domain ? `https://${domain}` : `${window.location.origin}/r/${slug}`);
/** The link printed on a table's QR code. */
export const tableLink = (slug: string, token: string, domain?: string | null) => (domain ? `https://${domain}/?t=${token}` : `${window.location.origin}/r/${slug}?t=${token}`);
/** The public booking page. */
export const bookLink = (slug: string, domain?: string | null) => `${menuLink(slug, domain)}/book`;

/** A QR code as an SVG string. Quartile error correction survives a scuffed or wet table card. */
export async function qrSvg(text: string) {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "Q", margin: 1, color: { dark: "#14171f", light: "#ffffff" } });
}

export async function downloadQrPng(text: string, filename: string) {
  const url = await QRCode.toDataURL(text, { errorCorrectionLevel: "Q", margin: 2, width: 1024 });
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
}
