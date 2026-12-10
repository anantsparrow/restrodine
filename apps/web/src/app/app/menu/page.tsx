"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useMe, can } from "@/components/app-shell";
import { IconClose, IconPlus } from "@/components/icons";
import { LibraryPicker, NameSuggestions, libraryPhoto, type LibDish } from "@/components/dish-library";
import { DietMark, ImagePicker, JainTag, PriceInput } from "@/components/menu-bits";
import { useToast } from "@/components/toast";
import { Badge, Banner, Button, Card, Dialog, Drawer, Empty, Field, Input, Menu, PageHeader, Segmented, Select, Skeleton, Switch, Textarea } from "@/components/ui";
import { api, ApiError, useApi, useFormError } from "@/lib/client";
import { fromMinor, money, toMinor } from "@/lib/format";
import { ALLERGEN_LABEL, DIETS, type Category, type Diet, type Group, type MenuData, type MenuItem, fromPrice, groupRule } from "@/lib/menu";

export default function MenuPage() {
  const { me } = useMe();
  const { data, loading, reload, setData } = useApi<MenuData>("/menu");
  const toast = useToast();
  const [tab, setTab] = useState<"items" | "addons">("items");
  const [catId, setCatId] = useState<string | null>(null);
  const [editingCat, setEditingCat] = useState<Partial<Category> | null>(null);
  const [editingItem, setEditingItem] = useState<Partial<MenuItem> | null>(null);
  const [editingGroup, setEditingGroup] = useState<Partial<Group> | null>(null);
  const [q, setQ] = useState("");
  const manage = can(me, "menu.manage");

  const cats = data?.categories ?? [];
  const current = cats.find((c) => c.id === catId) ?? cats[0] ?? null;
  const cur = data?.currency ?? "INR";
  const full = data?.itemLimit != null && data.itemCount >= data.itemLimit;

  const shown = useMemo(() => {
    if (!q.trim()) return current?.items ?? [];
    const s = q.toLowerCase();
    return cats.flatMap((c) => c.items).filter((i) => i.name.toLowerCase().includes(s) || i.description.toLowerCase().includes(s));
  }, [q, current, cats]);

  // Sold-out and hidden flips update in place first, so a busy service doesn't wait on the network.
  async function flag(it: MenuItem, patch: { isAvailable?: boolean; isActive?: boolean }) {
    setData((d) => d && { ...d, categories: d.categories.map((c) => ({ ...c, items: c.items.map((x) => (x.id === it.id ? { ...x, ...patch } : x)) })) });
    try {
      await api(`/menu/items/${it.id}`, { method: "PATCH", body: patch });
      if (patch.isAvailable === false) toast(`${it.name} is sold out`);
      if (patch.isAvailable === true) toast(`${it.name} is back on`);
    } catch (e) {
      toast((e as Error).message, "bad");
      void reload();
    }
  }
  async function removeItem(it: MenuItem) {
    if (!window.confirm(`Delete ${it.name}? Past orders keep its name and price.`)) return;
    try {
      await api(`/menu/items/${it.id}`, { method: "DELETE" });
      toast(`${it.name} was deleted`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function removeCat(c: Category) {
    if (!window.confirm(`Delete the ${c.name} category?`)) return;
    try {
      await api(`/menu/categories/${c.id}`, { method: "DELETE" });
      toast(`${c.name} was deleted`);
      setCatId(null);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function move(c: Category, dir: -1 | 1) {
    const ids = cats.map((x) => x.id);
    const i = ids.indexOf(c.id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setData((d) => d && { ...d, categories: ids.map((id) => d.categories.find((x) => x.id === id)!) });
    await api("/menu/categories/reorder", { method: "POST", body: { ids } }).catch(() => reload());
  }
  async function moveItem(it: MenuItem, dir: -1 | 1) {
    if (!current) return;
    const ids = current.items.map((x) => x.id);
    const i = ids.indexOf(it.id), j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setData((d) => d && { ...d, categories: d.categories.map((c) => (c.id === current.id ? { ...c, items: ids.map((id) => c.items.find((x) => x.id === id)!) } : c)) });
    await api("/menu/items/reorder", { method: "POST", body: { ids } }).catch(() => reload());
  }
  async function removeGroup(g: Group) {
    const used = cats.flatMap((c) => c.items).filter((i) => i.groupIds.includes(g.id)).length;
    if (!window.confirm(used ? `Delete ${g.name}? It comes off the ${used} item${used === 1 ? "" : "s"} that use it.` : `Delete ${g.name}?`)) return;
    try {
      await api(`/menu/groups/${g.id}`, { method: "DELETE" });
      toast(`${g.name} was deleted`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }

  return (
    <div>
      <PageHeader
        title="Menu"
        description={data ? `${data.itemCount}${data.itemLimit != null ? ` of ${data.itemLimit}` : ""} items in ${cats.length} categor${cats.length === 1 ? "y" : "ies"}` : "What guests see when they scan a table's QR code."}
        actions={manage && (tab === "items" ? (
          <>
            {data?.ai && <Link href="/app/menu/import"><Button disabled={full}>Read menu with AI</Button></Link>}
            {!!data?.library && <Link href="/app/menu/library"><Button disabled={full}>Add from library</Button></Link>}
            {!!data?.library && cats.some((c) => c.items.some((i) => !i.image)) && <Link href="/app/menu/photos"><Button>Add photos</Button></Link>}
            <Button onClick={() => setEditingCat({ name: "" })}><IconPlus />Category</Button>
            <Button variant="primary" disabled={!current || full} title={full ? "Your plan's item limit is reached" : undefined} onClick={() => setEditingItem({ categoryId: current?.id, name: "", price: 0, variants: [], groupIds: [], allergens: [], isAvailable: true, isActive: true, diet: null, image: null, imageUrl: null, description: "" })}><IconPlus />Item</Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => setEditingGroup({ name: "", min: 0, max: 1, options: [] })}><IconPlus />Add-on group</Button>
        ))}
      />
      {full && <div className="mb-5"><Banner tone="warn">You&apos;ve reached your plan&apos;s limit of {data?.itemLimit} menu items. Upgrade to add more, or delete items you no longer serve.</Banner></div>}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Menu section" value={tab} onChange={setTab} options={[{ value: "items", label: "Items" }, { value: "addons", label: `Add-ons${data ? ` (${data.groups.length})` : ""}` }]} />
        {tab === "items" && cats.length > 0 && <Input type="search" placeholder="Search all items" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-[260px]" aria-label="Search items" />}
      </div>

      {loading && !data ? (
        <div className="grid gap-5 md:grid-cols-[240px_1fr]"><Skeleton className="h-64" /><Skeleton className="h-64" /></div>
      ) : tab === "addons" ? (
        <Groups groups={data?.groups ?? []} cats={cats} currency={cur} manage={manage} onEdit={setEditingGroup} onDelete={removeGroup} />
      ) : cats.length === 0 ? (
        <Card><Empty title="Start with a category" action={manage && <div className="flex flex-wrap justify-center gap-2">{data?.ai && <Link href="/app/menu/import"><Button variant="primary">Photograph your menu</Button></Link>}<Button variant={data?.ai ? "secondary" : "primary"} onClick={() => setEditingCat({ name: "" })}><IconPlus />Add a category</Button></div>}>{data?.ai ? "Photograph your printed menu and the AI fills in every dish and price for you to check, or build it by hand: Starters, Mains, Drinks." : "Group your dishes the way your printed menu does: Starters, Mains, Drinks."}</Empty></Card>
      ) : (
        <div className="grid items-start gap-5 md:grid-cols-[240px_1fr]">
          <nav aria-label="Categories" className={`rounded-[10px] bg-bg p-1.5 shadow-card ring-1 ring-line ${q ? "opacity-50" : ""}`}>
            {cats.map((c, i) => (
              <div key={c.id} className={`group flex items-center gap-1 rounded-md pr-1 ${current?.id === c.id && !q ? "bg-hover" : "hover:bg-subtle"}`}>
                <button type="button" onClick={() => { setCatId(c.id); setQ(""); }} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left text-sm">
                  <span className={`min-w-0 flex-1 truncate ${current?.id === c.id && !q ? "font-medium text-heading" : "text-ink"} ${c.isActive ? "" : "text-faint line-through"}`}>{c.name}</span>
                  {c.availableFrom && <span className="text-[11px] text-faint tabular-nums">{c.availableFrom}</span>}
                  <span className="text-[12px] text-muted tabular-nums">{c.items.length}</span>
                </button>
                {manage && (
                  <Menu label={`${c.name} actions`} items={[
                    { label: "Edit", onSelect: () => setEditingCat(c) },
                    ...(i > 0 ? [{ label: "Move up", onSelect: () => void move(c, -1) }] : []),
                    ...(i < cats.length - 1 ? [{ label: "Move down", onSelect: () => void move(c, 1) }] : []),
                    { label: "Delete", danger: true, onSelect: () => void removeCat(c) },
                  ]} />
                )}
              </div>
            ))}
          </nav>

          <Card flush title={q ? `Results for "${q}"` : current?.name} description={!q && current ? catNote(current) : undefined}>
            {shown.length === 0 ? (
              <Empty title={q ? "No items match" : "No items yet"} action={!q && manage && current && <Button onClick={() => setEditingItem({ categoryId: current.id, name: "", price: 0, variants: [], groupIds: [], allergens: [], isAvailable: true, isActive: true, diet: null, image: null, imageUrl: null, description: "" })}><IconPlus />Add an item</Button>}>
                {q ? "Try another word." : "Add the dishes in this category."}
              </Empty>
            ) : (
              <ul className="divide-y divide-line">
                {shown.map((it, i) => {
                  const p = fromPrice(it);
                  return (
                    <li key={it.id} className={`flex items-center gap-4 px-5 py-3 ${it.isActive ? "" : "bg-subtle/60"}`}>
                      <button type="button" disabled={!manage} onClick={() => setEditingItem(it)} className="flex min-w-0 flex-1 items-center gap-4 text-left">
                        {it.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={it.imageUrl} alt="" className="size-12 shrink-0 rounded-md object-cover ring-1 ring-line" />
                        ) : (
                          <span className="size-12 shrink-0 rounded-md bg-subtle ring-1 ring-line" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <DietMark diet={it.diet} size={13} />
                            <span className={`truncate text-sm font-medium ${it.isActive ? "text-heading" : "text-muted"}`}>{it.name}</span>
                            {!it.isActive && <Badge>Hidden</Badge>}
                            {it.isActive && !it.isAvailable && <Badge tone="warn">Sold out</Badge>}
                          </span>
                          <span className="mt-0.5 block truncate text-[13px] text-muted">
                            {[it.variants.length ? it.variants.map((v) => v.name).join(" / ") : null, it.groupIds.length ? `${it.groupIds.length} add-on group${it.groupIds.length === 1 ? "" : "s"}` : null, it.description || null].filter(Boolean).join(" · ") || "No description"}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm font-medium text-heading tabular-nums">{p.from && <span className="mr-1 text-[12px] font-normal text-muted">from</span>}{money(p.price, cur)}</span>
                      </button>
                      {manage && (
                        <>
                          <label className="hidden shrink-0 items-center gap-2 text-[13px] text-muted sm:flex" title="Turn off when it runs out today">
                            <Switch checked={it.isAvailable} onChange={(v) => void flag(it, { isAvailable: v })} label={`${it.name} in stock`} disabled={!it.isActive} />
                            In stock
                          </label>
                          <Menu label={`${it.name} actions`} items={[
                            { label: "Edit", onSelect: () => setEditingItem(it) },
                            { label: it.isActive ? "Hide from guests" : "Show to guests", onSelect: () => void flag(it, { isActive: !it.isActive }) },
                            ...(!q && i > 0 ? [{ label: "Move up", onSelect: () => void moveItem(it, -1) }] : []),
                            ...(!q && i < shown.length - 1 ? [{ label: "Move down", onSelect: () => void moveItem(it, 1) }] : []),
                            { label: "Delete", danger: true, onSelect: () => void removeItem(it) },
                          ]} />
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}

      {editingCat && <CategoryDialog cat={editingCat} onClose={() => setEditingCat(null)} onSaved={(id) => { setEditingCat(null); if (id) setCatId(id); void reload(); }} />}
      {editingItem && data && <ItemDrawer item={editingItem} data={data} onClose={() => setEditingItem(null)} onSaved={() => { setEditingItem(null); void reload(); }} onGroupsChanged={() => reload()} />}
      {editingGroup && <GroupDialog group={editingGroup} currency={cur} onClose={() => setEditingGroup(null)} onSaved={() => { setEditingGroup(null); void reload(); }} />}
    </div>
  );
}

function catNote(c: Category) {
  const bits = [];
  if (!c.isActive) bits.push("Hidden from guests");
  if (c.availableFrom) bits.push(`Shown ${c.availableFrom} to ${c.availableTo}`);
  return bits.join(" · ") || undefined;
}

/* ---------------------------------------------------------------- category */

function CategoryDialog({ cat, onClose, onSaved }: { cat: Partial<Category>; onClose: () => void; onSaved: (id?: string) => void }) {
  const [name, setName] = useState(cat.name ?? "");
  const [description, setDescription] = useState(cat.description ?? "");
  const [active, setActive] = useState(cat.isActive ?? true);
  const [timed, setTimed] = useState(!!cat.availableFrom);
  const [from, setFrom] = useState(cat.availableFrom ?? "07:00");
  const [to, setTo] = useState(cat.availableTo ?? "11:00");
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  async function save() {
    setBusy(true);
    err.clear();
    const body = { name, description, isActive: active, availableFrom: timed ? from : null, availableTo: timed ? to : null };
    try {
      if (cat.id) {
        await api(`/menu/categories/${cat.id}`, { method: "PATCH", body });
        toast("Category saved");
        onSaved();
      } else {
        const r = await api<{ id: string }>("/menu/categories", { method: "POST", body });
        toast(`${name.trim()} added`);
        onSaved(r.id);
      }
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={cat.id ? "Edit category" : "New category"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>{cat.id ? "Save" : "Add category"}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="cat-name" label="Name" error={err.field("name")}><Input id="cat-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Starters" invalid={!!err.field("name")} /></Field>
        <Field id="cat-desc" label="Description" hint="Optional. Shown under the heading on the guest menu."><Textarea id="cat-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="flex items-center justify-between gap-4 rounded-md bg-subtle px-3 py-2.5">
          <div><p className="text-sm font-medium text-heading">Only at certain times</p><p className="text-[13px] text-muted">For breakfast or a late-night menu.</p></div>
          <Switch checked={timed} onChange={setTimed} label="Only at certain times" />
        </div>
        {timed && (
          <div className="grid grid-cols-2 gap-3">
            <Field id="cat-from" label="From" error={err.field("availableFrom")}><Input id="cat-from" type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field id="cat-to" label="Until" error={err.field("availableTo")}><Input id="cat-to" type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        )}
        {cat.id && (
          <label className="flex items-center justify-between gap-4 text-sm"><span>Show to guests</span><Switch checked={active} onChange={setActive} label="Show to guests" /></label>
        )}
        {err.general && <p role="alert" className="text-sm text-bad">{err.general}</p>}
      </form>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- item */

interface VariantRow { id?: string; name: string; price: string }

interface BranchRow { branchId: string; name: string; hidden: boolean; soldOut: boolean; price: number | null; variantPrices: Record<string, number> }

function ItemDrawer({ item, data, onClose, onSaved, onGroupsChanged }: { item: Partial<MenuItem>; data: MenuData; onClose: () => void; onSaved: () => void; onGroupsChanged: () => unknown }) {
  const cur = data.currency;
  const [categoryId, setCategoryId] = useState(item.categoryId ?? data.categories[0]?.id ?? "");
  const [name, setName] = useState(item.name ?? "");
  const [description, setDescription] = useState(item.description ?? "");
  const [price, setPrice] = useState(item.id ? fromMinor(item.price, cur) : "");
  const [image, setImage] = useState<{ name: string; url: string } | null>(item.image && item.imageUrl ? { name: item.image, url: item.imageUrl } : null);
  const [diet, setDiet] = useState<Diet | "">(item.diet ?? "");
  const [allergens, setAllergens] = useState<string[]>(item.allergens ?? []);
  const [variants, setVariants] = useState<VariantRow[]>((item.variants ?? []).map((v) => ({ id: v.id, name: v.name, price: fromMinor(v.price, cur) })));
  const [groupIds, setGroupIds] = useState<string[]>(item.groupIds ?? []);
  // Per group: the choices this dish offers. No entry: all of them.
  const [groupOptions, setGroupOptions] = useState<Record<string, string[]>>(item.groupOptions ?? {});
  const [groupEdit, setGroupEdit] = useState<Partial<Group> | null>(null);
  function toggleChoice(g: Group, optionId: string) {
    const now = groupOptions[g.id] ?? g.options.map((o) => o.id);
    const next = now.includes(optionId) ? now.filter((x) => x !== optionId) : [...now, optionId];
    if (next.length === 0) return; // at least one choice; untick the group to drop it
    const rest = { ...groupOptions };
    if (next.length === g.options.length) delete rest[g.id];
    else rest[g.id] = g.options.map((o) => o.id).filter((id) => next.includes(id));
    setGroupOptions(rest);
  }
  const [taxGroupId, setTaxGroupId] = useState(item.taxGroupId ?? "");
  const [code, setCode] = useState(item.code ?? "");
  const [active, setActive] = useState(item.isActive ?? true);
  const [jain, setJain] = useState(item.jain ?? false);
  const [packaging, setPackaging] = useState(item.packaging ? fromMinor(item.packaging, cur) : "");
  const { me } = useMe();
  // Per branch: a dish one outlet doesn't serve, has run out of, or sells at its own price.
  const { data: branchData } = useApi<{ branches: BranchRow[] }>(item.id ? `/menu/items/${item.id}/branches` : null);
  const [branchRows, setBranchRows] = useState<(BranchRow & { priceText: string })[] | null>(null);
  const rows = branchRows ?? branchData?.branches.map((b) => ({ ...b, priceText: b.price == null ? "" : fromMinor(b.price, cur) })) ?? [];
  const canPair = (me?.restaurant?.plan.features ?? []).includes("upsell");
  const { data: pairData } = useApi<{ picks: Record<string, string[]>; suggested: Record<string, string[]> }>(canPair ? "/menu/pairings" : null);
  const [pairs, setPairs] = useState<string[] | null>(null);
  const myPairs = pairs ?? (item.id ? pairData?.picks[item.id] ?? [] : []);
  const autoPairs = item.id ? (pairData?.suggested[item.id] ?? []).filter((x) => !myPairs.includes(x)) : [];
  const allItems = data.categories.flatMap((c) => c.items).filter((i) => i.id !== item.id);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  const hasVariants = variants.length > 0;
  const [writing, setWriting] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [picking, setPicking] = useState(false);
  const [libBusy, setLibBusy] = useState(false);
  // A dish from the photo library fills in its name, food type and photo; the owner adds the price.
  async function fromLibrary(d: LibDish, look?: "light" | "dark") {
    setSuggest(false);
    setName(d.name);
    if (!diet) setDiet(d.veg ? "veg" : "non_veg");
    if (image && !look) return; // keep a photo they already chose
    setLibBusy(true);
    try {
      const r = await libraryPhoto(d.slug, look);
      setImage({ name: r.image, url: r.imageUrl });
    } catch (e) { toast((e as Error).message, "bad"); } finally { setLibBusy(false); }
  }
  async function write() {
    setWriting(true);
    try {
      const cat = data.categories.find((c) => c.id === categoryId)?.name ?? "";
      const r = await api<{ description: string }>("/menu/ai/describe", { method: "POST", body: { name, category: cat, diet, current: description } });
      setDescription(r.description);
    } catch (e) { toast((e as Error).message, "bad"); } finally { setWriting(false); }
  }

  async function save() {
    err.clear();
    const p = hasVariants ? 0 : toMinor(price, cur);
    if (p === null || Number.isNaN(p)) return err.set(new ApiError(400, "invalid_input", "Enter a price, like 140 or 140.50.", "price"));
    const vs = [];
    for (const v of variants) {
      const vp = toMinor(v.price, cur);
      if (vp === null || Number.isNaN(vp)) return err.set(new ApiError(400, "invalid_input", `Enter a price for ${v.name || "each size"}.`, "variants"));
      vs.push({ id: v.id, name: v.name, price: vp });
    }
    const pack = packaging.trim() === "" ? 0 : toMinor(packaging, cur);
    if (pack === null || Number.isNaN(pack)) return err.set(new ApiError(400, "invalid_input", "Enter a packaging charge, like 10, or leave it empty.", "packaging"));
    const body = {
      jain, packaging: pack,
      categoryId, name, description, price: hasVariants ? Math.min(...vs.map((v) => v.price)) : p, image: image?.name ?? null, diet: diet || null, allergens,
      variants: vs, groupIds, groupOptions: Object.fromEntries(Object.entries(groupOptions).filter(([g]) => groupIds.includes(g))), taxGroupId: taxGroupId || null, code: code.trim() || null, isActive: active, isAvailable: item.isAvailable ?? true,
    };
    setBusy(true);
    try {
      const res = await api<{ id?: string }>(item.id ? `/menu/items/${item.id}` : "/menu/items", { method: item.id ? "PUT" : "POST", body });
      const id = item.id ?? res.id;
      if (pairs !== null && id) await api(`/menu/items/${id}/pairings`, { method: "PUT", body: { pairIds: pairs } });
      if (branchRows && id) {
        const list = [];
        for (const [i, b] of branchRows.entries()) {
          const bp = b.priceText.trim() === "" || hasVariants ? null : toMinor(b.priceText, cur);
          if (bp !== null && Number.isNaN(bp)) { setBusy(false); return err.set(new ApiError(400, "invalid_input", `Enter a price for ${b.name}, or leave it empty for the menu price.`, `branches.${i}.price`)); }
          list.push({ branchId: b.branchId, hidden: b.hidden, soldOut: b.soldOut, price: bp, variantPrices: hasVariants ? b.variantPrices : {} });
        }
        await api(`/menu/items/${id}/branches`, { method: "PUT", body: { branches: list } });
      }
      toast(item.id ? `${name.trim()} saved` : `${name.trim()} added`);
      onSaved();
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    {picking && <LibraryPicker initial={name} onClose={() => setPicking(false)} onPick={async (d, look) => { await fromLibrary(d, look); setPicking(false); }} />}
    <Drawer open onClose={onClose} title={item.id ? `Edit ${item.name}` : "New item"} width={560}>
      <form className="space-y-5 pb-20" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div>
          <ImagePicker url={image?.url ?? null} onChange={setImage} aspect="aspect-[16/9]" hint="A real photo of the dish sells it. JPG, PNG or WebP, up to 5 MB." />
          {!!data.library && (
            <button type="button" disabled={libBusy} onClick={() => setPicking(true)} className="mt-1.5 text-[13px] font-medium text-brand disabled:text-faint">
              {libBusy ? "Adding photo…" : image ? "Choose another from the photo library" : "Choose from the photo library"}
            </button>
          )}
        </div>
        <Field id="it-name" label="Name" hint={data.library && !item.id ? "Start typing: dishes from the photo library come with a photo." : undefined} error={err.field("name")}>
          <div className="relative">
            <Input id="it-name" autoFocus={!item.id} autoComplete="off" value={name} onChange={(e) => { setName(e.target.value); setSuggest(!item.id && !!data.library); }} onBlur={() => setTimeout(() => setSuggest(false), 150)} placeholder="Masala dosa" invalid={!!err.field("name")} />
            <NameSuggestions query={name} open={suggest} onPick={(d) => void fromLibrary(d)} onClose={() => setSuggest(false)} />
          </div>
        </Field>
        <div>
          <Field id="it-desc" label="Description" hint="Optional. What's in it, how it's served." error={err.field("description")}><Textarea id="it-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          {data.ai && (
            <button type="button" disabled={writing || !name.trim()} onClick={() => void write()} className="mt-1 text-[13px] font-medium text-brand disabled:text-faint">
              {writing ? "Writing…" : description.trim() ? "Rewrite with AI" : "Write with AI"}
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field id="it-cat" label="Category" error={err.field("categoryId")}>
            <Select id="it-cat" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>{data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
          </Field>
          {!hasVariants && <Field id="it-price" label="Price" error={err.field("price")}><PriceInput id="it-price" value={price} onChange={setPrice} currency={cur} invalid={!!err.field("price")} /></Field>}
        </div>

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-heading">Sizes</legend>
          <p className="mb-2.5 text-[13px] text-muted">For a half and full plate, or small and large. Each size has its own price.</p>
          {variants.map((v, i) => (
            <div key={i} className="mb-2 flex items-center gap-2">
              <Input aria-label="Size name" placeholder={i === 0 ? "Half" : "Full"} value={v.name} onChange={(e) => setVariants(variants.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <div className="w-36 shrink-0"><PriceInput value={v.price} onChange={(val) => setVariants(variants.map((x, j) => (j === i ? { ...x, price: val } : x)))} currency={cur} /></div>
              <Button variant="ghost" aria-label="Remove size" onClick={() => setVariants(variants.filter((_, j) => j !== i))}><IconClose /></Button>
            </div>
          ))}
          {err.field("variants") && <p role="alert" className="mb-2 text-[13px] text-bad">{err.field("variants")}</p>}
          <Button size="sm" onClick={() => setVariants(variants.length ? [...variants, { name: "", price: "" }] : [{ name: "", price: price }, { name: "", price: "" }])}><IconPlus />Add a size</Button>
        </fieldset>

        <fieldset>
          <div className="mb-1.5 flex items-center justify-between gap-3">
            <legend className="text-sm font-medium text-heading">Add-ons</legend>
            <Button type="button" size="sm" onClick={() => setGroupEdit({ name: "", min: 0, max: 1, options: [] })}><IconPlus />New add-on group</Button>
          </div>
          {data.groups.length === 0 ? (
            <p className="text-[13px] text-muted">No add-on groups yet. Make one for extras like cheese or a choice of bread.</p>
          ) : (
            <div className="space-y-1.5">
              {data.groups.map((g) => {
                const on = groupIds.includes(g.id);
                const offered = groupOptions[g.id] ?? g.options.map((o) => o.id);
                return (
                  <div key={g.id} className={`rounded-md px-2 py-2 ${on ? "bg-subtle" : "hover:bg-subtle"}`}>
                    <div className="flex items-start gap-3">
                      <input id={`grp-${g.id}`} type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]" checked={on} onChange={(e) => setGroupIds(e.target.checked ? [...groupIds, g.id] : groupIds.filter((x) => x !== g.id))} />
                      <label htmlFor={`grp-${g.id}`} className="min-w-0 flex-1 cursor-pointer">
                        <span className="text-sm text-heading">{g.name}</span>
                        <span className="ml-2 text-[13px] text-muted">{groupRule(g)}</span>
                        {!on && <span className="block text-[13px] text-muted">{g.options.length ? g.options.map((o) => (o.price ? `${o.name} +${money(o.price, cur)}` : o.name)).join(" · ") : "No choices yet"}</span>}
                      </label>
                      <button type="button" className="shrink-0 text-[13px] font-medium text-muted hover:text-heading" onClick={() => setGroupEdit(g)}>Edit</button>
                    </div>
                    {on && g.options.length > 0 && (
                      <div className="mt-2 pl-7">
                        <p className="mb-1.5 text-[12px] text-muted">{offered.length === g.options.length ? "This dish offers every choice. Untick any it doesn't." : `This dish offers ${offered.length} of ${g.options.length} choices.`}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {g.options.map((o) => {
                            const has = offered.includes(o.id);
                            return (
                              <button key={o.id} type="button" aria-pressed={has} onClick={() => toggleChoice(g, o.id)}
                                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] ring-1 ring-inset transition-colors ${has ? "bg-brand-soft text-heading ring-brand/50" : "bg-bg text-faint line-through ring-line hover:text-muted"}`}>
                                {o.name}{o.price ? <span className="tabular-nums text-muted">+{money(o.price, cur)}</span> : null}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {err.field("groupIds") && <p role="alert" className="mt-1.5 text-[13px] text-bad">{err.field("groupIds")}</p>}
        </fieldset>
        {canPair && (
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-heading">Goes well with</legend>
            <p className="mb-2.5 text-[13px] text-muted">Offered to guests and staff when this dish is in the order. Up to three. Without picks, we suggest what guests often order with it.</p>
            <div className="flex flex-wrap gap-1.5">
              {myPairs.map((id) => {
                const it = allItems.find((x) => x.id === id);
                return it ? <span key={id} className="inline-flex items-center gap-1 rounded-full bg-brand-soft py-1 pr-1 pl-3 text-[13px] text-heading">{it.name}<button type="button" aria-label={`Remove ${it.name}`} className="grid size-5 place-items-center rounded-full text-muted hover:bg-bg" onClick={() => setPairs(myPairs.filter((x) => x !== id))}><IconClose /></button></span> : null;
              })}
              {myPairs.length < 3 && (
                <Select aria-label="Add a dish to suggest" value="" onChange={(e) => e.target.value && setPairs([...myPairs, e.target.value])} className="w-auto min-w-[200px]">
                  <option value="">Add a dish…</option>
                  {data.categories.map((c) => (
                    <optgroup key={c.id} label={c.name}>{c.items.filter((i) => i.id !== item.id && !myPairs.includes(i.id)).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</optgroup>
                  ))}
                </Select>
              )}
            </div>
            {autoPairs.length > 0 && <p className="mt-2 text-[13px] text-muted">Guests often add: {autoPairs.map((id) => allItems.find((x) => x.id === id)?.name).filter(Boolean).join(", ")}</p>}
          </fieldset>
        )}

        <Field id="item-code" label="Short code (optional)" error={err.field("code")} hint="Type it on the POS and press Enter to add this item. Letters and numbers, like PT or 101.">
          <Input id="item-code" value={code} maxLength={12} className="max-w-[160px] uppercase" onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} />
        </Field>

        {data.taxGroups?.length > 0 && (
          <Field id="item-tax" label="Tax" error={err.field("taxGroupId")} hint="Change rates under Taxes and bills.">
            <Select id="item-tax" value={taxGroupId} onChange={(e) => setTaxGroupId(e.target.value)}>
              <option value="">Default ({data.taxGroups.find((g) => g.isDefault)?.name ?? "none"})</option>
              {data.taxGroups.filter((g) => !g.isDefault).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </Select>
          </Field>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-heading">Food type</legend>
          <div className="flex flex-wrap gap-2">
            {[{ value: "" as const, label: "Not set" }, ...DIETS].map((d) => (
              <button key={d.value} type="button" aria-pressed={diet === d.value} onClick={() => setDiet(d.value)}
                className={`inline-flex h-8 items-center gap-2 rounded-md px-3 text-[13px] ring-1 ring-inset ${diet === d.value ? "bg-brand-soft font-medium text-heading ring-brand" : "text-ink ring-line-strong hover:bg-subtle"}`}>
                {d.value && <DietMark diet={d.value} size={12} />}{d.label}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="flex items-center justify-between gap-4 rounded-md bg-subtle px-3 py-2.5">
          <span><span className="flex items-center gap-2 text-sm font-medium text-heading">Jain <JainTag /></span><span className="text-[13px] text-muted">No onion, garlic or root vegetables. Guests see the tag.</span></span>
          <Switch checked={jain} onChange={setJain} label="Jain" />
        </label>

        <Field id="item-pack" label="Packaging charge (optional)" error={err.field("packaging")} hint="Added for each one on takeaway and delivery orders, like a box or a container. Taxed with the food.">
          <Input id="item-pack" inputMode="decimal" value={packaging} placeholder="0" className="max-w-[160px]" onChange={(e) => setPackaging(e.target.value)} invalid={!!err.field("packaging")} />
        </Field>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-heading">Allergens</legend>
          <div className="flex flex-wrap gap-1.5">
            {data.allergens.map((a) => {
              const on = allergens.includes(a);
              return (
                <button key={a} type="button" aria-pressed={on} onClick={() => setAllergens(on ? allergens.filter((x) => x !== a) : [...allergens, a])}
                  className={`h-7 rounded-full px-3 text-[13px] ring-1 ring-inset ${on ? "bg-warn-soft font-medium text-warn ring-warn/40" : "text-muted ring-line-strong hover:bg-subtle hover:text-heading"}`}>
                  {ALLERGEN_LABEL[a] ?? a}
                </button>
              );
            })}
          </div>
        </fieldset>

        {rows.length > 1 && (
          <fieldset>
            <legend className="mb-1 text-sm font-medium text-heading">Branches</legend>
            <p className="mb-2 text-[13px] text-muted">Where this dish is served, and a different price for a branch. Leave the price empty to use {hasVariants ? "the size prices" : "the menu price"}.</p>
            <div className="overflow-hidden rounded-md ring-1 ring-line">
              <table className="w-full text-sm">
                <thead className="bg-subtle text-left text-[12px] text-muted"><tr><th className="px-3 py-2 font-medium">Branch</th><th className="py-2 font-medium">Serves it</th><th className="py-2 font-medium">Sold out</th>{!hasVariants && <th className="py-2 pr-3 font-medium">Price</th>}</tr></thead>
                <tbody className="divide-y divide-line">
                  {rows.map((b, i) => {
                    const set = (patch: Partial<BranchRow & { priceText: string }>) => setBranchRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                    return (
                      <tr key={b.branchId}>
                        <td className="px-3 py-2 text-heading">{b.name}</td>
                        <td className="py-2"><Switch label={`Served at ${b.name}`} checked={!b.hidden} onChange={(v) => set({ hidden: !v })} /></td>
                        <td className="py-2"><Switch label={`Sold out at ${b.name}`} checked={b.soldOut} disabled={b.hidden} onChange={(v) => set({ soldOut: v })} /></td>
                        {!hasVariants && <td className="py-1.5 pr-3"><Input aria-label={`Price at ${b.name}`} inputMode="decimal" value={b.priceText} disabled={b.hidden} placeholder={price || "Menu price"} onChange={(e) => set({ priceText: e.target.value })} className="w-28" invalid={!!err.field(`branches.${i}.price`)} /></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </fieldset>
        )}

        <label className="flex items-center justify-between gap-4 rounded-md bg-subtle px-3 py-2.5">
          <span><span className="block text-sm font-medium text-heading">Show to guests</span><span className="text-[13px] text-muted">Turn off to keep it for later without deleting it.</span></span>
          <Switch checked={active} onChange={setActive} label="Show to guests" />
        </label>
        {err.general && <p role="alert" className="text-sm text-bad">{err.general}</p>}

        <div className="fixed right-0 bottom-0 flex w-full max-w-[560px] items-center justify-end gap-2 border-t border-line bg-bg px-5 py-3">
          {err.any && <p role="alert" className="mr-auto min-w-0 truncate text-[13px] text-bad" title={err.any}>{err.any}</p>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={busy}>{item.id ? "Save item" : "Add item"}</Button>
        </div>
      </form>
    </Drawer>
    {groupEdit && <GroupDialog group={groupEdit} currency={cur} onClose={() => setGroupEdit(null)} onSaved={async (id) => {
          const isNew = !groupEdit.id;
          setGroupEdit(null);
          await onGroupsChanged();
          if (isNew && id) setGroupIds((g) => (g.includes(id) ? g : [...g, id]));
        }} />}
    </>
  );
}

/* ---------------------------------------------------------------- add-on groups */

function Groups({ groups, cats, currency, manage, onEdit, onDelete }: { groups: Group[]; cats: Category[]; currency: string; manage: boolean; onEdit: (g: Group) => void; onDelete: (g: Group) => void }) {
  if (groups.length === 0)
    return <Card><Empty title="No add-on groups yet" action={manage && <Button variant="primary" onClick={() => onEdit({ id: "", name: "", min: 0, max: 1, options: [] } as unknown as Group)}><IconPlus />Add-on group</Button>}>Make a group once, like &quot;Extra toppings&quot; or &quot;Choose your bread&quot;, and attach it to any item.</Empty></Card>;
  const usage = (g: Group) => cats.flatMap((c) => c.items).filter((i) => i.groupIds.includes(g.id));
  return (
    <div className="grid items-start gap-4 md:grid-cols-2">
      {groups.map((g) => {
        const used = usage(g);
        return (
          <Card key={g.id} title={g.name} description={`${groupRule(g)} · on ${used.length} item${used.length === 1 ? "" : "s"}`} actions={manage && <Menu label={`${g.name} actions`} items={[{ label: "Edit", onSelect: () => onEdit(g) }, { label: "Delete", danger: true, onSelect: () => onDelete(g) }]} />} flush>
            <ul className="divide-y divide-line">
              {g.options.map((o) => (
                <li key={o.id} className="flex items-center justify-between px-5 py-2 text-sm">
                  <span className={o.isAvailable ? "text-ink" : "text-faint line-through"}>{o.name}</span>
                  <span className="text-muted tabular-nums">{o.price ? `+${money(o.price, currency)}` : "Free"}</span>
                </li>
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}

interface OptionRow { id?: string; name: string; price: string; isAvailable: boolean }

function GroupDialog({ group, currency, onClose, onSaved }: { group: Partial<Group>; currency: string; onClose: () => void; onSaved: (id?: string) => void }) {
  const [name, setName] = useState(group.name ?? "");
  const [min, setMin] = useState(String(group.min ?? 0));
  const [max, setMax] = useState(String(group.max ?? 1));
  // Most groups are either extras (pick any) or a single required choice; custom shows the two numbers.
  const n0 = group.options?.length ?? 0;
  const [mode, setMode] = useState<"any" | "one" | "custom">(!group.id ? "any" : group.min === 0 && n0 > 1 && (group.max ?? 1) >= n0 ? "any" : group.min === 1 && group.max === 1 ? "one" : "custom");
  const [options, setOptions] = useState<OptionRow[]>(group.options?.length ? group.options.map((o) => ({ id: o.id, name: o.name, price: o.price ? fromMinor(o.price, currency) : "", isAvailable: o.isAvailable })) : [{ name: "", price: "", isAvailable: true }, { name: "", price: "", isAvailable: true }]);
  const [busy, setBusy] = useState(false);
  const err = useFormError();
  const toast = useToast();
  async function save() {
    err.clear();
    const rows = options.filter((o) => o.name.trim() || o.price.trim());
    const opts = [];
    for (const o of rows) {
      const p = o.price.trim() ? toMinor(o.price, currency) : 0;
      if (p === null || Number.isNaN(p)) return err.set(new ApiError(400, "invalid_input", `Enter a price for ${o.name || "each choice"}, or leave it empty for free.`, "options"));
      opts.push({ id: o.id, name: o.name, price: p, isAvailable: o.isAvailable });
    }
    const mx = mode === "any" ? Math.max(1, opts.length) : mode === "one" ? 1 : Math.max(1, Math.min(Number(max) || 1, opts.length || 1));
    const mn = mode === "any" ? 0 : mode === "one" ? 1 : Math.min(mx, Math.max(0, Number(min) || 0));
    setBusy(true);
    try {
      const r = await api<{ id?: string }>(group.id ? `/menu/groups/${group.id}` : "/menu/groups", { method: group.id ? "PUT" : "POST", body: { name, min: mn, max: mx, options: opts } });
      toast(group.id ? "Add-on group saved" : `${name.trim()} added`);
      onSaved(r?.id ?? group.id);
    } catch (e) {
      err.set(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} width={560} title={group.id ? `Edit ${group.name}` : "New add-on group"} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void save()}>{group.id ? "Save" : "Add group"}</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field id="g-name" label="Name" hint="Guests see this as the question, so phrase it like one." error={err.field("name")}><Input id="g-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Choose your bread" invalid={!!err.field("name")} /></Field>
        <div>
          <p className="mb-1.5 text-sm font-medium text-heading">How many can they pick?</p>
          <Segmented<"any" | "one" | "custom"> label="How many can they pick" value={mode} onChange={setMode} options={[{ value: "any", label: "Any of them" }, { value: "one", label: "Exactly one" }, { value: "custom", label: "Custom" }]} />
          <p className="mt-1.5 text-[13px] text-muted">{mode === "any" ? "Extras like cheese, mayo or an extra patty: they can add none, one or several." : mode === "one" ? "A required choice, like the bread or the spice level." : "Set the fewest and most they can pick."}</p>
        </div>
        {mode === "custom" && <><div className="grid grid-cols-2 gap-3">
          <Field id="g-min" label="Fewest they must pick" hint="0 makes it optional." error={err.field("min")}><Input id="g-min" type="number" min={0} max={50} value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <Field id="g-max" label="Most they can pick" error={err.field("max")}><Input id="g-max" type="number" min={1} max={50} value={max} onChange={(e) => setMax(e.target.value)} /></Field>
        </div>
        <p className="-mt-1 text-[13px] text-muted">Guests see: {groupRule({ min: Math.min(Number(max) || 1, Math.max(0, Number(min) || 0)), max: Math.max(1, Number(max) || 1) })}. For a thali, &ldquo;choose 2 sabzis&rdquo; is 2 and 2.</p></>}
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-heading">Choices</legend>
          {options.map((o, i) => (
            <div key={i} className="mb-2 flex items-center gap-2">
              <Input aria-label="Choice name" placeholder={["Butter naan", "Garlic naan", "Tandoori roti"][i] ?? "Choice"} value={o.name} onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <div className="w-32 shrink-0"><PriceInput value={o.price} placeholder="Free" onChange={(v) => setOptions(options.map((x, j) => (j === i ? { ...x, price: v } : x)))} currency={currency} /></div>
              {group.id && <Switch checked={o.isAvailable} onChange={(v) => setOptions(options.map((x, j) => (j === i ? { ...x, isAvailable: v } : x)))} label={`${o.name || "Choice"} in stock`} />}
              <Button variant="ghost" aria-label="Remove choice" disabled={options.length === 1} onClick={() => setOptions(options.filter((_, j) => j !== i))}><IconClose /></Button>
            </div>
          ))}
          {err.field("options") && <p role="alert" className="mb-2 text-[13px] text-bad">{err.field("options")}</p>}
          <Button size="sm" onClick={() => setOptions([...options, { name: "", price: "", isAvailable: true }])}><IconPlus />Add a choice</Button>
        </fieldset>
        {err.general && <p role="alert" className="text-sm text-bad">{err.general}</p>}
      </form>
    </Dialog>
  );
}
