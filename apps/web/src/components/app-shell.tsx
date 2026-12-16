"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { IconArrowLeft, IconArrowRight, IconCheck, IconHistory, IconChevrons, IconExternal, IconList, IconLock, IconLogout, IconShield, IconSidebar, IconUser } from "./icons";
import { Mark } from "./logo";
import { ToastProvider } from "./toast";
import { api, type ApiError } from "@/lib/client";
import { forgetDevice } from "./pwa";
import type { Me } from "@/lib/types";

export type NavItem = { href: string; label: string; Icon: (p: { className?: string }) => ReactElement; show?: (me: Me) => boolean; exact?: boolean; locked?: boolean };
export type NavGroup = { title: string | null; items: NavItem[] };

interface Ctx { me: Me | null; refreshMe: () => Promise<void> }
const MeContext = createContext<Ctx>({ me: null, refreshMe: async () => {} });
export const useMe = () => useContext(MeContext);

/** True when the signed-in member's role has the permission (owners have every permission). */
export const can = (me: Me | null, perm: string) => !!me?.role && (me.role.isOwner || me.role.permissions.includes(perm));

/** True when the restaurant's plan includes any of the features. */
export const has = (me: Me | null, ...features: string[]) => features.some((f) => !!me?.restaurant?.plan.features.includes(f));

/** True when the plan takes orders somewhere (POS, phones or a kiosk). Plans with only the digital menu don't. */
export const takesOrders = (me: Me | null) => has(me, "pos", "qr_ordering", "kiosk");

/**
 * The signed-in frame shared by the restaurant workspace and the platform admin panel:
 * a 248px sidebar (collapsible to 64px) with a workspace switcher, and a header with the page's breadcrumb.
 */
