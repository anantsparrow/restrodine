"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { LibraryPicker, thumbOf, type LibDish } from "@/components/dish-library";
import { IconArrowLeft, IconClose, IconUpload } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Input, PageHeader, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { fromMinor, toMinor } from "@/lib/format";
import type { MenuData } from "@/lib/menu";

/* The AI menu maker: photos or a PDF of the printed menu (or pasted text) become a draft that the owner
   checks line by line. Nothing is saved until they press Add. */

interface DraftItem { key: string; on: boolean; name: string; description: string; price: string; diet: string; variants: { name: string; price: string }[]; written: boolean; exists: boolean; photo: LibDish | null }
interface DraftCat { key: string; name: string; items: DraftItem[] }
interface ReadResult { categories: { name: string; items: { name: string; description: string; price: number; diet: string | null; variants: { name: string; price: number }[]; descriptionWritten: boolean; photo: LibDish | null }[] }[]; notes: string; currency: string; currencyMismatch: boolean; look?: "light" | "dark" }
interface Page { id: string; name: string; type: string; data: string; preview: string | null; size: number }

const DIETS = [{ v: "", l: "Not set" }, { v: "veg", l: "Veg" }, { v: "non_veg", l: "Non-veg" }, { v: "egg", l: "Egg" }, { v: "vegan", l: "Vegan" }];
let seq = 0;
const key = () => `k${++seq}`;

/** Shrinks a photo to at most 2000px on its long side as JPEG: plenty for reading text, and a tenth of the upload. */
async function shrink(file: File): Promise<{ type: string; data: string; preview: string }> {
  const img = await createImageBitmap(file);
  const s = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.85);
  return { type: "image/jpeg", data: url.split(",")[1], preview: url };
}
const toBase64 = (file: File) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1]);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(file);
});

