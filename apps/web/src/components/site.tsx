import { cookies } from "next/headers";
import Link from "next/link";
import { company } from "@/lib/company";
import { Logo } from "./logo";

/** Signed in on this browser. Only the cookie is checked: a stale one lands on /app, which signs them out. */
async function hasSession() {
  return (await cookies()).has("rd_session");
}

export async function SiteHeader() {
  const signedIn = await hasSession();
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-[1160px] items-center gap-8 px-6">
        <Link href="/" aria-label="Restrodine home"><Logo size={26} /></Link>
        <nav className="hidden items-center gap-6 text-sm text-muted md:flex">
          <Link href="/#evening" className="hover:text-heading">How it works</Link>
          <Link href="/#features" className="hover:text-heading">Features</Link>
          <Link href="/pricing" className="hover:text-heading">Pricing</Link>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          {signedIn ? (
            <Link href="/app" className="inline-flex h-8 items-center whitespace-nowrap rounded-md bg-brand px-3 text-sm font-medium text-brand-ink shadow-control hover:bg-brand-hover">Open dashboard</Link>
          ) : (
            <>
              <Link href="/login" className="hidden h-8 items-center whitespace-nowrap sm:inline-flex rounded-md px-3 text-sm font-medium text-ink hover:bg-hover">Sign in</Link>
              <Link href="/signup" className="inline-flex h-8 items-center whitespace-nowrap rounded-md bg-brand px-3 text-sm font-medium text-brand-ink shadow-control hover:bg-brand-hover">Start free trial</Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export async function SiteFooter() {
  const signedIn = await hasSession();
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1160px] flex-wrap items-center justify-between gap-4 px-6 py-8 text-[13px] text-muted">
        <span className="flex items-center gap-3"><Logo size={20} /><span>© {new Date().getFullYear()} · A product of {company().legalName}</span></span>
        <nav className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/pricing" className="hover:text-heading">Pricing</Link>
          <Link href="/switch" className="hover:text-heading">Switching</Link>
          <Link href="/contact" className="hover:text-heading">Contact</Link>
          <Link href="/terms" className="hover:text-heading">Terms</Link>
          <Link href="/privacy" className="hover:text-heading">Privacy</Link>
          <Link href="/refunds" className="hover:text-heading">Refunds</Link>
          {signedIn ? <Link href="/app" className="hover:text-heading">Open dashboard</Link> : (
            <>
              <Link href="/login" className="hover:text-heading">Sign in</Link>
              <Link href="/signup" className="hover:text-heading">Create an account</Link>
            </>
          )}
        </nav>
      </div>
    </footer>
  );
}
