"use client";
import { useEffect, useState } from "react";
import { IconChevronDown, IconTrash } from "@/components/icons";
import { useToast } from "@/components/toast";
import { Button, Dialog, Input, Select, Skeleton } from "@/components/ui";
import { api, ApiError, useApi } from "@/lib/client";

interface Routing {
  stations: { id: string; name: string }[];
  categories: { id: string; name: string; stationId: string | null; items: { id: string; name: string; stationId: string | null }[] }[];
}

/**
 * Stations and where each dish is cooked. A category picks a station; an item can go somewhere else.
 * Anything without a station goes to the main kitchen.
 */
export function StationsDialog({ onClose }: { onClose: () => void }) {
  const { data, error, reload } = useApi<Routing>("/kitchen-stations");
  const toast = useToast();
  const [name, setName] = useState("");
  const [nameErr, setNameErr] = useState<string | null>(null);
  const [cats, setCats] = useState<Record<string, string>>({});
  const [items, setItems] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setCats(Object.fromEntries(data.categories.map((c) => [c.id, c.stationId ?? ""])));
    setItems(Object.fromEntries(data.categories.flatMap((c) => c.items.map((i) => [i.id, i.stationId ?? ""]))));
  }, [data]);

  async function add() {
    setNameErr(null);
    try {
      await api("/kitchen-stations", { method: "POST", body: { name } });
      setName("");
      void reload();
    } catch (e) {
      setNameErr((e as ApiError).message);
    }
  }
  async function rename() {
    if (!renaming) return;
    try {
      await api(`/kitchen-stations/${renaming.id}`, { method: "PATCH", body: { name: renaming.name } });
      setRenaming(null);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function remove(id: string, n: string) {
    try {
      await api(`/kitchen-stations/${id}`, { method: "DELETE" });
      toast(`${n} removed. Its dishes now go to the main kitchen.`);
      void reload();
    } catch (e) {
      toast((e as Error).message, "bad");
    }
  }
  async function save() {
    if (!data) return;
    setBusy(true);
    const changedCats = Object.fromEntries(data.categories.filter((c) => (c.stationId ?? "") !== cats[c.id]).map((c) => [c.id, cats[c.id] || null]));
    const changedItems = Object.fromEntries(data.categories.flatMap((c) => c.items).filter((i) => (i.stationId ?? "") !== items[i.id]).map((i) => [i.id, items[i.id] || null]));
    try {
      await api("/kitchen-stations/routing", { method: "PUT", body: { categories: changedCats, items: changedItems } });
      toast("Routing saved. New tickets follow it.");
      onClose();
    } catch (e) {
      toast((e as Error).message, "bad");
      setBusy(false);
    }
  }

  const stationName = (id: string) => (id ? data?.stations.find((s) => s.id === id)?.name : null) ?? "Main kitchen";

  return (
    <Dialog open onClose={onClose} title="Kitchen stations" width={640}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!data || busy} onClick={() => void save()}>{busy ? "Saving…" : "Save routing"}</Button></>}>
      {error && <p className="text-sm text-bad">{error.message}</p>}
      {!data ? <Skeleton className="h-48" /> : (
        <div className="space-y-6">
          <section>
            <p className="text-sm text-muted">Each station gets its own tickets, so the bar only sees drinks and the grill only sees grills. Set a kitchen screen to one station from the Station menu on that screen.</p>
            <ul className="mt-3 divide-y divide-line rounded-md ring-1 ring-line">
              <li className="flex h-10 items-center px-3 text-sm text-muted">Main kitchen <span className="ml-2 text-[12px] text-faint">anything without a station</span></li>
              {data.stations.map((s) => (
                <li key={s.id} className="flex h-10 items-center gap-2 px-3 text-sm">
                  {renaming?.id === s.id ? (
                    <form className="flex flex-1 items-center gap-2" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
                      <Input autoFocus aria-label="Station name" value={renaming.name} onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} className="h-7 flex-1" maxLength={40} />
                      <Button size="sm" type="submit">Save</Button>
                      <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
                    </form>
                  ) : (
                    <>
                      <span className="flex-1 font-medium text-heading">{s.name}</span>
                      <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: s.id, name: s.name })}>Rename</Button>
                      <button type="button" aria-label={`Remove ${s.name}`} onClick={() => void remove(s.id, s.name)} className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-bad-soft hover:text-bad"><IconTrash /></button>
                    </>
                  )}
                </li>
              ))}
            </ul>
            <form className="mt-2 flex items-start gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
              <div className="flex-1">
                <Input aria-label="New station" placeholder="Add a station, like Bar or Tandoor" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} invalid={!!nameErr} />
                {nameErr && <p className="mt-1 text-[13px] text-bad">{nameErr}</p>}
              </div>
              <Button type="submit" disabled={!name.trim()}>Add</Button>
            </form>
          </section>

          {data.stations.length > 0 && (
            <section>
              <h3 className="text-sm font-semibold text-heading">Where dishes are cooked</h3>
              <p className="mt-0.5 text-[13px] text-muted">Pick a station for each category. Open a category to send single dishes somewhere else.</p>
              <ul className="mt-3 divide-y divide-line rounded-md ring-1 ring-line">
                {data.categories.map((c) => {
                  const differ = c.items.filter((i) => items[i.id]).length;
                  return (
                    <li key={c.id}>
                      <div className="flex items-center gap-2 px-3 py-2">
                        <button type="button" onClick={() => setOpen({ ...open, [c.id]: !open[c.id] })} aria-expanded={!!open[c.id]} className="flex flex-1 items-center gap-1.5 text-left text-sm font-medium text-heading">
                          <IconChevronDown className={`text-muted transition-transform ${open[c.id] ? "" : "-rotate-90"}`} />{c.name}
                          <span className="font-normal text-muted">· {c.items.length} item{c.items.length === 1 ? "" : "s"}{differ ? `, ${differ} elsewhere` : ""}</span>
                        </button>
                        <Select aria-label={`Station for ${c.name}`} value={cats[c.id] ?? ""} onChange={(e) => setCats({ ...cats, [c.id]: e.target.value })} className="h-8 w-44">
                          <option value="">Main kitchen</option>
                          {data.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </Select>
                      </div>
                      {open[c.id] && (
                        <ul className="border-t border-line bg-subtle/60">
                          {c.items.map((i) => (
                            <li key={i.id} className="flex items-center gap-2 py-1.5 pr-3 pl-8 text-sm">
                              <span className="flex-1 text-ink">{i.name}</span>
                              <Select aria-label={`Station for ${i.name}`} value={items[i.id] ?? ""} onChange={(e) => setItems({ ...items, [i.id]: e.target.value })} className="h-8 w-44">
                                <option value="">Same as category ({stationName(cats[c.id] ?? "")})</option>
                                {data.stations.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                              </Select>
                            </li>
                          ))}
                          {c.items.length === 0 && <li className="py-2 pl-8 text-[13px] text-muted">No items in this category.</li>}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}
