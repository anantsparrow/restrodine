import { NextResponse, type NextRequest } from "next/server";

const PROTECTED = ["/app", "/admin", "/security", "/captain", "/sales"];
/** Pages for signed-out people. Invite and reset links stay reachable: they carry their own token. */
const SIGNED_OUT_ONLY = ["/login", "/signup", "/forgot"];

/** True when the session cookie still belongs to a live session. Asked of the API, so a stale cookie can't loop. */
async function signedIn(req: NextRequest): Promise<boolean> {
  try {
    const res = await fetch(`${API}/me`, { headers: { cookie: req.headers.get("cookie") ?? "" }, cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

/** Where to send someone who is already signed in: their ?next= if it is a path on this site, otherwise the app. */
function afterSignIn(req: NextRequest) {
  const next = req.nextUrl.searchParams.get("next") ?? "";
  const url = req.nextUrl.clone();
  url.search = "";
  url.pathname = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next.split("?")[0] : "/app";
  if (url.pathname !== "/app" && next.includes("?")) url.search = next.slice(next.indexOf("?"));
  return url;
}

/** Hostnames that serve Restrodine itself. Any other host is a restaurant's own domain. */
const APP_HOSTS = new Set((process.env.APP_HOSTS ?? "localhost,127.0.0.1").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));
const API = process.env.API_INTERNAL_URL ?? "http://localhost:8890";
const WEB_URL = (process.env.WEB_URL ?? "http://localhost:3400").replace(/\/$/, "");

// Which restaurant a custom domain belongs to, remembered for a minute (a miss for half a minute).
const cache = new Map<string, { slug: string | null; until: number }>();
async function slugFor(host: string): Promise<string | null> {
  const hit = cache.get(host);
  if (hit && hit.until > Date.now()) return hit.slug;
  let slug: string | null = null;
  try {
    const res = await fetch(`${API}/public/domains/resolve?host=${encodeURIComponent(host)}`, { cache: "no-store" });
    if (res.ok) slug = ((await res.json()) as { slug: string }).slug;
  } catch {
    // The API is unreachable: don't remember the miss, so the next request tries again.
    return hit?.slug ?? null;
  }
  if (cache.size > 5000) cache.clear();
  cache.set(host, { slug, until: Date.now() + (slug ? 60_000 : 30_000) });
  return slug;
}

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const host = (req.headers.get("host") ?? "").split(":")[0].toLowerCase();

  if (!host || APP_HOSTS.has(host)) {
    // Fast redirect for signed-out visitors; the API still checks the session on every call.
    if (PROTECTED.some((p) => path === p || path.startsWith(p + "/")) && !req.cookies.has("rd_session")) {
      const url = req.nextUrl.clone();
      // A shared till goes back to its PIN screen, not the email sign-in.
      if (req.cookies.has("rd_till") && !path.startsWith("/admin")) {
        url.pathname = "/till";
        url.search = "";
        return NextResponse.redirect(url);
      }
      url.pathname = "/login";
      url.search = `?next=${encodeURIComponent(path + req.nextUrl.search)}`;
      return NextResponse.redirect(url);
    }
    if (SIGNED_OUT_ONLY.includes(path) && req.cookies.has("rd_session") && (await signedIn(req))) {
      return NextResponse.redirect(afterSignIn(req));
    }
    return NextResponse.next();
  }

  // A restaurant's own domain: its menu at "/", its booking page at "/book", and nothing of Restrodine's.
  if (path.startsWith("/api/") || path.startsWith("/_next/") || /\.[a-z0-9]+$/i.test(path)) return NextResponse.next();
  const slug = await slugFor(host);
  if (!slug) {
    return new NextResponse("This address isn't connected to a restaurant yet.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  if (path === `/r/${slug}` || path.startsWith(`/r/${slug}/`)) return NextResponse.next();
  const guest = path === "/" ? "" : path;
  if (guest === "" || guest === "/book" || guest === "/wait" || guest.startsWith("/wait/") || guest.startsWith("/order/") || guest.startsWith("/booking/")) {
    const url = req.nextUrl.clone();
    url.pathname = `/r/${slug}${guest}`;
    return NextResponse.rewrite(url);
  }
  // Sign-in, the dashboard and the marketing site live on Restrodine's own address.
  return NextResponse.redirect(`${WEB_URL}${path}${req.nextUrl.search}`);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
