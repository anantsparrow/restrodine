// Restrodine for Android, the Node side. It runs inside the app (nodejs-mobile) and does what the Windows
// app's main process does (apps/desktop/main.cjs), without the window parts:
//
//   - the local database (db.mjs, its own thread),
//   - the Restrodine screens (the same Next.js build as Windows), in this process,
//   - the router on http://127.0.0.1:47830 the app's WebView shows: /api goes to restrodine.net while
//     online and to the phone's own copy (the Go engine, started by the app) while offline,
//   - the status the screens and the app's notification show, and setting the phone up for offline billing
//     once a manager signs in.
//
// The app (Kotlin) writes its settings to a JSON file and passes its path: node main.mjs <config.json>.
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const VERSION = cfg.version;
const CLOUD_API = cfg.cloudApi.replace(/\/$/, "");
const PROXY_PORT = cfg.proxyPort;
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;
const DATA = cfg.dataDir;
const LOGS = path.join(DATA, "logs");
fs.mkdirSync(LOGS, { recursive: true });

const logStream = fs.createWriteStream(path.join(LOGS, "runtime.log"), { flags: "a" });
function log(...args) {
  const line = `${new Date().toISOString()} ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`;
  logStream.write(line + "\n");
  console.log(line);
}
// The last errors, so the app can show them on screen when something doesn't start (no logcat on a customer's phone).
const recentErrors = [];
function noteError(kind, e) {
  const text = `${kind}: ${e?.stack || String(e)}`;
  log(text);
  recentErrors.push(text.split("\n").slice(0, 6).join("\n"));
  if (recentErrors.length > 5) recentErrors.shift();
}
process.on("uncaughtException", (e) => noteError("uncaught", e));
process.on("unhandledRejection", (e) => noteError("unhandled", e));

