"use client";
import { useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Dialog } from "@/components/ui";
import { api } from "@/lib/client";
import { money } from "@/lib/format";

interface ReadItem { name: string; description: string; price: number; diet: string | null; variants: { name: string; price: number }[] }
interface ReadCat { name: string; items: ReadItem[] }
interface ReadResult { categories: ReadCat[]; notes: string; currency: string; currencyMismatch: boolean }
type Page = { name: string; type: string; data: string };

/** Shrinks a photo to at most 2000px on its long side as JPEG, as the restaurant's own import does. */
async function shrink(file: File): Promise<Page> {
  const img = await createImageBitmap(file);
  const s = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return { name: file.name, type: "image/jpeg", data: c.toDataURL("image/jpeg", 0.85).split(",")[1] };
}
const toBase64 = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1]);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(file);
});

/**
 * The platform admin fills a restaurant's menu from photos or a PDF of its old menu, before handing the
 * account over. Same AI reader as the restaurant's own import; the owner can edit anything afterwards.
 */
export function MenuSetup({ id, slug, currency, items, onDone }: { id: string; slug: string; currency: string; items: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card title="Menu" actions={<Button size="sm" onClick={() => setOpen(true)}>Set up from photos</Button>}>
      <p className="text-[13px] text-muted">{items === 0 ? "No dishes yet." : `${items} dish${items === 1 ? "" : "es"}.`} <a href={`/r/${slug}`} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">Open guest menu</a></p>
      {open && <ImportDialog id={id} currency={currency} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onDone(); }} />}
    </Card>
  );
}

function ImportDialog({ id, currency, onClose, onDone }: { id: string; currency: string; onClose: () => void; onDone: () => void }) {
  const [pages, setPages] = useState<Page[]>([]);
  const [draft, setDraft] = useState<ReadResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();

  async function add(files: FileList) {
    setError(null);
    const next: Page[] = [];
    for (const f of Array.from(files)) {
      if (pages.length + next.length >= 8) { setError("At most 8 pages at a time."); break; }
      try {
        if (f.type === "application/pdf") {
          if (f.size > 6 * 1024 * 1024) { setError(`${f.name} is over 6 MB.`); continue; }
          next.push({ name: f.name, type: f.type, data: await toBase64(f) });
        } else if (f.type.startsWith("image/")) next.push(await shrink(f));
        else setError(`${f.name} isn't a photo or a PDF.`);
      } catch {
        setError(`${f.name} couldn't be opened.`);
      }
    }
    setPages((p) => [...p, ...next]);
  }

  async function read() {
    setBusy(true);
    setError(null);
    try {
      setDraft(await api<ReadResult>(`/admin/restaurants/${id}/menu/read`, { method: "POST", body: { files: pages.map((p) => ({ mediaType: p.type, data: p.data })), describe: false } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function importAll() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ added: number; skipped: number }>(`/admin/restaurants/${id}/menu/import`, { method: "POST", body: { categories: draft.categories } });
      toast(`${r.added} dish${r.added === 1 ? "" : "es"} added${r.skipped ? `, ${r.skipped} already there` : ""}`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const count = draft?.categories.reduce((n, c) => n + c.items.length, 0) ?? 0;
  const price = (it: ReadItem) => (it.variants.length ? it.variants.map((v) => `${v.name} ${money(v.price, currency)}`).join(" · ") : money(it.price, currency));

  return (
    <Dialog open onClose={onClose} title="Set up the menu from photos" width={560}
      footer={draft
        ? <><Button onClick={() => setDraft(null)} disabled={busy}>Back</Button><Button variant="primary" busy={busy} onClick={() => void importAll()}>Add all {count} dishes</Button></>
        : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={pages.length === 0} onClick={() => void read()}>{busy ? "Reading the menu…" : "Read the menu"}</Button></>}>
      <div className="space-y-4">
        {error && <Banner tone="bad">{error}</Banner>}
        {!draft ? (
          <div>
            <p className="mb-3 text-[13px] text-muted">Photos or a PDF of the restaurant&apos;s current menu. The owner can change anything later under Menu.</p>
            <input ref={input} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={(e) => { if (e.target.files) void add(e.target.files); e.target.value = ""; }} />
            <Button onClick={() => input.current?.click()}>Choose photos or PDF</Button>
            {pages.length > 0 && (
              <ul className="mt-3 space-y-1 text-[13px] text-muted">
                {pages.map((p, i) => <li key={i} className="flex justify-between gap-3"><span className="truncate">{p.name}</span><button type="button" className="text-bad hover:underline" onClick={() => setPages((x) => x.filter((_, j) => j !== i))}>Remove</button></li>)}
              </ul>
            )}
            <p className="mt-3 text-[13px] text-muted">Reading takes up to a minute for a long menu.</p>
          </div>
        ) : (
          <div className="max-h-[50vh] space-y-4 overflow-y-auto pr-1">
            {draft.currencyMismatch && <Banner tone="warn">The menu looks priced in {draft.currency}, but the restaurant uses {currency}. Check the prices after adding.</Banner>}
            {draft.notes && <p className="text-[13px] text-muted">{draft.notes}</p>}
            {draft.categories.map((c, ci) => (
              <div key={ci}>
                <p className="text-sm font-semibold text-heading">{c.name} <span className="font-normal text-muted">· {c.items.length}</span></p>
                <ul className="mt-1 divide-y divide-line text-[13px]">
                  {c.items.map((it, ii) => <li key={ii} className="flex justify-between gap-3 py-1.5"><span className="text-ink">{it.name}</span><span className="num shrink-0 text-right text-muted">{price(it)}</span></li>)}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
