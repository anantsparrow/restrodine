"use client";
import { useEffect, useState } from "react";
import { qrSvg } from "@/lib/qr";

export function QR({ text, size = 96, className = "" }: { text: string; size?: number; className?: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    void qrSvg(text).then((s) => live && setSvg(s));
    return () => { live = false; };
  }, [text]);
  return <div role="img" aria-label="QR code" className={`shrink-0 [&>svg]:h-full [&>svg]:w-full ${className}`} style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} />;
}
