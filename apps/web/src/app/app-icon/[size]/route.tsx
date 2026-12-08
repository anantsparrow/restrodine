import { ImageResponse } from "next/og";

/** PNG app icons for the install manifest, drawn from the same mark as icon.svg (a cup seen from above).
 *  Full-bleed square: the OS rounds the corners, and the cup sits inside the maskable safe zone. */
export async function GET(_: Request, { params }: { params: Promise<{ size: string }> }) {
  const size = (await params).size === "512" ? 512 : 192;
  return new ImageResponse(
    (
      <div style={{ width: size, height: size, background: "#3b3a8f", display: "flex" }}>
        <svg width={size} height={size} viewBox="-6 -6 76 76">
          <circle cx="30" cy="32" r="19" fill="none" stroke="#fff" strokeWidth="3" />
          <circle cx="30" cy="32" r="11" fill="#fff" />
          <path d="M41 32h9a5 5 0 0 1 0 10h-3" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" fill="none" />
          <path d="M26 30c2-3 6-3 8 0" stroke="#3b3a8f" strokeWidth="2.2" strokeLinecap="round" fill="none" />
        </svg>
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
