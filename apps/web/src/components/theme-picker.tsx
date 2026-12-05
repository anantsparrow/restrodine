"use client";
import { useMe } from "@/components/app-shell";
import { IconExternal } from "@/components/icons";
import { Dish, DishList, type HeaderInfo, MenuHeader, SectionTitle } from "@/components/menu-view";
import { printFontVars } from "@/components/print/fonts";
import { Card } from "@/components/ui";
import { useApi } from "@/lib/client";
import type { MenuData } from "@/lib/menu";
import { MENU_THEMES, type MenuTheme, themeStyle } from "@/lib/menu-themes";

/** Menu themes, each previewed with the restaurant's own dishes, logo and cover as guests will see them. */
export function ThemePicker({ value, onChange, accent, slug, header }: { value: string; onChange: (v: string) => void; accent: string; slug: string; header: HeaderInfo }) {
  const { me } = useMe();
  const { data: menu } = useApi<MenuData>("/menu");
  const r: HeaderInfo = { ...header, name: me?.restaurant?.name ?? "" };
  const cats = (menu?.categories ?? []).filter((c) => c.isActive).map((c) => ({ ...c, items: c.items.filter((i) => i.isActive) })).filter((c) => c.items.length).slice(0, 2);
  const current = MENU_THEMES.find((t) => t.id === value) ?? MENU_THEMES[0];

  return (
    <Card title="Menu theme" description="How your menu looks when a guest scans the QR code. Every theme uses your colour, logo and cover photo."
      actions={<a href={`/r/${slug}?theme=${current.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-brand">Open {current.name} full size<IconExternal /></a>}>
      <ul className={`grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-5 ${printFontVars}`}>
        {MENU_THEMES.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => onChange(t.id)} aria-pressed={value === t.id}
              className={`block w-full rounded-xl p-1.5 text-left ring-2 transition-shadow ${value === t.id ? "ring-brand" : "ring-transparent hover:ring-line-strong"}`}>
              <Phone theme={t} accent={accent} r={r} cats={cats} currency={menu?.currency ?? "INR"} />
              <span className="mt-2 flex items-baseline justify-between gap-2 px-1">
                <span className="text-sm font-medium text-heading">{t.name}</span>
                {value === t.id && <span className="text-[12px] font-medium text-brand">Selected</span>}
              </span>
              <span className="block px-1 text-[12px] text-muted">{t.hint}</span>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** A phone-sized slice of the real guest menu, drawn at 390px wide and scaled down. */
function Phone({ theme, accent, r, cats, currency }: { theme: MenuTheme; accent: string; r: HeaderInfo; cats: MenuData["categories"]; currency: string }) {
  const scale = 0.48;
  return (
    <div className="relative mx-auto overflow-hidden rounded-[18px] shadow-[0_1px_4px_rgba(0,0,0,.18)] ring-1 ring-line" style={{ width: 390 * scale, height: 700 * scale }} aria-hidden="true">
      <div className="pointer-events-none absolute top-0 left-0 bg-bg text-ink" style={{ ...themeStyle(theme, accent), width: 390, height: 700, transform: `scale(${scale})`, transformOrigin: "top left" }}>
        <MenuHeader theme={theme} r={r} accent={accent} table="4" />
        <div className="px-5 pb-6">
          {cats.map((c) => (
            <section key={c.id} className="pt-6">
              <SectionTitle theme={theme} name={c.name} />
              <DishList theme={theme}>
                {c.items.slice(0, theme.layout === "grid" ? 4 : 3).map((it) => (
                  <Dish key={it.id} theme={theme} item={it} currency={currency} accent={accent} inCart={0} canOrder onOpen={() => {}} preview />
                ))}
              </DishList>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
