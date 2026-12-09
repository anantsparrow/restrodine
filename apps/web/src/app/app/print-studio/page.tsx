"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { has, takesOrders, useMe } from "@/components/app-shell";
import { IconPrint } from "@/components/icons";
import { Card, type CardContent, DESIGNS, FORMATS, type Format } from "@/components/print/designs";
import { MenuPrint, MENU_STYLES } from "@/components/print/menu-designs";
import { Banner, Button, Field, Input, PageHeader, Select, Skeleton, Switch } from "@/components/ui";
import { useApi } from "@/lib/client";
import type { MenuData } from "@/lib/menu";
import { bookLink, menuLink, tableLink, waitLink } from "@/lib/qr";
import type { TablesData } from "@/lib/tables";

type Purpose = "tables" | "menu" | "waitlist" | "review" | "booking" | "upi" | "printed-menu";
const PURPOSES: { value: Purpose; label: string; headline: string; subline: string; feature?: string }[] = [
  { value: "tables", label: "Table QR codes", headline: "Scan to order", subline: "Browse the menu and order. It goes straight to the kitchen." },
  { value: "menu", label: "Menu QR", headline: "Scan for our menu", subline: "See every dish, with prices and photos." },
  { value: "printed-menu", label: "Printed menu", headline: "", subline: "" },
  { value: "review", label: "Google reviews", headline: "Loved it? Tell Google", subline: "Scan to leave a review. It takes a minute and helps us a lot.", feature: "feedback" },
  { value: "waitlist", label: "Waitlist door", headline: "Join the queue", subline: "Scan, add your name, and we'll tell you when your table is ready.", feature: "waitlist" },
  { value: "booking", label: "Book a table", headline: "Book your next visit", subline: "Scan to reserve a table.", feature: "reservations" },
  { value: "upi", label: "UPI pay", headline: "Pay here by UPI", subline: "Scan with any UPI app." },
];

interface Ordering { settings: { accent: string }; logoUrl: string | null; coverUrl: string | null }
const mm = (n: number) => `${n}mm`;

