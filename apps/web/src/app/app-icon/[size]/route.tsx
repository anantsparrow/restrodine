import { ImageResponse } from "next/og";

/** PNG app icons for the install manifest, drawn from the same mark as icon.svg. */
export async function GET(_: Request, { params }: { params: Promise<{ size: string }> }) {
  const size = (await params).size === "512" ? 512 : 192;
  const u = size / 24;
  return new ImageResponse(
    (
      <div style={{ width: size, height: size, background: "#0e7470", display: "flex", position: "relative" }}>
        <div style={{ position: "absolute", left: 6 * u, top: 9.5 * u, width: 12 * u, height: 6 * u, background: "#fff", borderTopLeftRadius: 6 * u, borderTopRightRadius: 6 * u }} />
        <div style={{ position: "absolute", left: 10.9 * u, top: 7.3 * u, width: 2.2 * u, height: 2.2 * u, background: "#fff", borderRadius: 2 * u }} />
        <div style={{ position: "absolute", left: 4.5 * u, top: 16.6 * u, width: 15 * u, height: 1.6 * u, background: "#fff", borderRadius: u }} />
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