export function AppShell({ groups, bottom, tabs, area, workspace, banner, headerRight, children }: {
  groups: NavGroup[];
  /** The Android app's bottom tabs (hrefs, those the member may open), then More with everything else. */
  tabs?: string[];
  bottom?: NavItem[];
  area: string;
  workspace: (me: Me | null) => { name: string; sub: string; logoUrl?: string | null };
  banner?: (me: Me) => ReactNode;
  headerRight?: (me: Me | null) => ReactNode;
  children: ReactNode;
}) {
  const path = usePathname();
  const [me, setMe] = useState<Me | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const refreshMe = useCallback(async () => {
    try {
      const m = await api<Me>("/me");
      setMe(m);
      try { localStorage.setItem("rd_me", JSON.stringify(m)); } catch {}
    } catch (e) {
      // No internet: the last known account lets the POS open offline. Any other failure shows nothing.
      if ((e as ApiError).status === 0) {
        try { const saved = localStorage.getItem("rd_me"); if (saved) setMe(JSON.parse(saved)); } catch {}
      }
    }
  }, []);
  useEffect(() => {
    void refreshMe();
    try {
      setCollapsed(localStorage.getItem("rd.sidebar") === "1");
    } catch {}
  }, [refreshMe]);
  const toggle = () =>
    setCollapsed((v) => {
      try {
        localStorage.setItem("rd.sidebar", v ? "0" : "1");
      } catch {}
      return !v;
    });

  const visibleGroups = groups.map((g) => ({ ...g, items: g.items.filter((it) => !it.show || (me && it.show(me))) })).filter((g) => g.items.length > 0);
  const all = [...visibleGroups.flatMap((g) => g.items), ...(bottom ?? [])];
  const current = all
    .slice()
    .sort((a, b) => b.href.length - a.href.length)
    .find((it) => (it.exact ? path === it.href : path === it.href || path.startsWith(it.href + "/")));
  const width = collapsed ? 64 : 248;
  const ws = workspace(me);
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [path]);
  const tabItems = (tabs ?? []).map((h) => all.find((i) => i.href === h)).filter((i): i is NavItem => !!i);
  const onTab = !!current && tabItems.some((t) => t.href === current.href);
  // Bills and kitchen tickets opened to print are only the document: no tabs.
  const showTabs = !!tabs && !/\/(bill|print)$/.test(path);

  return (
    <ToastProvider>
      <MeContext.Provider value={{ me, refreshMe }}>
        <div className="min-h-screen bg-app">
          <aside style={{ width }} className="no-print fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-line bg-bg transition-[width] duration-150 lg:flex">
            <Workspace me={me} collapsed={collapsed} name={ws.name} sub={ws.sub} logoUrl={ws.logoUrl ?? null} />
            <nav aria-label={area} className="flex-1 overflow-y-auto px-3 py-3">
              {visibleGroups.map((g) => (
                <div key={g.title ?? "main"} className="mb-4">
                  {g.title && !collapsed && <p className="mb-1 px-2.5 text-xs font-medium text-faint">{g.title}</p>}
                  {g.title && collapsed && <div className="mx-2 mb-2 border-t border-line" />}
                  <ul className="space-y-0.5">
                    {g.items.map((it) => <NavLink key={it.href} item={it} active={current?.href === it.href} collapsed={collapsed} />)}
                  </ul>
                </div>
              ))}
            </nav>
            <div className="space-y-0.5 border-t border-line px-3 py-3">
              {(bottom ?? []).filter((it) => !it.show || (me && it.show(me))).map((it) => <NavLink key={it.href} item={it} active={current?.href === it.href} collapsed={collapsed} />)}
              <button type="button" onClick={toggle} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} className={`flex h-8 w-full items-center gap-2.5 rounded-md text-sm text-muted hover:bg-hover hover:text-heading ${collapsed ? "justify-center" : "px-2.5"}`}>
                <IconSidebar className="text-faint" />
                {!collapsed && "Collapse"}
              </button>
            </div>
          </aside>

          <div style={{ ["--sidebar" as string]: `${width}px` }} className="transition-[padding] duration-150 lg:pl-[var(--sidebar)] print:pl-0">
            <header className="no-print sticky top-0 z-20 flex h-14 items-center gap-4 border-b border-line bg-bg/90 px-6 backdrop-blur lg:px-8 max-lg:app:h-[60px] max-lg:app:gap-2 max-lg:app:bg-bg max-lg:app:px-3">
              <div className="contents max-lg:app:hidden"><MobileNav items={all} current={current?.href} /></div>
              {tabs && (
                <div className="hidden min-w-0 flex-1 items-center gap-1 max-lg:app:flex">
                  {more ? <span className="truncate px-1 text-[19px] font-bold text-heading">More</span>
                    : !current || current.href === "/app" ? (
                      <span className="flex min-w-0 items-center gap-2.5 px-1">
                        {ws.logoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={ws.logoUrl} alt="" className="size-9 shrink-0 rounded-lg bg-white object-contain p-0.5 ring-1 ring-line" />
                        ) : <Mark size={32} />}
                        <span className="min-w-0">
                          <span className="block truncate text-[16px] font-semibold text-heading">{ws.name}</span>
                          <span className="block truncate text-[12px] text-muted">{ws.sub}</span>
                        </span>
                      </span>
                    ) : (
                      <>
                        {!onTab && <button type="button" onClick={() => history.back()} aria-label="Back" className="flex size-11 shrink-0 items-center justify-center rounded-full text-heading hover:bg-hover"><IconArrowLeft className="size-5" /></button>}
                        <span className={`truncate text-[19px] font-bold text-heading ${onTab ? "px-1" : ""}`}>{current.label}</span>
                      </>
                    )}
                </div>
              )}
              <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-sm lg:flex">
                <span className={`truncate ${current ? "text-muted" : "font-medium text-heading"}`}>{ws.name}</span>
                {current && (
                  <>
                    <span className="text-line-strong">/</span>
                    <span className="truncate font-medium text-heading">{current.label}</span>
                  </>
                )}
              </nav>
              <div className="ml-auto flex items-center gap-3">{headerRight?.(me)}</div>
            </header>
            {me && banner?.(me)}
            <main className={`w-full px-6 py-8 lg:px-8 print:p-0 max-lg:app:px-4 max-lg:app:pt-5 max-lg:app:pb-28 ${path === "/app" ? "" : "max-lg:app:[&_h1.rd-page-title]:sr-only"}`}>{children}</main>
          </div>
          {showTabs && (
            <>
              <nav aria-label="Main" style={{ gridTemplateColumns: `repeat(${tabItems.length + 1}, minmax(0, 1fr))` }}
                className="rd-tabs no-print fixed inset-x-0 bottom-0 z-30 hidden h-[68px] border-t border-line bg-bg max-lg:app:grid">
                {tabItems.map((it) => <Tab key={it.href} href={it.href} label={it.label} Icon={it.Icon} active={!more && current?.href === it.href} />)}
                <Tab label="More" Icon={IconList} active={more} onClick={() => setMore((v) => !v)} />
              </nav>
              {more && me && (
                <MorePanel me={me} name={ws.name} sub={ws.sub} logoUrl={ws.logoUrl ?? null} current={current?.href}
                  groups={visibleGroups.map((g) => ({ ...g, items: g.items.filter((it) => !tabItems.some((t) => t.href === it.href)) })).filter((g) => g.items.length > 0)}
                  bottom={(bottom ?? []).filter((it) => !it.show || it.show(me))} />
              )}
            </>
          )}
        </div>
      </MeContext.Provider>
    </ToastProvider>
  );
}