function getJSON(url, { headers = {}, timeout = 5000, method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? https : http;
    const data = body ? JSON.stringify(body) : null;
    const req = mod.request(u, { method, timeout, headers: { ...headers, ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) } }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (buf += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(buf); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

// ------------------------------------------------------------------ the database

const dbState = { ready: false, error: "" };
function startDatabase() {
  const w = new Worker(path.join(here, "db.mjs"), { workerData: { dataDir: path.join(DATA, "pgdata"), socketDir: cfg.pgSocketDir } });
  w.on("message", (m) => {
    if (m.ready) { dbState.ready = true; log(`database ready in ${m.ms} ms`); }
  });
  w.on("error", (e) => { dbState.error = e.message; log("database error", e.stack || e.message); });
  w.on("exit", (code) => {
    dbState.ready = false;
    log("database stopped", code);
    // Keep the restaurant running: open it again.
    setTimeout(startDatabase, 2000);
  });
}

// ------------------------------------------------------------------ the screens

function startScreens() {
  Object.assign(process.env, {
    NODE_ENV: "production",
    PORT: String(cfg.webPort),
    HOSTNAME: "127.0.0.1",
    API_INTERNAL_URL: `${ORIGIN}/api`,
    APP_HOSTS: "127.0.0.1,localhost",
    WEB_URL: ORIGIN,
    NEXT_TELEMETRY_DISABLED: "1",
  });
  // Next's own server, in this process (it changes the working folder to its own).
  const t0 = Date.now();
  import(pathToFileURL(path.join(cfg.webDir, "server.js")).href).catch((e) => { screens.error = e.message; noteError("screens failed", e); });
  // Ready once it answers: on a phone it takes a few seconds, longer on the first start.
  const poll = setInterval(() => {
    const req = http.get({ host: "127.0.0.1", port: cfg.webPort, path: "/__rd_ping", timeout: 2000 }, (res) => {
      res.resume();
      if (!screens.ready) { screens.ready = true; log(`screens ready in ${Date.now() - t0} ms`); }
      clearInterval(poll);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => {});
  }, 500);
}
const screens = { ready: false, error: "" };

// Shown in the app instead of an error while the screens are still starting: it reloads itself.
function startingPage(res) {
  const failed = screens.error || (!screens.ready && recentErrors.length ? recentErrors[recentErrors.length - 1] : "");
  const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
  res.writeHead(503, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "2" });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="2">
<title>Restrodine</title><body style="margin:0;font:15px system-ui,sans-serif;color:#1d2b2a;background:#f7f6f2;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px;box-sizing:border-box">
<div><div style="font-size:24px;font-weight:600">Restrodine</div><p style="color:#5b6b69">Starting Restrodine on this phone…</p>
${failed ? `<pre style="text-align:left;white-space:pre-wrap;font-size:11px;color:#8a2c22;max-width:560px">${esc(failed)}</pre>` : ""}</div>`);
}

// ------------------------------------------------------------------ online / offline

const state = { mode: "starting", cloudOk: false, okStreak: 0, failStreak: 0, edge: null, setupNote: "", lastSession: "", session: "" };

function edgeCall(p, method = "GET", body) {
  return getJSON(`http://127.0.0.1:${cfg.edgePort}/__edge${p}`, { method, body, headers: { "X-Edge-Key": cfg.edgeKey }, timeout: method === "GET" ? 4000 : 200000 });
}

async function checkCloud() {
  try {
    const r = await getJSON(`${CLOUD_API}/healthz`, { timeout: 4000, headers: { "User-Agent": `RestrodineAndroid/${VERSION}` } });
    cloudResult(r.status === 200);
  } catch {
    cloudResult(false);
  }
}

function cloudResult(ok) {
  if (ok) { state.okStreak++; state.failStreak = 0; } else { state.failStreak++; state.okStreak = 0; }
  state.cloudOk = ok;
  decide();
}

async function pollEdge() {
  try {
    const r = await edgeCall("/status");
    if (r.status === 200) state.edge = r.json;
  } catch {}
  decide();
}

// Where /api goes. Back online with offline work still unsent, the copy keeps serving until it has gone
// up, so nobody sees a bill vanish and come back.
function decide() {
  const e = state.edge;
  let mode = state.mode;
  if (state.cloudOk && (state.okStreak >= 2 || state.mode === "starting")) {
    if (!e || !e.registered || e.pending === 0) mode = "cloud";
    else if (state.mode !== "cloud") { mode = "edge"; edgeCall("/kick", "POST").catch(() => {}); }
  } else if (!state.cloudOk && (state.failStreak >= 2 || state.mode === "starting")) {
    mode = e && e.ready ? "edge" : "down";
  }
  if (mode !== state.mode) {
    log("mode", state.mode, "->", mode);
    state.mode = mode;
    dropStreams();
  }
}

function appStatus() {
  const e = state.edge || {};
  const times = [e.lastLiveAt, e.lastFullAt, e.lastPushAt].filter(Boolean).sort();
  return {
    version: VERSION,
    platform: "android",
    mode: state.mode,
    cloudReachable: state.cloudOk,
    registered: !!e.registered,
    ready: !!e.ready,
    pending: e.pending || 0,
    failed: e.failed || [],
    lastSyncAt: times.length ? times[times.length - 1] : null,
    deviceCode: e.deviceCode || "",
    restaurantName: e.restaurantName || "",
    syncing: !!e.syncing,
    updateNeeded: !!e.updateNeeded,
    setupNote: e.ready ? "" : state.setupNote,
    printError: e.printError || "",
    printers: e.printers || [],
    databaseReady: dbState.ready,
  };
}

// Setting the phone up: once someone with settings rights is signed in (online), register it. The router
// sees the sign-in cookie go past on every request, so it uses that.
async function maybeRegister() {
  if (state.mode !== "cloud" || (state.edge && state.edge.registered && state.edge.printReady)) return;
  const value = state.session;
  if (!value || value === state.lastSession) return;
  state.lastSession = value;
  try {
    const r = await edgeCall("/register", "POST", { session: value, installId: cfg.installId, name: cfg.deviceName });
    if (r.status === 200) {
      state.edge = r.json;
      state.setupNote = "";
      log("registered as", r.json.deviceCode);
    } else {
      const msg = r.json?.error || "";
      const staff = /role|allow|forbidden|permission/i.test(msg);
      state.setupNote = staff
        ? "Signed in as staff. The owner or a manager signs in on this phone once to set it up for offline billing and printing."
        : `Couldn't set up offline billing yet: ${msg || `error ${r.status}`}. Trying again in a minute.`;
      log("register failed", r.status, msg);
      if (!staff) setTimeout(() => { if (state.lastSession === value) state.lastSession = ""; }, 60000);
    }
  } catch (e) {
    log("register error", e.message);
    state.lastSession = "";
  }
}

function noteSession(req) {
  const m = /(?:^|;\s*)rd_session=([^;]+)/.exec(req.headers.cookie || "");
  if (m && m[1] !== state.session) {
    state.session = m[1];
    setTimeout(() => maybeRegister().catch(() => {}), 500);
  }
}

// ------------------------------------------------------------------ the router

const streams = new Set(); // open event streams and print polls: closed when the target changes
function dropStreams() {
  for (const s of streams) s.destroy();
  streams.clear();
}

const MEDIA_CACHE = path.join(DATA, "media-cache");
fs.mkdirSync(MEDIA_CACHE, { recursive: true });

function sendJSON(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

function forward(req, res, target, { onNetworkError, keepHost } = {}) {
  const url = new URL(target);
  const mod = url.protocol === "https:" ? https : http;
  // The screens keep the WebView's host, so their redirects point back at this router, not at their own port.
  const headers = { ...req.headers, host: keepHost ? `127.0.0.1:${PROXY_PORT}` : url.host };
  if (keepHost) { headers["x-forwarded-host"] = `127.0.0.1:${PROXY_PORT}`; headers["x-forwarded-proto"] = "http"; }
  delete headers["connection"];
  const toCloud = target.startsWith(CLOUD_API);
  if (toCloud) {
    headers["user-agent"] = `${headers["user-agent"] || ""} RestrodineAndroid/${VERSION}`.trim();
    delete headers["origin"];
    delete headers["referer"];
  }
  const streaming = /^\/api\/(events|agent\/jobs)(\?|$)/.test(req.url);
  const out = mod.request(url, { method: req.method, headers, timeout: streaming ? 0 : 30000 }, (up) => {
    const h = { ...up.headers };
    if (toCloud && h["set-cookie"]) {
      // The cloud's cookies are made for https://restrodine.net; this WebView is http://127.0.0.1.
      h["set-cookie"] = [].concat(h["set-cookie"]).map((c) => c.replace(/;\s*Secure/gi, "").replace(/;\s*Domain=[^;]*/gi, ""));
    }
    delete h["strict-transport-security"];
    // The screens sometimes redirect to their own port (http://localhost:<web port>/app after signing in):
    // point those back at this router, so the WebView stays on the app's one address and keeps its sign-in.
    if (keepHost && h.location) {
      try {
        const loc = new URL(h.location, ORIGIN);
        if (["localhost", "127.0.0.1", "[::1]"].includes(loc.hostname) && loc.port === String(cfg.webPort)) h.location = ORIGIN + loc.pathname + loc.search + loc.hash;
      } catch {}
    }
    res.writeHead(up.statusCode, h);
    up.pipe(res);
  });
  out.on("timeout", () => out.destroy(new Error("timeout")));
  out.on("error", (err) => {
    if (res.headersSent) { res.destroy(); return; }
    if (onNetworkError) onNetworkError(err);
    else sendJSON(res, 503, { error: { code: "unavailable", message: "Restrodine on this phone is restarting. Try again in a moment." } });
  });
  if (streaming) {
    streams.add(res);
    res.on("close", () => { streams.delete(res); out.destroy(); });
  }
  req.pipe(out);
}

function serveMediaFromCache(req, res) {
  const name = path.basename(new URL(req.url, ORIGIN).pathname);
  const file = path.join(MEDIA_CACHE, name);
  if (!fs.existsSync(file)) return false;
  res.writeHead(200, { "Cache-Control": "max-age=3600" });
  fs.createReadStream(file).pipe(res);
  return true;
}

function cacheMedia(req, res, target) {
  const name = path.basename(new URL(req.url, ORIGIN).pathname);
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return forward(req, res, target);
  const file = path.join(MEDIA_CACHE, name);
  if (fs.existsSync(file)) return serveMediaFromCache(req, res);
  (target.startsWith("https:") ? https : http).get(target, { timeout: 15000 }, (up) => {
    if (up.statusCode !== 200) { res.writeHead(up.statusCode, up.headers); up.pipe(res); return; }
    const tmp = file + "." + process.pid + ".part";
    const w = fs.createWriteStream(tmp);
    up.pipe(w);
    res.writeHead(200, { "Content-Type": up.headers["content-type"] || "application/octet-stream", "Cache-Control": "max-age=3600" });
    up.pipe(res);
    w.on("finish", () => fs.rename(tmp, file, () => {}));
  }).on("error", () => { if (!serveMediaFromCache(req, res)) sendJSON(res, 404, { error: { code: "not_found", message: "Picture not available offline." } }); });
}

// The app's own calls (the screens' status pill, the notification): /__app/..., with the key the app gives
// its WebView, so other apps on the phone can't use them.
async function appRoute(req, res) {
  if (req.headers["x-app-key"] !== cfg.appKey) return sendJSON(res, 403, { error: "forbidden" });
  const p = req.url.split("?")[0];
  if (p === "/__app/health") return sendJSON(res, 200, { database: dbState.ready, databaseError: dbState.error, mode: state.mode, screens: screens.ready, screensError: screens.error, errors: recentErrors });
  if (p === "/__app/status") return sendJSON(res, 200, appStatus());
  if (p === "/__app/sync" && req.method === "POST") {
    try {
      const r = await edgeCall("/sync", "POST");
      if (r.json?.status) state.edge = r.json.status; else if (r.status === 200) state.edge = r.json;
    } catch (e) { log("sync", e.message); }
    return sendJSON(res, 200, appStatus());
  }
  if (p === "/__app/scan-printers" && req.method === "POST") {
    try { await edgeCall("/printers/scan", "POST"); } catch {}
    return sendJSON(res, 200, { ok: true });
  }
  sendJSON(res, 404, { error: "not_found" });
}

function route(req, res) {
  if (req.url.startsWith("/__app/")) return void appRoute(req, res);
  noteSession(req);
  if (!req.url.startsWith("/api/") && req.url !== "/api") {
    const page = req.method === "GET" && /text\/html/.test(req.headers.accept || "");
    if (page && !screens.ready) return startingPage(res);
    return forward(req, res, `http://127.0.0.1:${cfg.webPort}${req.url}`, { keepHost: true, onNetworkError: page ? () => startingPage(res) : undefined });
  }
  const rest = req.url.slice(4) || "/";
  if (rest.startsWith("/__edge")) return sendJSON(res, 404, { error: { code: "not_found", message: "Not found." } });
  const isMedia = req.method === "GET" && rest.startsWith("/media/");
  const useEdge = state.mode === "edge" || (state.mode === "down" && state.edge?.ready);
  // Starting with no internet, the screens are up a few seconds before this phone's copy is. A request in
  // that gap waits for the copy (up to 20 s) instead of failing, so the first page loads offline too.
  if ((state.mode === "down" || state.mode === "starting") && !state.edge?.ready && !req.__waited) {
    req.__waited = true;
    const until = Date.now() + 20000;
    const tick = () => {
      if (state.edge?.ready || state.mode === "cloud" || state.mode === "edge" || Date.now() > until) return route(req, res);
      setTimeout(tick, 250);
    };
    return void setTimeout(tick, 250);
  }
  if (state.mode === "down" && !state.edge?.ready) {
    if (isMedia && serveMediaFromCache(req, res)) return;
    return sendJSON(res, 503, { error: { code: "offline", message: "No internet. Connect once and sign in so this phone can keep a copy of your restaurant for offline billing." } });
  }
  if (useEdge) {
    if (isMedia && serveMediaFromCache(req, res)) return;
    return forward(req, res, `http://127.0.0.1:${cfg.edgePort}${rest}`);
  }
  if (isMedia) return cacheMedia(req, res, `${CLOUD_API}${rest}`);
  forward(req, res, `${CLOUD_API}${rest}`, {
    onNetworkError: (err) => {
      log("cloud unreachable:", err.code || err.message);
      state.failStreak = 2;
      cloudResult(false);
      // A read can simply be asked again of the copy. A change may or may not have reached the cloud:
      // say so, and the person taps again (now offline).
      if ((req.method === "GET" || req.method === "HEAD") && state.mode === "edge") return forward(req, res, `http://127.0.0.1:${cfg.edgePort}${rest}`);
      sendJSON(res, 503, { error: { code: "offline", message: "The internet just dropped. Check whether this went through, then try again: Restrodine is now working offline." } });
    },
  });
}

// ------------------------------------------------------------------ start

const server = http.createServer(route);
server.on("error", (e) => log("router error", e.message));
server.listen(PROXY_PORT, "127.0.0.1", () => log(`router on ${ORIGIN}, version ${VERSION}`));
startDatabase();
startScreens();
setInterval(checkCloud, 4000);
setInterval(pollEdge, 2500);
setInterval(() => { maybeRegister().catch(() => {}); }, 3000);
checkCloud();
