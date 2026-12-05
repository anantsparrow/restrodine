"use client";
import { useEffect, useState } from "react";
import { qrSvg } from "@/lib/qr";

export function QR({ text, size = 96, className = "", dark, light, margin, style }: { text: string; size?: number | string; className?: string; dark?: string; light?: string; margin?: number; style?: React.CSSProperties }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    void qrSvg(text, dark, light, margin).then((s) => live && setSvg(s));
    return () => { live = false; };
  }, [text, dark, light, margin]);
  return <div role="img" aria-label="QR code" className={`shrink-0 [&>svg]:block [&>svg]:h-full [&>svg]:w-full ${className}`} style={{ width: size, height: size, ...style }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
