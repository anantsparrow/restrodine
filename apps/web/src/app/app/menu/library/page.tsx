"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { VegDot, thumbOf, useLibrary, type LibDish } from "@/components/dish-library";
import { IconArrowLeft, IconClose } from "@/components/icons";
import { PriceInput } from "@/components/menu-bits";
import { useToast } from "@/components/toast";
import { Banner, Button, Card, Input, PageHeader, Segmented, Skeleton } from "@/components/ui";
import { api, useApi } from "@/lib/client";
import { toMinor } from "@/lib/format";
import type { MenuData } from "@/lib/menu";

/* Add from library: browse common dishes by section or search, tick the ones you serve, type your prices and add
   them in one go, each with its photo. */

interface Picked { dish: LibDish; price: string; category: string }

export default function MenuLibrary() {
  const { data: menu } = useApi<MenuData>("/menu");
  const router = useRouter();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [set, setSet] = useState("");
  const { dishes, sets, total, loading } = useLibrary(q, q.trim() ? "" : set);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [look, setLook] = useState<"light" | "dark">("light");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!menu) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-80" /></div>;
  const cur = menu.currency;
  const have = new Set(menu.categories.flatMap((c) => c.items.map((i) => i.name.toLowerCase())));
  // A dish goes into your category of the same name as its section, if you have one.
  // Your category whose name is in the dish's name ("Mojito" for Litchi Mojito), or the library section's name.
  const words = (t: string) => t.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && w !== "and").map((w) => w.replace(/e?s$/, ""));
  const catFor = (d: LibDish) => {
    const dish = words(`${d.name} ${d.setName}`);
    const mine = menu.categories.find((c) => c.name.toLowerCase() === d.setName.toLowerCase())
      ?? menu.categories.find((c) => { const w = words(c.name); return w.length > 0 && w.every((x) => dish.includes(x)) && !(d.veg === false && w.includes("veg") && !w.includes("non")); });
    return mine?.name ?? d.setName;
  };
  const isPicked = (d: LibDish) => picked.some((p) => p.dish.slug === d.slug);
  const toggle = (d: LibDish) => setPicked((ps) => (ps.some((p) => p.dish.slug === d.slug) ? ps.filter((p) => p.dish.slug !== d.slug) : [...ps, { dish: d, price: "", category: catFor(d) }]));
  const patch = (slug: string, p: Partial<Picked>) => setPicked((ps) => ps.map((x) => (x.dish.slug === slug ? { ...x, ...p } : x)));
  const badPrice = picked.some((p) => p.price.trim() === "" || Number.isNaN(toMinor(p.price, cur) ?? NaN));
  const room = menu.itemLimit != null ? menu.itemLimit - menu.itemCount : null;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const byCat = new Map<string, Picked[]>();
      for (const p of picked) byCat.set(p.category.trim() || p.dish.setName, [...(byCat.get(p.category.trim() || p.dish.setName) ?? []), p]);
      const body = {
        categories: [...byCat.entries()].map(([name, ps]) => ({
          name,
          items: ps.map((p) => ({ name: p.dish.name, description: "", price: toMinor(p.price, cur) ?? 0, diet: p.dish.veg ? "veg" : "non_veg", variants: [], photo: p.dish.slug, look })),
        })),
      };
      const r = await api<{ added: number; skipped: number }>("/menu/ai/import", { method: "POST", body });
      toast(`Added ${r.added} dish${r.added === 1 ? "" : "es"} with photos${r.skipped ? `, skipped ${r.skipped} already on your menu` : ""}`);
      router.push("/app/menu");
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <div>
      <Link href="/app/menu" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-heading"><IconArrowLeft />Menu</Link>
      <PageHeader title="Add dishes from the library" description={`${total || "Hundreds of"} common dishes with photos. Tick the ones you serve, type your price, and add them together.`} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(320px,2fr)]">
        <div className="space-y-3">
          <Input type="search" autoFocus placeholder="Search: dahi, mojito, shawarma, paneer…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the library" />
          {!q.trim() && (
            <div className="flex flex-wrap gap-1.5">
              {sets.map((s) => (
                <button key={s.set} type="button" onClick={() => setSet(s.set === set ? "" : s.set)}
                  className={`rounded-full px-2.5 py-1 text-[12px] ring-1 ring-inset ${s.set === set ? "bg-brand text-brand-ink ring-brand" : "text-muted ring-line hover:text-heading"}`}>{s.name} <span className="opacity-70">{s.count}</span></button>
              ))}
            </div>
          )}
          {!q.trim() && !set && <Card><p className="py-6 text-center text-sm text-muted">Choose a section above, or search for a dish.</p></Card>}
          {!loading && (q.trim() || set) && dishes.length === 0 && <Card><p className="py-6 text-center text-sm text-muted">Nothing in the library for that yet. Add it by hand under Menu.</p></Card>}
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {dishes.map((d) => {
              const on = isPicked(d);
              const owned = have.has(d.name.toLowerCase());
              return (
                <li key={d.slug}>
                  <button type="button" onClick={() => toggle(d)} aria-pressed={on} className={`block w-full overflow-hidden rounded-md text-left ring-1 ${on ? "ring-2 ring-brand" : "ring-line hover:ring-line-strong"}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumbOf(d, look)} alt="" className="aspect-square w-full object-cover" loading="lazy" />
                    <span className="flex items-center gap-1.5 px-2 py-1.5">
                      <input type="checkbox" readOnly tabIndex={-1} checked={on} className="size-3.5 accent-[var(--color-brand)]" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-heading" title={d.name}>{d.name}</span>
                      <VegDot veg={d.veg} />
                    </span>
                    {owned && <span className="block px-2 pb-1.5 text-[11px] text-muted">Already on your menu</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="xl:sticky xl:top-4 xl:self-start">
          <Card title={`Adding ${picked.length} dish${picked.length === 1 ? "" : "es"}`} flush>
            <div className="border-b border-line px-5 py-3">
              <Segmented label="Photo style" value={look} onChange={(v) => setLook(v as "light" | "dark")} options={[{ value: "light", label: "Light table" }, { value: "dark", label: "Dark table" }]} />
            </div>
            {picked.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-muted">Tick dishes on the left.</p>
            ) : (
              <ul className="max-h-[55vh] divide-y divide-line overflow-y-auto">
                {picked.map((p) => (
                  <li key={p.dish.slug} className="grid grid-cols-[40px_minmax(0,1fr)_110px_28px] items-center gap-2 px-4 py-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumbOf(p.dish, look)} alt="" className="size-10 rounded object-cover" />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-heading">{p.dish.name}</p>
                      <input aria-label={`Category for ${p.dish.name}`} value={p.category} onChange={(e) => patch(p.dish.slug, { category: e.target.value })} list="lib-cats" className="w-full truncate bg-transparent text-[12px] text-muted outline-none focus:text-heading" />
                    </div>
                    <PriceInput value={p.price} onChange={(v) => patch(p.dish.slug, { price: v })} currency={cur} />
                    <button type="button" aria-label={`Remove ${p.dish.name}`} onClick={() => toggle(p.dish)} className="grid size-7 place-items-center text-muted hover:text-heading"><IconClose className="size-3.5" /></button>
                  </li>
                ))}
              </ul>
            )}
            <datalist id="lib-cats">{menu.categories.map((c) => <option key={c.id} value={c.name} />)}</datalist>
            <div className="space-y-3 border-t border-line px-5 py-3">
              {picked.length > 0 && <p className="text-[12px] text-muted">The line under each name is its category: yours with that name, or a new one. Change it to put the dish elsewhere.</p>}
              {room != null && picked.length > room && <Banner tone="warn">Your plan has room for {room} more dish{room === 1 ? "" : "es"}.</Banner>}
              {error && <Banner tone="bad">{error}</Banner>}
              <Button variant="primary" className="w-full" busy={saving} disabled={picked.length === 0 || badPrice || (room != null && picked.length > room)} onClick={() => void save()}>
                {badPrice && picked.length > 0 ? "Type a price for each dish" : `Add ${picked.length} dish${picked.length === 1 ? "" : "es"}`}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
