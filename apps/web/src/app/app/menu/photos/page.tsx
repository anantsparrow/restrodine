"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LibraryPicker, VegDot, thumbOf, type LibDish } from "@/components/dish-library";
import { IconArrowLeft } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Empty, PageHeader, Segmented, Skeleton } from "@/components/ui";
import { api } from "@/lib/client";

/* Add photos: for every dish without a photo, the best photo from the library. Clear matches come ticked; close
   ones are shown to confirm; the owner can change any of them. Nothing changes until they press Add. */

interface Suggestion { itemId: string; name: string; category: string; match: LibDish | null; sure: boolean; candidates: LibDish[] }
interface Row extends Suggestion { on: boolean; pick: LibDish | null; look?: "light" | "dark" }

export default function MenuPhotos() {
  const router = useRouter();
  const toast = useToast();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [look, setLook] = useState<"light" | "dark">("light");
  const [ai, setAi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState<Row | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api<{ items: Suggestion[]; look: "light" | "dark"; ai: boolean }>("/menu/library/match", { method: "POST", body: {} })
      .then((r) => {
        setLook(r.look);
        setAi(r.ai);
        setRows(r.items.map((s) => ({ ...s, pick: s.match, on: !!s.match && s.sure })));
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  const chosen = rows?.filter((r) => r.on && r.pick) ?? [];
  const patch = (id: string, p: Partial<Row>) => setRows((rs) => rs!.map((r) => (r.itemId === id ? { ...r, ...p } : r)));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ added: number }>("/menu/library/apply", { method: "POST", body: { look, items: chosen.map((x) => ({ itemId: x.itemId, slug: x.pick!.slug, look: x.look ?? "" })) } });
      toast(`Added ${r.added} photo${r.added === 1 ? "" : "s"}`);
      router.push("/app/menu");
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  const found = rows?.filter((r) => r.pick) ?? [];
  const missing = rows?.filter((r) => !r.pick) ?? [];

  return (
    <div>
      <Link href="/app/menu" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-heading"><IconArrowLeft />Menu</Link>
      <PageHeader title="Add photos to your menu"
        description={rows ? `${found.length} of ${rows.length} dishes without a photo have one in the library. Check them, change any that aren't right, then add.` : "Finding photos for dishes that have none…"}
        actions={rows && rows.length > 0 && <Button variant="primary" busy={saving} disabled={chosen.length === 0} onClick={() => void save()}>Add {chosen.length} photo{chosen.length === 1 ? "" : "s"}</Button>} />
      {error && <div className="mb-4"><Banner tone="bad">{error}</Banner></div>}
      {!rows && !error && <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>}
      {rows && rows.length === 0 && <Card><Empty title="Every dish has a photo">Nothing to add.</Empty></Card>}
      {rows && rows.length > 0 && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Segmented label="Photo style" value={look} onChange={(v) => setLook(v as "light" | "dark")} options={[{ value: "light", label: "Light table" }, { value: "dark", label: "Dark table" }]} />
            <span className="text-[13px] text-muted">{ai ? "Matched by name, and checked by AI where the name alone wasn't clear." : "Matched by name. Close matches are left unticked for you to check."}</span>
          </div>
          {found.length > 0 && (
            <Card flush>
              <ul className="divide-y divide-line">
                {found.map((r) => (
                  <li key={r.itemId} className={`flex items-center gap-3 px-5 py-2.5 ${r.on ? "" : "opacity-60"}`}>
                    <input type="checkbox" aria-label={`Add a photo to ${r.name}`} checked={r.on} onChange={(e) => patch(r.itemId, { on: e.target.checked })} className="size-4 accent-[var(--color-brand)]" />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumbOf(r.pick!, r.look ?? look)} alt="" className="size-14 shrink-0 rounded-md object-cover ring-1 ring-line" loading="lazy" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-heading">{r.name}</p>
                      <p className="flex items-center gap-1.5 truncate text-[13px] text-muted"><VegDot veg={r.pick!.veg} />Photo: {r.pick!.name}{!r.sure && " · close match, check it"} · {r.category}</p>
                    </div>
                    <Button size="sm" onClick={() => setChanging(r)}>Change</Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {missing.length > 0 && (
            <Card title={`No photo in the library (${missing.length})`} description="Choose one yourself, upload your own in Menu, or leave them without a photo. We use this list to decide which photos to add next." className="mt-5" flush>
              <ul className="divide-y divide-line">
                {missing.map((r) => (
                  <li key={r.itemId} className="flex items-center gap-3 px-5 py-2.5">
                    <div className="min-w-0 flex-1"><p className="truncate text-sm text-heading">{r.name}</p><p className="text-[13px] text-muted">{r.category}</p></div>
                    <Button size="sm" onClick={() => setChanging(r)}>Choose a photo</Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      {changing && (
        <LibraryPicker initial={changing.name} title={`Photo for ${changing.name}`} onClose={() => setChanging(null)}
          onPick={(d, lk) => { patch(changing.itemId, { pick: d, on: true, sure: true, look: lk }); setChanging(null); }} />
      )}
    </div>
  );
}
