"use client";
import { createContext, useCallback, useContext, useState } from "react";
import { IconCheck, IconClose } from "./icons";

type Tone = "ok" | "bad" | "neutral";
interface Toast { id: number; message: string; tone: Tone }
const Ctx = createContext<(message: string, tone?: Tone) => void>(() => {});
export const useToast = () => useContext(Ctx);

/** Bottom-right confirmations for actions: saved, copied, created, failed. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, tone: Tone = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "bad" ? 6000 : 3200);
  }, []);
  return (
    <Ctx.Provider value={push}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed bottom-5 right-5 z-[60] flex w-[360px] max-lg:app:bottom-[84px] max-lg:app:left-3 max-lg:app:right-3 max-lg:app:w-auto max-lg:app:max-w-none max-w-[calc(100vw-40px)] flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} className="pointer-events-auto flex items-start gap-2.5 rounded-lg bg-heading px-3.5 py-3 text-sm text-bg shadow-pop">
            <span className={`mt-0.5 ${t.tone === "bad" ? "text-[#ff8f9e]" : t.tone === "ok" ? "text-[#7be3a8]" : "text-bg"}`}>{t.tone === "bad" ? <IconClose /> : <IconCheck />}</span>
            <p className="min-w-0 flex-1">{t.message}</p>
            <button type="button" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} className="opacity-60 hover:opacity-100"><IconClose /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