export default function MenuImport() {
  const { data: menu } = useApi<MenuData>("/menu");
  const router = useRouter();
  const toast = useToast();
  const [pages, setPages] = useState<Page[]>([]);
  const [text, setText] = useState("");
  const [describe, setDescribe] = useState(true);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftCat[] | null>(null);
  const [notes, setNotes] = useState<{ notes: string; mismatch: string | null }>({ notes: "", mismatch: null });
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState(false);
  const [look, setLook] = useState<"light" | "dark">("light");
  const [photoFor, setPhotoFor] = useState<{ ck: string; ik: string; name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  if (!menu) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-80" /></div>;
  const cur = menu.currency;
  if (!menu.ai) {
    return (
      <div>
        <PageHeader title="Read your menu with AI" />
        <Banner tone="warn">The AI menu maker isn&apos;t switched on for this server yet. Add dishes by hand under Menu for now.</Banner>
      </div>
    );
  }

  async function add(files: FileList | File[]) {
    setError(null);
    const list = Array.from(files);
    const next: Page[] = [];
    for (const f of list) {
      if (pages.length + next.length >= 8) { setError("Send at most 8 pages at a time."); break; }
      try {
        if (f.type === "application/pdf") {
          if (f.size > 6 * 1024 * 1024) { setError(`${f.name} is over 6 MB. Export it smaller, or photograph the pages.`); continue; }
          next.push({ id: key(), name: f.name, type: f.type, data: await toBase64(f), preview: null, size: f.size });
        } else if (f.type.startsWith("image/")) {
          const s = await shrink(f);
          next.push({ id: key(), name: f.name, type: s.type, data: s.data, preview: s.preview, size: f.size });
        } else {
          setError(`${f.name} isn't a photo or a PDF.`);
        }
      } catch {
        setError(`${f.name} couldn't be opened. iPhone photos may need to be saved as JPEG first.`);
      }
    }
    setPages((p) => [...p, ...next]);
  }

  async function read() {
    setError(null);
    setReading(true);
    try {
      const r = await api<ReadResult>("/menu/ai/read", { method: "POST", body: { files: pages.map((p) => ({ mediaType: p.type, data: p.data })), text, describe } });
      const existing = new Map(menu!.categories.map((c) => [c.name.toLowerCase(), new Set(c.items.map((i) => i.name.toLowerCase()))]));
      setDraft(r.categories.map((c) => ({
        key: key(), name: c.name,
        items: c.items.map((i) => {
          const exists = existing.get(c.name.toLowerCase())?.has(i.name.toLowerCase()) ?? false;
          return { key: key(), on: !exists, exists, name: i.name, description: i.description, price: fromMinor(i.price, cur), diet: i.diet ?? "", written: i.descriptionWritten, photo: i.photo, variants: i.variants.map((v) => ({ name: v.name, price: fromMinor(v.price, cur) })) };
        }),
      })));
      setNotes({ notes: r.notes, mismatch: r.currencyMismatch ? r.currency : null });
      if (r.look) setLook(r.look);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }

  const chosen = draft?.flatMap((c) => c.items.filter((i) => i.on)) ?? [];
  const room = menu.itemLimit != null ? menu.itemLimit - menu.itemCount : null;
  const badPrice = chosen.some((i) => !i.variants.length && Number.isNaN(toMinor(i.price || "0", cur)));

  function patchItem(ck: string, ik: string, p: Partial<DraftItem>) {
    setDraft((d) => d!.map((c) => (c.key !== ck ? c : { ...c, items: c.items.map((i) => (i.key === ik ? { ...i, ...p } : i)) })));
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const body = {
        categories: draft.map((c) => ({
          name: c.name,
          items: c.items.filter((i) => i.on).map((i) => {
            const variants = i.variants.filter((v) => v.name.trim()).map((v) => ({ name: v.name.trim(), price: toMinor(v.price || "0", cur) ?? 0 }));
            return { name: i.name, description: i.description, diet: i.diet || null, variants, photo: i.photo?.slug ?? "", look, price: variants.length ? Math.min(...variants.map((v) => v.price)) : toMinor(i.price || "0", cur) ?? 0 };
          }),
        })).filter((c) => c.items.length > 0),
      };
      const r = await api<{ added: number; skipped: number; newCategories: number; photos?: number }>("/menu/ai/import", { method: "POST", body });
      toast(`Added ${r.added} dish${r.added === 1 ? "" : "es"}${r.photos ? ` (${r.photos} with photos)` : ""}${r.skipped ? `, skipped ${r.skipped} already on your menu` : ""}`);
      router.push("/app/menu");
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  if (draft) {
    const total = draft.reduce((n, c) => n + c.items.length, 0);
    return (
      <div>
        <PageHeader title="Check the dishes" description={`The AI read ${total} dish${total === 1 ? "" : "es"} in ${draft.length} categor${draft.length === 1 ? "y" : "ies"}. Fix anything it got wrong, untick what you don't want, then add them.`}
          actions={<><Button onClick={() => setDraft(null)}>Back</Button><Button variant="primary" busy={saving} disabled={chosen.length === 0 || badPrice || (room != null && chosen.length > room)} onClick={() => void save()}>Add {chosen.length} dish{chosen.length === 1 ? "" : "es"}</Button></>} />
        <div className="mb-5 space-y-3">
          {notes.notes && <Banner tone="neutral">{notes.notes}</Banner>}
          {notes.mismatch && <Banner tone="warn">This menu looks priced in {notes.mismatch}, but your restaurant uses {cur}. Check the prices before adding.</Banner>}
          {room != null && chosen.length > room && <Banner tone="warn">Your plan has room for {room} more dish{room === 1 ? "" : "es"}. Untick some, or upgrade.</Banner>}
          {badPrice && <Banner tone="bad">One of the prices isn&apos;t a number.</Banner>}
          {error && <Banner tone="bad">{error}</Banner>}
        </div>
        <div className="space-y-5">
          {draft.map((c) => {
            const on = c.items.filter((i) => i.on).length;
            return (
              <Card key={c.key} flush>
                <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
                  <input type="checkbox" aria-label={`Add every dish in ${c.name}`} checked={on === c.items.length} ref={(el) => { if (el) el.indeterminate = on > 0 && on < c.items.length; }}
                    onChange={(e) => setDraft((d) => d!.map((x) => (x.key === c.key ? { ...x, items: x.items.map((i) => ({ ...i, on: e.target.checked })) } : x)))} className="size-4 accent-[var(--color-brand)]" />
                  <Input aria-label="Category name" value={c.name} maxLength={60} onChange={(e) => setDraft((d) => d!.map((x) => (x.key === c.key ? { ...x, name: e.target.value } : x)))} className="h-8 max-w-[280px] font-semibold" />
                  <span className="text-[13px] text-muted">{on} of {c.items.length}{menu.categories.some((m) => m.name.toLowerCase() === c.name.trim().toLowerCase()) ? " · goes into your existing category" : " · new category"}</span>
                </div>
                <ul className="divide-y divide-line">
                  {c.items.map((i) => (
                    <li key={i.key} className={`grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 gap-y-2 px-5 py-3 lg:grid-cols-[20px_minmax(180px,1.2fr)_minmax(220px,2fr)_150px_120px] lg:items-start ${i.on ? "" : "opacity-55"}`}>
                      <input type="checkbox" aria-label={`Add ${i.name}`} checked={i.on} onChange={(e) => patchItem(c.key, i.key, { on: e.target.checked })} className="mt-2 size-4 accent-[var(--color-brand)]" />
                      <div className="flex items-start gap-2">
                        {i.photo ? (
                          <span className="relative shrink-0">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <button type="button" title={`Photo: ${i.photo.name}. Tap to change.`} onClick={() => setPhotoFor({ ck: c.key, ik: i.key, name: i.name })}><img src={thumbOf(i.photo, look)} alt="" className="size-12 rounded object-cover ring-1 ring-line" /></button>
                            <button type="button" aria-label={`No photo for ${i.name}`} onClick={() => patchItem(c.key, i.key, { photo: null })} className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-bg text-muted shadow ring-1 ring-line hover:text-heading"><IconClose className="size-3" /></button>
                          </span>
                        ) : (
                          <button type="button" onClick={() => setPhotoFor({ ck: c.key, ik: i.key, name: i.name })} className="grid size-12 shrink-0 place-items-center rounded border border-dashed border-line-strong text-[10px] leading-tight text-muted hover:text-heading">Add<br />photo</button>
                        )}
                        <div className="min-w-0 flex-1">
                        <Input aria-label="Dish name" value={i.name} maxLength={80} onChange={(e) => patchItem(c.key, i.key, { name: e.target.value })} className="h-8" />
                        {i.exists && <p className="mt-1 text-[12px] text-muted">Already on your menu, so it&apos;s unticked.</p>}
                        {i.photo && <p className="mt-1 truncate text-[12px] text-muted">Photo: {i.photo.name}</p>}
                        </div>
                      </div>
                      <div className="col-start-2 lg:col-start-auto">
                        <Textarea aria-label="Description" rows={1} value={i.description} maxLength={500} placeholder="No description" onChange={(e) => patchItem(c.key, i.key, { description: e.target.value, written: false })} className="min-h-8 py-1.5 text-[13px]" />
                        {i.written && <p className="mt-1"><Badge tone="neutral">Written by AI</Badge></p>}
                      </div>
                      <div className="col-start-2 lg:col-start-auto">
                        {i.variants.length === 0 ? (
                          <Input aria-label="Price" inputMode="decimal" value={i.price} onChange={(e) => patchItem(c.key, i.key, { price: e.target.value })} className="h-8 tabular-nums" />
                        ) : (
                          <div className="space-y-1">
                            {i.variants.map((v, vi) => (
                              <div key={vi} className="flex items-center gap-1.5">
                                <span className="w-16 truncate text-[12px] text-muted" title={v.name}>{v.name}</span>
                                <Input aria-label={`${v.name} price`} inputMode="decimal" value={v.price} onChange={(e) => patchItem(c.key, i.key, { variants: i.variants.map((x, xi) => (xi === vi ? { ...x, price: e.target.value } : x)) })} className="h-7 flex-1 text-[13px] tabular-nums" />
                              </div>
                            ))}
                          </div>
                        )}
                        {i.variants.length === 0 && (toMinor(i.price || "0", cur) ?? 0) === 0 && <p className="mt-1 text-[12px] text-warn">No price read</p>}
                      </div>
                      <div className="col-start-2 lg:col-start-auto">
                        <Select aria-label="Food type" value={i.diet} onChange={(e) => patchItem(c.key, i.key, { diet: e.target.value })} className="h-8 text-[13px]">{DIETS.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</Select>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            );
          })}
        </div>
        <p className="mt-4 text-[13px] text-muted">Dishes go in switched on and in stock. Photos come from the Restrodine photo library; dishes it doesn&apos;t have go in without one, and you can upload your own in Menu.</p>
        {photoFor && <LibraryPicker initial={photoFor.name} title={`Photo for ${photoFor.name}`} onClose={() => setPhotoFor(null)} onPick={(d, lk) => { patchItem(photoFor.ck, photoFor.ik, { photo: d }); setLook(lk); setPhotoFor(null); }} />}
      </div>
    );
  }

  return (
    <div>
      <Link href="/app/menu" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-heading"><IconArrowLeft />Menu</Link>
      <PageHeader title="Read your menu with AI" description="Photograph your printed menu, or upload the PDF. The AI reads every dish and price, and you check them before anything is added." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title="Your menu">
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); void add(e.dataTransfer.files); }}
            className={`flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center ${drag ? "border-brand bg-brand-soft" : "border-line-strong"}`}>
            <IconUpload className="size-5 text-muted" />
            <p className="text-sm font-medium text-heading">Drop photos or a PDF here</p>
            <p className="text-[13px] text-muted">One photo per page, straight on, in good light. Up to 8 pages.</p>
            <Button size="sm" onClick={() => input.current?.click()}>Choose files</Button>
            <input ref={input} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { if (e.target.files) void add(e.target.files); e.target.value = ""; }} />
          </div>
          {pages.length > 0 && (
            <ul className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-3">
              {pages.map((p, i) => (
                <li key={p.id} className="relative overflow-hidden rounded-md ring-1 ring-line">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p.preview ? <img src={p.preview} alt={`Page ${i + 1}`} className="h-32 w-full object-cover" /> : <div className="grid h-32 place-items-center bg-subtle text-[12px] font-medium text-muted">PDF</div>}
                  <p className="truncate px-2 py-1 text-[12px] text-muted">{i + 1}. {p.name}</p>
                  <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setPages((x) => x.filter((y) => y.id !== p.id))} className="absolute top-1 right-1 grid size-6 place-items-center rounded-full bg-bg/90 text-muted shadow hover:text-heading"><IconClose className="size-3.5" /></button>
                </li>
              ))}
            </ul>
          )}
          <details className="mt-5" open={text !== ""}>
            <summary className="cursor-pointer text-sm font-medium text-heading">Or type what to add, or paste the menu</summary>
            <Textarea className="mt-2 font-mono text-[13px]" rows={8} value={text} maxLength={40000} onChange={(e) => setText(e.target.value)} placeholder={"Add strawberry, mango and kiwi mojito, 120 each, under Mojito\n\nor paste a menu:\nSTARTERS\nPaneer Tikka 280\nDal Makhani  half 180 / full 300"} aria-label="Menu text" />
          </details>
        </Card>
        <div className="space-y-5">
          <Card title="Before you start">
            <div className="flex items-start justify-between gap-4">
              <div><p className="text-sm font-medium text-heading">Write descriptions</p><p className="text-[13px] text-muted">For dishes your menu doesn&apos;t describe. One short line each, marked so you can check them.</p></div>
              <Switch checked={describe} onChange={setDescribe} label="Write descriptions" />
            </div>
            <ul className="mt-4 space-y-1.5 border-t border-line pt-3 text-[13px] text-muted">
              <li>Sections become categories. Dishes you already have are spotted and left out.</li>
              <li>Half/Full and Small/Large prices become sizes.</li>
              <li>Veg and non-veg are set only where your menu shows them.</li>
              <li>Dishes in the Restrodine photo library get their photo. Others come in without one.</li>
              <li>A long menu takes about a minute.</li>
            </ul>
          </Card>
          {error && <Banner tone="bad">{error}</Banner>}
          <Button variant="primary" className="w-full" busy={reading} disabled={pages.length === 0 && text.trim() === ""} onClick={() => void read()}>
            {reading ? "Reading your menu…" : "Read menu"}
          </Button>
        </div>
      </div>
    </div>
  );
}