export default function PrintStudio() {
  const { me } = useMe();
  const r = me?.restaurant;
  const feats = r?.plan.features ?? [];
  // The menu's look (logo, colour) comes from /menu-look, which every plan with a QR menu can read.
  const canLook = has(me, "qr_menu", "qr_ordering");
  const hasTables = has(me, "tables", "qr_ordering");
  const { data: lookData, error: lookError } = useApi<Ordering>(me && canLook ? "/menu-look" : null);
  const ordering: Ordering | undefined = lookData ?? (me && (!canLook || lookError) ? { settings: { accent: "#0e7470" }, logoUrl: null, coverUrl: null } : undefined);
  const { data: tablesData } = useApi<TablesData>(me && hasTables ? "/tables" : null);
  const tables: TablesData | undefined = tablesData ?? (me && !hasTables ? ({ areas: [], tables: [], slug: r?.slug ?? "" } as unknown as TablesData) : undefined);
  const { data: feedback } = useApi<{ settings: { googleReviewUrl: string | null } }>(feats.includes("feedback") ? "/feedback?days=7" : null);
  const { data: billing } = useApi<{ settings: { upiId: string } }>(me && takesOrders(me) ? "/billing-settings" : null);
  const { data: menu } = useApi<MenuData>("/menu");

  const [purpose, setPurpose] = useState<Purpose>("tables");
  const [formatId, setFormatId] = useState("tent");
  const [designId, setDesignId] = useState(DESIGNS[0].id);
  const [mood, setMood] = useState("All");
  const [text, setText] = useState({ headline: "", subline: "", footer: "" });
  const [accent, setAccent] = useState<string | null>(null);
  const [showLogo, setShowLogo] = useState(true);
  const [area, setArea] = useState("all");
  const [copies, setCopies] = useState(1);
  const [menuStyle, setMenuStyle] = useState<string>(MENU_STYLES[0].id);
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    const h = window.location.hash.slice(1) as Purpose;
    if (PURPOSES.some((x) => x.value === h)) { setPurpose(h); if (h !== "tables") setFormatId("poster"); }
  }, []);
  // Without tables there are no table cards: start on the menu QR.
  useEffect(() => {
    if (me && !hasTables && purpose === "tables") { setPurpose("menu"); setFormatId("poster"); }
  }, [me, hasTables, purpose]);

  const p = PURPOSES.find((x) => x.value === purpose)!;
  useEffect(() => setText((t) => ({ ...t, headline: p.headline, subline: p.subline })), [p]);
  const format = FORMATS.find((f) => f.id === formatId)!;
  const design = DESIGNS.find((d) => d.id === designId)!;
  const color = accent ?? ordering?.settings.accent ?? "#0e7470";
  const upiId = billing?.settings.upiId ?? "";
  const google = feedback?.settings.googleReviewUrl ?? "";

  const link = useMemo(() => {
    if (!r || !origin) return "";
    switch (purpose) {
      case "menu": return menuLink(r.slug, r.domain);
      case "waitlist": return waitLink(r.slug, r.domain);
      case "booking": return bookLink(r.slug, r.domain);
      case "review": return google;
      case "upi": return upiId ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(r.name)}&cu=INR` : "";
      default: return "";
    }
  }, [purpose, r, origin, google, upiId]);

  const allTables = (tables?.tables ?? []).filter((t) => t.isActive && (area === "all" || t.areaId === area));
  const base: Omit<CardContent, "label" | "qr"> = {
    restaurant: r?.name ?? "", logoUrl: ordering?.logoUrl ?? null, coverUrl: ordering?.coverUrl ?? null,
    headline: text.headline, subline: text.subline, footer: text.footer, showLogo,
  };
  const cards: CardContent[] = purpose === "tables"
    ? allTables.map((t) => ({ ...base, label: t.name, qr: tableLink(tables!.slug, t.qrToken, r?.domain) }))
    : link ? Array.from({ length: copies }, () => ({ ...base, label: "", qr: link })) : [];
  const sample: CardContent = cards[0] ?? { ...base, label: purpose === "tables" ? "T4" : "", qr: link || `${origin}/r/${r?.slug ?? ""}` };
  const missing = purpose === "review" && !google ? "Add your Google review link under Feedback first." : purpose === "upi" && !upiId ? "Add your UPI ID under Taxes and bills first." : null;
  const moods = ["All", ...Array.from(new Set(DESIGNS.map((d) => d.mood)))];
  const shown = DESIGNS.filter((d) => mood === "All" || d.mood === mood);
  const land = format.card[0] > format.card[1] * 1.15;
  const thumbW = 168, thumbH = (thumbW * format.card[1]) / format.card[0];
  // The big preview fits a 560 × 640 box whatever the shape.
  const previewW = Math.min(560, (640 * format.card[0]) / format.card[1]);

  if (!r || !ordering || !tables) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-[480px]" /></div>;

  return (
    <div>
      <div className="no-print">
        <PageHeader title="Print studio" description="Table tents, standees, posters and stickers with your QR codes, and printed menus. Print at home on A4, or send the PDF to a print shop."
          actions={<Button variant="primary" disabled={purpose === "printed-menu" ? !menu : cards.length === 0 || !!missing} onClick={() => window.print()}><IconPrint />Print or save PDF</Button>} />
        <div className="mb-5 flex flex-wrap gap-2">
          {PURPOSES.filter((x) => !x.feature || feats.includes(x.feature)).filter((x) => x.value !== "tables" || hasTables).filter((x) => x.value !== "upi" || (r.currency === "INR" && takesOrders(me))).map((x) => (
            <button key={x.value} type="button" onClick={() => setPurpose(x.value)} aria-pressed={purpose === x.value}
              className={`h-9 rounded-full px-4 text-sm font-medium ring-1 ring-inset ${purpose === x.value ? "bg-heading text-bg ring-heading" : "text-body ring-line-strong hover:bg-subtle"}`}>{x.label}</button>
          ))}
        </div>

        {purpose === "printed-menu" ? (
          <MenuStudio menu={menu} style={menuStyle} setStyle={setMenuStyle} accent={color} setAccent={setAccent} restaurant={r.name} logoUrl={showLogo ? ordering.logoUrl : null} qr={menuLink(r.slug, r.domain)} showLogo={showLogo} setShowLogo={setShowLogo} />
        ) : (
          <div className="grid gap-6 xl:grid-cols-[320px_minmax(0,1fr)]">
            <aside className="space-y-4">
              <Field id="ps-format" label="Size" hint={format.hint}>
                <Select id="ps-format" value={formatId} onChange={(e) => setFormatId(e.target.value)}>{FORMATS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select>
              </Field>
              {purpose === "tables" ? (
                tables.areas.length > 0 && (
                  <Field id="ps-area" label="Tables" hint={`${allTables.length} card${allTables.length === 1 ? "" : "s"}, one per table. Paused tables are left out.`}>
                    <Select id="ps-area" value={area} onChange={(e) => setArea(e.target.value)}><option value="all">Every area</option>{tables.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
                  </Field>
                )
              ) : (
                <Field id="ps-copies" label="Copies"><Select id="ps-copies" value={copies} onChange={(e) => setCopies(Number(e.target.value))}>{[1, 2, 4, 6, 8, 12, 24].map((n) => <option key={n} value={n}>{n}</option>)}</Select></Field>
              )}
              <Field id="ps-head" label="Headline"><Input id="ps-head" value={text.headline} maxLength={40} onChange={(e) => setText({ ...text, headline: e.target.value })} /></Field>
              <Field id="ps-sub" label="Line under it"><Input id="ps-sub" value={text.subline} maxLength={90} onChange={(e) => setText({ ...text, subline: e.target.value })} /></Field>
              <Field id="ps-foot" label="Footer (optional)" hint="Wi-Fi details, your Instagram, opening hours."><Input id="ps-foot" value={text.footer} maxLength={70} placeholder="Wi-Fi: SpiceGuest · @spiceroute" onChange={(e) => setText({ ...text, footer: e.target.value })} /></Field>
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="ps-accent" className="text-sm font-medium text-heading">Your colour</label>
                <span className="flex items-center gap-2">
                  <input id="ps-accent" type="color" value={color} onChange={(e) => setAccent(e.target.value)} className="h-8 w-12 cursor-pointer rounded border border-line" />
                  {accent && <button type="button" className="text-[13px] text-muted hover:text-heading" onClick={() => setAccent(null)}>Reset</button>}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3"><span className="text-sm font-medium text-heading">Show logo</span><Switch checked={showLogo} onChange={setShowLogo} label="Show logo" /></div>
              {!ordering.logoUrl && <p className="text-[13px] text-muted">Add a logo under QR ordering to put it on your designs.</p>}
              {missing && <Banner tone="warn">{missing}</Banner>}
            </aside>

            <section>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Style">
                  {moods.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={mood === m} onClick={() => setMood(m)}
                      className={`h-8 rounded-full px-3 text-[13px] font-medium ring-1 ring-inset ${mood === m ? "bg-brand-soft text-heading ring-brand" : "text-muted ring-line hover:text-heading"}`}>{m}</button>
                  ))}
                </div>
                <p className="text-[13px] text-muted">{shown.length} designs</p>
              </div>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
                {shown.map((d) => (
                  <li key={d.id}>
                    <button type="button" onClick={() => setDesignId(d.id)} aria-pressed={designId === d.id} className={`block w-full rounded-lg p-1.5 text-left ring-2 transition-shadow ${designId === d.id ? "ring-brand" : "ring-transparent hover:ring-line-strong"}`}>
                      <div className="flex justify-center rounded-md bg-subtle p-2">
                        <Card design={d} content={sample} accent={color} landscape={land} style={{ width: thumbW, height: thumbH, borderRadius: formatId === "sticker" ? 10 : 2, boxShadow: "0 1px 3px rgba(0,0,0,.15)" }} />
                      </div>
                      <p className="mt-1.5 px-1 text-[13px] font-medium text-heading">{d.name}</p>
                    </button>
                  </li>
                ))}
              </ul>
              <h2 className="mt-8 mb-1 text-sm font-semibold text-heading">{design.name} · {format.name}</h2>
              <p className="mb-3 text-[13px] text-muted">{format.card[0]} × {format.card[1]} mm{format.fold ? ". The top half prints upside down: fold along the middle and it stands up, readable from both sides." : "."}</p>
              <div className="flex justify-center rounded-lg bg-subtle p-6">
                <Card design={design} content={sample} accent={color} landscape={land} style={{ width: previewW, height: (previewW * format.card[1]) / format.card[0], borderRadius: formatId === "sticker" ? 16 : 0, boxShadow: "0 2px 10px rgba(0,0,0,.18)" }} />
              </div>
            </section>
          </div>
        )}
      </div>

      {/* What prints: sheets of paper at real size. Hidden on screen. */}
      {purpose === "printed-menu" ? (
        menu && <div className="hidden print:block"><MenuPrint menu={menu} styleId={menuStyle} accent={color} restaurant={r.name} logoUrl={showLogo ? ordering.logoUrl : null} qr={menuLink(r.slug, r.domain)} /></div>
      ) : (
        <Sheets format={format} cards={cards} render={(c, flip) => (
          <Card design={design} content={c} accent={color} landscape={land} style={{ width: mm(format.card[0]), height: mm(format.card[1]), borderRadius: formatId === "sticker" ? "4mm" : 0, transform: flip ? "rotate(180deg)" : undefined }} />
        )} />
      )}
    </div>
  );
}

/** Lays cards on sheets of paper, with light cut lines between them. */
function Sheets({ format, cards, render }: { format: Format; cards: CardContent[]; render: (c: CardContent, flip: boolean) => React.ReactNode }) {
  const per = format.fold ? 1 : format.cols * format.rows;
  const pages: CardContent[][] = [];
  for (let i = 0; i < cards.length; i += per) pages.push(cards.slice(i, i + per));
  const [w, h] = format.sheet;
  return (
    <div className="hidden print:block">
      <style>{`@page { size: ${w}mm ${h}mm; margin: 0 } @media print { html, body { background: #fff !important } }`}</style>
      {pages.map((pg, i) => (
        <div key={i} style={{ width: mm(w), height: mm(h), display: "flex", alignItems: "center", justifyContent: "center", breakAfter: "page", overflow: "hidden" }}>
          {format.fold ? (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {render(pg[0], true)}
              <div style={{ height: 0, borderTop: "0.2mm dashed #bbb" }} />
              {render(pg[0], false)}
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: `repeat(${format.cols}, ${mm(format.card[0])})`, gridAutoRows: mm(format.card[1]), gap: mm(format.gap) }}>
              {pg.map((c, j) => <div key={j} style={{ outline: format.gap ? undefined : "0.2mm dashed #ccc" }}>{render(c, false)}</div>)}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function MenuStudio({ menu, style, setStyle, accent, setAccent, restaurant, logoUrl, qr, showLogo, setShowLogo }: { menu: MenuData | null; style: string; setStyle: (v: string) => void; accent: string; setAccent: (v: string) => void; restaurant: string; logoUrl: string | null; qr: string; showLogo: boolean; setShowLogo: (v: boolean) => void }) {
  const box = useRef<HTMLElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setZoom(Math.min(1, (el.clientWidth - 48) / 794)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [menu]);
  if (!menu) return <Skeleton className="h-96" />;
  return (
    <div className="grid gap-6 xl:grid-cols-[320px_minmax(0,1fr)]">
      <aside className="space-y-4">
        <p className="text-sm text-muted">Your menu as it is now, laid out on A4. Sold-out dishes are included; paused ones are left out. Change a dish in Menu and print again.</p>
        <div className="space-y-2">
          {MENU_STYLES.map((s) => (
            <button key={s.id} type="button" onClick={() => setStyle(s.id)} aria-pressed={style === s.id} className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-left text-sm ring-1 ring-inset ${style === s.id ? "bg-brand-soft font-medium ring-brand" : "ring-line-strong hover:bg-subtle"}`}>
              <span>{s.name}</span><span className="text-[12px] text-muted">{s.hint}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="pm-accent" className="text-sm font-medium text-heading">Your colour</label>
          <input id="pm-accent" type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-8 w-12 cursor-pointer rounded border border-line" />
        </div>
        <div className="flex items-center justify-between gap-3"><span className="text-sm font-medium text-heading">Show logo</span><Switch checked={showLogo} onChange={setShowLogo} label="Show logo" /></div>
      </aside>
      <section ref={box} className="overflow-hidden rounded-lg bg-subtle p-6">
        {/* Shown at A4 width, zoomed down to fit the column. */}
        <div className="mx-auto w-[210mm] shadow-[0_2px_10px_rgba(0,0,0,.18)]" style={{ zoom }}>
          <MenuPrint menu={menu} styleId={style} accent={accent} restaurant={restaurant} logoUrl={logoUrl} qr={qr} screen />
        </div>
      </section>
    </div>
  );
}
