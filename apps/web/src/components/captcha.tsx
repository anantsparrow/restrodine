"use client";
import { useEffect, useRef, useState } from "react";

type Turnstile = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id: string) => void;
};
declare global {
  interface Window { turnstile?: Turnstile }
}

let siteKey: Promise<string> | null = null;
function loadSiteKey() {
  siteKey ??= fetch("/api/public/config").then((r) => r.json()).then((c: { turnstileSiteKey?: string }) => c.turnstileSiteKey ?? "").catch(() => "");
  return siteKey;
}

let script: Promise<void> | null = null;
function loadScript() {
  script ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { script = null; reject(new Error("turnstile")); };
    document.head.appendChild(s);
  });
  return script;
}

/**
 * Cloudflare Turnstile. Calls onToken with a fresh token (or "" when it expires). Renders nothing when the
 * platform has no site key (development). Pass a changing `resetKey` to get a new token after a failed submit.
 */
export function Captcha({ onToken, resetKey = 0 }: { onToken: (t: string) => void; resetKey?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const cb = useRef(onToken);
  cb.current = onToken;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const key = await loadSiteKey();
      if (!key || !live) return;
      try {
        await loadScript();
      } catch {
        if (live) setFailed(true);
        return;
      }
      if (!live || !box.current || !window.turnstile) return;
      id.current = window.turnstile.render(box.current, {
        sitekey: key,
        size: "flexible",
        callback: (t: string) => cb.current(t),
        "expired-callback": () => cb.current(""),
        "error-callback": () => cb.current(""),
      });
    })();
    return () => {
      live = false;
      if (id.current && window.turnstile) window.turnstile.remove(id.current);
      id.current = null;
    };
  }, []);

  useEffect(() => {
    if (resetKey && id.current && window.turnstile) {
      cb.current("");
      window.turnstile.reset(id.current);
    }
  }, [resetKey]);

  if (failed) return <p className="text-[13px] text-bad">The check that you&apos;re a person didn&apos;t load. Turn off blockers for this page and reload.</p>;
  return <div ref={box} className="min-h-0 empty:hidden" />;
}