async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => null);
  forgetDevice();
  window.location.href = "/login";
}
// On a shared till: sign out to the PIN screen, keeping the till set up.
async function lockTill() {
  await api("/till/lock", { method: "POST" }).catch(() => null);
  window.location.href = "/till";
}

/** One of the Android app's bottom tabs: a link, or the More button. */
function Tab({ href, label, Icon, active, onClick }: { href?: string; label: string; Icon: NavItem["Icon"]; active: boolean; onClick?: () => void }) {
  const inner = (
    <>
      <span className={`flex h-7 w-14 items-center justify-center rounded-full ${active ? "bg-brand-soft" : ""}`}><Icon className="size-[21px]" /></span>
      <span className="max-w-full truncate px-1">{label}</span>
    </>
  );
  const cls = `flex flex-col items-center justify-center gap-0.5 text-[12px] ${active ? "font-semibold text-brand" : "font-medium text-muted"}`;
  return href ? <Link href={href} aria-current={active ? "page" : undefined} className={cls}>{inner}</Link>
    : <button type="button" onClick={onClick} aria-expanded={active} className={cls}>{inner}</button>;
}

/** The Android app's More tab: the account, then every page that isn't a tab, in large rows. */
function MorePanel({ me, name, sub, logoUrl, groups, bottom, current }: { me: Me; name: string; sub: string; logoUrl: string | null; groups: NavGroup[]; bottom: NavItem[]; current?: string }) {
  const [switching, setSwitching] = useState(false);
  const [syncing, setSyncing] = useState<"" | "busy" | "done" | "failed">("");
  async function syncNow() {
    setSyncing("busy");
    try {
      const st = await window.restrodineDesktop?.syncNow();
      setSyncing(st && st.cloudReachable ? "done" : "failed");
    } catch {
      setSyncing("failed");
    }
  }
  async function switchTo(id: string) {
    setSwitching(true);
    try {
      await api("/me/restaurant", { method: "POST", body: { restaurantId: id } });
      window.location.href = "/app";
    } catch {
      setSwitching(false);
    }
  }
  const row = "flex min-h-[52px] w-full items-center gap-3 px-4 text-left text-[15px] font-medium text-heading hover:bg-hover";
  const tile = "flex size-8 shrink-0 items-center justify-center rounded-lg bg-subtle text-ink";
  const card = "divide-y divide-line overflow-hidden rounded-[14px] bg-bg ring-1 ring-line";
  const others = me.restaurants.filter((r) => !r.current);
  return (
    <div className="no-print fixed inset-x-0 top-[60px] bottom-[68px] z-30 hidden overflow-y-auto bg-app px-3 pt-4 pb-6 max-lg:app:block">
      <div className="space-y-5">
        <div className={card}>
          <div className="flex items-center gap-3 px-4 py-3.5">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt="" className="size-11 shrink-0 rounded-xl bg-white object-contain p-0.5 ring-1 ring-line" />
            ) : <Mark size={40} />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold text-heading">{name}</span>
              <span className="block truncate text-[13px] text-muted">{me.user.name}{sub ? ` · ${sub}` : ""}</span>
            </span>
          </div>
          {others.map((r) => (
            <button key={r.id} type="button" disabled={switching} onClick={() => void switchTo(r.id)} className={`${row} disabled:opacity-60`}>
              <span className={tile}><IconArrowRight /></span>
              <span className="min-w-0 flex-1"><span className="block truncate">Switch to {r.name}</span><span className="block text-[12px] font-normal text-muted">{r.role}</span></span>
            </button>
          ))}
        </div>
        {groups.map((g) => (
          <section key={g.title ?? "main"}>
            {g.title && <h2 className="mb-1.5 px-1 text-[13px] font-semibold text-muted">{g.title}</h2>}
            <ul className={card}>
              {g.items.map((it) => (
                <li key={it.href}>
                  <Link href={it.href} aria-current={current === it.href ? "page" : undefined} className={row}>
                    <span className={tile}><it.Icon /></span>
                    <span className="flex-1 truncate">{it.label}</span>
                    {it.locked ? <IconLock className="text-faint" /> : <IconArrowRight className="text-faint" />}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <ul className={card}>
          {bottom.map((it) => (
            <li key={it.href}><Link href={it.href} className={row}><span className={tile}><it.Icon /></span><span className="flex-1 truncate">{it.label}</span><IconArrowRight className="text-faint" /></Link></li>
          ))}
          {!bottom.some((it) => it.href === "/app/settings") && <li><Link href="/app/settings" className={row}><span className={tile}><IconUser /></span><span className="flex-1 truncate">Your account</span><IconArrowRight className="text-faint" /></Link></li>}
          {typeof window !== "undefined" && window.restrodineDesktop && (
            <li><button type="button" disabled={syncing === "busy"} onClick={() => void syncNow()} className={`${row} disabled:opacity-60`}>
              <span className={tile}><IconHistory /></span>
              <span className="min-w-0 flex-1"><span className="block">Sync now</span>
                <span className="block text-[12px] font-normal text-muted">{syncing === "busy" ? "Syncing…" : syncing === "done" ? "Up to date" : syncing === "failed" ? "No internet. Everything stays on this phone and is sent when it's back." : "Send and fetch orders, menu and settings"}</span></span>
            </button></li>
          )}
          {me.till && <li><button type="button" onClick={() => void lockTill()} className={row}><span className={tile}><IconLock /></span><span className="flex-1">Lock till</span></button></li>}
          <li><button type="button" onClick={() => void signOut()} className={`${row} text-bad`}><span className={tile}><IconLogout /></span><span className="flex-1">Sign out</span></button></li>
        </ul>
      </div>
    </div>
  );
}

function NavLink({ item, active, collapsed }: { item: NavItem; active: boolean; collapsed: boolean }) {
  const { href, label, Icon } = item;
  return (
    <li className="list-none">
      <Link
        href={href}
        title={collapsed ? label : undefined}
        aria-current={active ? "page" : undefined}
        className={`group flex h-8 items-center gap-2.5 rounded-md text-sm ${collapsed ? "justify-center" : "px-2.5"} ${active ? "bg-brand-soft font-medium text-brand" : item.locked ? "text-muted hover:bg-hover hover:text-heading" : "text-ink hover:bg-hover hover:text-heading"}`}
      >
        <Icon className={active ? "text-brand" : "text-faint group-hover:text-muted"} />
        {!collapsed && <span className="flex-1 truncate">{label}</span>}
        {!collapsed && item.locked && <IconLock className="h-3.5 w-3.5 text-faint" />}
      </Link>
    </li>
  );
}

function Workspace({ me, collapsed, name, sub, logoUrl }: { me: Me | null; collapsed: boolean; name: string; sub: string; logoUrl: string | null }) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  async function switchTo(id: string, isCurrent: boolean) {
    if (isCurrent) return setOpen(false);
    setSwitching(true);
    try {
      await api("/me/restaurant", { method: "POST", body: { restaurantId: id } });
      window.location.href = "/app"; // full reload: nothing from the previous restaurant stays on screen
    } catch {
      setSwitching(false);
    }
  }
  return (
    <div ref={ref} className="relative flex h-14 shrink-0 items-center border-b border-line px-3">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={`flex h-10 w-full items-center gap-2.5 rounded-md text-left hover:bg-hover ${collapsed ? "justify-center" : "px-2"}`}>
        {logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoUrl} alt="" className="size-7 shrink-0 rounded-md bg-white object-contain p-0.5 ring-1 ring-line" />
        ) : <Mark size={26} />}
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-heading">{name}</span>
              <span className="block truncate text-xs text-muted">{sub}</span>
            </span>
            <IconChevrons className="text-faint" />
          </>
        )}
      </button>
      {open && (
        <div className="nav-pop absolute left-3 top-[52px] z-40 w-[232px] rounded-lg bg-bg py-1.5 shadow-pop">
          <div className="border-b border-line px-3 pb-2 pt-1">
            <p className="truncate text-sm font-medium text-heading">{me?.user.name}</p>
            <p className="truncate text-xs text-muted">{me?.user.email || me?.user.phone}</p>
          </div>
          {me && me.restaurants.length > 0 && (
            <div className="border-b border-line py-1">
              <p className="px-3 pb-1 pt-1.5 text-xs font-medium text-faint">Restaurants</p>
              {me.restaurants.map((r) => (
                <button key={r.id} type="button" disabled={switching} onClick={() => void switchTo(r.id, r.current)} className="flex h-9 w-full items-center gap-2.5 px-3 text-left text-sm hover:bg-hover disabled:opacity-60">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-heading">{r.name}</span>
                    <span className="block text-xs text-muted">{r.role}</span>
                  </span>
                  {r.current && <IconCheck className="shrink-0 text-brand" />}
                </button>
              ))}
            </div>
          )}
          <div className="py-1">
            {me?.user.isSuperadmin && <Link href="/admin" className="flex h-8 items-center gap-2.5 px-3 text-sm hover:bg-hover"><IconShield className="text-faint" />Platform admin</Link>}
            {me?.restaurant && <Link href="/app" className="flex h-8 items-center gap-2.5 px-3 text-sm hover:bg-hover"><IconExternal className="text-faint" />Restaurant workspace</Link>}
            <Link href="/app/settings" className="flex h-8 items-center gap-2.5 px-3 text-sm hover:bg-hover"><IconUser className="text-faint" />Your account</Link>
          </div>
          <div className="border-t border-line pt-1">
            {me?.till && <button type="button" onClick={() => void lockTill()} className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-sm font-medium text-heading hover:bg-hover"><IconLock className="text-faint" />Lock till</button>}
            <button type="button" onClick={() => void signOut()} className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-sm hover:bg-hover"><IconLogout className="text-faint" />Sign out</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Below lg the sidebar becomes a menu button that opens the same navigation. */
function MobileNav({ items, current }: { items: NavItem[]; current?: string }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);
  return (
    <div className="flex items-center gap-2 lg:hidden">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label="Menu" className="flex h-8 w-8 items-center justify-center rounded-md ring-1 ring-inset ring-line hover:bg-subtle">
        <IconSidebar />
      </button>
      <span className="text-sm font-medium text-heading">{items.find((i) => i.href === current)?.label ?? ""}</span>
      {open && (
        <div className="fixed inset-x-0 top-14 z-40 border-b border-line bg-bg px-4 py-3 shadow-pop">
          <ul className="grid grid-cols-2 gap-1">
            {items.map((it) => <NavLink key={it.href} item={it} active={current === it.href} collapsed={false} />)}
          </ul>
        </div>
      )}
    </div>
  );
}
