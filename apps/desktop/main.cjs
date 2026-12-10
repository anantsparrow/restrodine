// Restrodine for Windows.
//
// One window onto the same Restrodine screens as restrodine.net, plus everything that lets a restaurant keep
// billing when the internet drops. On this computer the app runs:
//   Postgres            the computer's copy of the restaurant (resources/pgsql, data in %APPDATA%\Restrodine)
//   restrodine-desktop  the Restrodine API on that copy; it also syncs with the cloud and prints
//   the web app         Next.js, the same screens as the website (resources/web)
//   a small router      (in this file) at http://127.0.0.1:47830: pages from the web app, and /api to the
//                       cloud while it answers, to the computer's copy while it doesn't.
"use strict";

const { app, BrowserWindow, Tray, Menu, ipcMain, shell, session, nativeImage, dialog, Notification } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn, execFile } = require("node:child_process");

const VERSION = app.getVersion();
const CLOUD = (process.env.RESTRODINE_CLOUD || "https://restrodine.net").replace(/\/$/, "");
const CLOUD_API = (process.env.RESTRODINE_CLOUD_API || CLOUD + "/api").replace(/\/$/, "");
const PROXY_PORT = Number(process.env.RESTRODINE_PORT || 47830);
const ORIGIN = `http://127.0.0.1:${PROXY_PORT}`;
const isWin = process.platform === "win32";
const exe = (n) => (isWin ? n + ".exe" : n);

// Packaged: resources next to the app. Development: apps/desktop/stage/<platform> (see scripts/stage.mjs).
const RES = app.isPackaged ? process.resourcesPath : path.join(__dirname, "stage", process.platform);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const DATA = app.getPath("userData");
const LOGS = path.join(DATA, "logs");
fs.mkdirSync(LOGS, { recursive: true });

// ------------------------------------------------------------------ settings kept between runs

const CONFIG_FILE = path.join(DATA, "config.json");
function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")); } catch { return {}; }
}
const config = readConfig();
if (!config.installId) config.installId = crypto.randomBytes(18).toString("base64url");
if (config.closeToTray === undefined) config.closeToTray = true;
saveConfig();
function saveConfig() { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); }

function logFile(name) {
  const p = path.join(LOGS, name);
  try { if (fs.statSync(p).size > 5 * 1024 * 1024) fs.renameSync(p, p + ".old"); } catch {}
  return fs.openSync(p, "a");
}
const appLog = logFile("app.log");
function log(...args) {
  const line = `${new Date().toISOString()} ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}\n`;
  fs.writeSync(appLog, line);
  if (!app.isPackaged) process.stdout.write(line);
}

// ------------------------------------------------------------------ helpers

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 120000, ...opts }, (err, stdout, stderr) => {
      if (err) { err.message += `\n${stdout}\n${stderr}`; reject(err); } else resolve(stdout);
    });
  });
}

function waitFor(url, ms, headers = {}) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(url, { headers, timeout: 2000 }, (res) => { res.resume(); resolve(); });
      req.on("error", () => (Date.now() > until ? reject(new Error(`${url} did not start`)) : setTimeout(tryOnce, 300)));
      req.on("timeout", () => req.destroy());
    };
    tryOnce();
  });
}

function getJSON(url, { headers = {}, timeout = 5000, method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { method, headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, timeout }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// ------------------------------------------------------------------ the services

const ports = {};
const children = {};
const EDGE_KEY = crypto.randomBytes(24).toString("hex");
let quitting = false;

const pgBin = (n) => path.join(RES, "pgsql", "bin", exe(n));
const PGDATA = path.join(DATA, "pgdata");

async function startPostgres() {
  ports.pg = await freePort();
  const env = { ...process.env, PGPASSWORD: "" };
  if (!fs.existsSync(path.join(PGDATA, "PG_VERSION"))) {
    splash("Setting up this computer (first start only)…");
    fs.rmSync(PGDATA, { recursive: true, force: true });
    await run(pgBin("initdb"), ["-D", PGDATA, "-U", "restrodine", "-A", "trust", "-E", "UTF8", "--no-locale"], { env });
  }
  // A Postgres left running by a crash holds the data folder: stop it first.
  try {
    await run(pgBin("pg_ctl"), ["status", "-D", PGDATA], { env });
    await run(pgBin("pg_ctl"), ["stop", "-D", PGDATA, "-m", "fast", "-w"], { env });
  } catch {}
  await run(pgBin("pg_ctl"), [
    "start", "-D", PGDATA, "-w", "-t", "90", "-l", path.join(LOGS, "postgres.log"),
    "-o", `-p ${ports.pg} -c listen_addresses=127.0.0.1 -c max_connections=40 -c shared_buffers=64MB`,
  ], { env });
  log("postgres on", ports.pg);
}

async function stopPostgres() {
  try { await run(pgBin("pg_ctl"), ["stop", "-D", PGDATA, "-m", "fast", "-w", "-t", "20"]); } catch (e) { log("postgres stop", e.message); }
}

function spawnService(name, file, args, env, cwd) {
  const out = logFile(`${name}.log`);
  const child = spawn(file, args, { env, cwd, windowsHide: true, stdio: ["ignore", out, out] });
  children[name] = child;
  child.on("exit", (code) => {
    log(`${name} exited`, code);
    delete children[name];
    if (!quitting) {
      // Keep the restaurant running: bring the service back after a moment.
      setTimeout(() => { if (!quitting) spawnService(name, file, args, env, cwd); }, 2000);
    }
  });
  return child;
}

async function startEdge() {
  ports.edge = await freePort();
  fs.mkdirSync(path.join(DATA, "media"), { recursive: true });
  spawnService("restrodine-desktop", path.join(RES, "bin", exe("restrodine-desktop")), [], {
    ...process.env,
    DATABASE_URL: `postgres://restrodine@127.0.0.1:${ports.pg}/postgres?sslmode=disable`,
    API_ADDR: `127.0.0.1:${ports.edge}`,
    RD_CLOUD_URL: CLOUD_API,
    // Links on bills (QR codes, guest pages) always point at the website, never at this computer.
    WEB_URL: CLOUD,
    RD_LOCAL_API: `${ORIGIN}/api`,
    RD_EDGE_KEY: EDGE_KEY,
    RD_APP_VERSION: VERSION,
    MEDIA_DIR: path.join(DATA, "media"),
    APP_ENV: "desktop",
  }, DATA);
  await waitFor(`http://127.0.0.1:${ports.edge}/healthz`, 120000);
  log("edge on", ports.edge);
}

async function startWeb() {
  ports.web = await freePort();
  const dir = path.join(RES, "web");
  spawnService("web", process.execPath, [path.join(dir, "server.js")], {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    NODE_ENV: "production",
    PORT: String(ports.web),
    HOSTNAME: "127.0.0.1",
    API_INTERNAL_URL: `${ORIGIN}/api`,
    APP_HOSTS: "127.0.0.1,localhost",
    WEB_URL: ORIGIN,
    NEXT_TELEMETRY_DISABLED: "1",
  }, dir);
  await waitFor(`http://127.0.0.1:${ports.web}/icon.svg`, 60000);
  log("web on", ports.web);
}

// ------------------------------------------------------------------ online / offline

const state = {
  mode: "starting", // cloud | edge | down
  cloudOk: false,
  okStreak: 0,
  failStreak: 0,
  edge: null, // the local API's sync status
  setupNote: "",
  lastSession: "",
  lastRegisterAt: 0,
};

function edgeCall(p, method = "GET", body) {
  return getJSON(`http://127.0.0.1:${ports.edge}/__edge${p}`, { method, body, headers: { "X-Edge-Key": EDGE_KEY }, timeout: method === "GET" ? 4000 : 200000 });
}

async function checkCloud() {
  try {
    const r = await getJSON(`${CLOUD_API}/healthz`, { timeout: 4000, headers: { "User-Agent": `RestrodineDesktop/${VERSION}` } });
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
    const was = state.mode;
    state.mode = mode;
    dropStreams();
    if (was !== "starting" && mainWindow) {
      if (mode === "edge" && Notification.isSupported()) new Notification({ title: "Restrodine is offline", body: "Billing carries on. Bills go online when the internet is back.", silent: true }).show();
      if (was === "edge" && mode === "cloud" && Notification.isSupported()) new Notification({ title: "Back online", body: "Everything done offline has been sent.", silent: true }).show();
    }
  }
  pushStatus();
}

function desktopStatus() {
  const e = state.edge || {};
  const times = [e.lastLiveAt, e.lastFullAt, e.lastPushAt].filter(Boolean).sort();
  return {
    version: VERSION,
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
  };
}

let lastPushed = "";
function pushStatus() {
  const s = desktopStatus();
  const j = JSON.stringify(s);
  if (j === lastPushed) return;
  lastPushed = j;
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("rd:status", s);
  updateTray(s);
}

// Setting the computer up: once someone with settings rights is signed in (online), register it.
async function maybeRegister() {
  // Also when registered by an older version that had no printing: registering again adds it.
  if (state.mode !== "cloud" || (state.edge && state.edge.registered && state.edge.printReady)) return;
  const cookies = await session.defaultSession.cookies.get({ url: ORIGIN, name: "rd_session" });
  const value = cookies[0]?.value;
  if (!value && !state.noSessionLogged) {
    state.noSessionLogged = true;
    log("not set up: waiting for the owner or a manager to sign in");
  }
  if (value) state.noSessionLogged = false;
  // Same sign-in as last time: try again only after a minute (printing removed online, a dropped connection).
  if (!value || (value === state.lastSession && Date.now() - state.lastRegisterAt < 60000)) return;
  if (value === state.lastSession && state.setupNote.startsWith("Signed in as staff")) return;
  state.lastSession = value;
  state.lastRegisterAt = Date.now();
  try {
    const r = await edgeCall("/register", "POST", { session: value, installId: config.installId, name: os.hostname() });
    if (r.status === 200) {
      state.edge = r.json;
      state.setupNote = "";
      log("registered as", r.json.deviceCode);
    } else {
      const msg = r.json?.error || "";
      const staff = /role|allow|forbidden|permission/i.test(msg);
      state.setupNote = staff
        ? "Signed in as staff. The owner or a manager signs in on this computer once to set it up for offline billing and printing."
        : `Couldn't set up offline billing yet: ${msg || `error ${r.status}`}. Trying again in a minute.`;
      log("register failed", r.status, msg);
      // Try again later with the same sign-in (a dropped connection or a slow first sync is not final).
      if (!staff) setTimeout(() => { if (state.lastSession === value) state.lastSession = ""; }, 60000);
    }
  } catch (e) {
    log("register error", e.message);
    state.lastSession = "";
  }
  pushStatus();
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
  // The web app keeps the window's host, so its redirects point back at this router, not at its own port.
  const headers = { ...req.headers, host: keepHost ? `127.0.0.1:${PROXY_PORT}` : url.host };
  if (keepHost) { headers["x-forwarded-host"] = `127.0.0.1:${PROXY_PORT}`; headers["x-forwarded-proto"] = "http"; }
  delete headers["connection"];
  const toCloud = target.startsWith(CLOUD_API);
  if (toCloud) {
    headers["user-agent"] = `${headers["user-agent"] || ""} RestrodineDesktop/${VERSION}`.trim();
    delete headers["origin"];
    delete headers["referer"];
  }
  const streaming = /^\/api\/(events|agent\/jobs)(\?|$)/.test(req.url);
  const out = mod.request(url, { method: req.method, headers, timeout: streaming ? 0 : 30000 }, (up) => {
    const h = { ...up.headers };
    if (toCloud && h["set-cookie"]) {
      // The cloud's cookies are made for https://restrodine.net; this window is http://127.0.0.1.
      h["set-cookie"] = [].concat(h["set-cookie"]).map((c) => c.replace(/;\s*Secure/gi, "").replace(/;\s*Domain=[^;]*/gi, ""));
    }
    delete h["strict-transport-security"];
    res.writeHead(up.statusCode, h);
    up.pipe(res);
  });
  out.on("timeout", () => out.destroy(new Error("timeout")));
  out.on("error", (err) => {
    if (res.headersSent) { res.destroy(); return; }
    if (onNetworkError) onNetworkError(err);
    else sendJSON(res, 503, { error: { code: "unavailable", message: "Restrodine on this computer is restarting. Try again in a moment." } });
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

function route(req, res) {
  if (!req.url.startsWith("/api/") && req.url !== "/api") {
    return forward(req, res, `http://127.0.0.1:${ports.web}${req.url}`, { keepHost: true });
  }
  const rest = req.url.slice(4) || "/";
  if (rest.startsWith("/__edge")) return sendJSON(res, 404, { error: { code: "not_found", message: "Not found." } });
  const isMedia = req.method === "GET" && rest.startsWith("/media/");
  const useEdge = state.mode === "edge" || (state.mode === "down" && state.edge?.ready);
  if (state.mode === "down" && !state.edge?.ready) {
    if (isMedia && serveMediaFromCache(req, res)) return;
    return sendJSON(res, 503, { error: { code: "offline", message: "No internet. Connect once and sign in so this computer can keep a copy of your restaurant for offline billing." } });
  }
  if (useEdge) {
    if (isMedia && serveMediaFromCache(req, res)) return;
    return forward(req, res, `http://127.0.0.1:${ports.edge}${rest}`);
  }
  if (isMedia) return cacheMedia(req, res, `${CLOUD_API}${rest}`);
  forward(req, res, `${CLOUD_API}${rest}`, {
    onNetworkError: (err) => {
      log("cloud unreachable:", err.code || err.message);
      state.failStreak = 2;
      cloudResult(false);
      // A read can simply be asked again of the copy. A change may or may not have reached the cloud:
      // say so, and the person taps again (now offline).
      if ((req.method === "GET" || req.method === "HEAD") && state.mode === "edge") return forward(req, res, `http://127.0.0.1:${ports.edge}${rest}`);
      sendJSON(res, 503, { error: { code: "offline", message: "The internet just dropped. Check whether this went through, then try again: Restrodine is now working offline." } });
    },
  });
}

function startRouter() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(route);
    srv.on("error", reject);
    srv.listen(PROXY_PORT, "127.0.0.1", () => resolve(srv));
  });
}

// ------------------------------------------------------------------ windows

let mainWindow = null;
let splashWindow = null;
let tray = null;

function iconPath() {
  return path.join(__dirname, "assets", isWin ? "icon.ico" : "icon.png");
}

function splash(text) {
  if (!splashWindow) return;
  splashWindow.webContents.executeJavaScript(`document.getElementById("msg").textContent = ${JSON.stringify(text)}`).catch(() => {});
}

function createSplash() {
  splashWindow = new BrowserWindow({ width: 420, height: 260, frame: false, resizable: false, show: false, center: true, backgroundColor: "#ffffff", icon: iconPath(), webPreferences: { sandbox: true } });
  splashWindow.loadFile(path.join(__dirname, "splash.html"));
  splashWindow.once("ready-to-show", () => splashWindow.show());
}

function createMain() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 640, show: false, autoHideMenuBar: true, backgroundColor: "#ffffff",
    title: "Restrodine", icon: iconPath(),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  mainWindow.removeMenu();
  const own = (u) => u.startsWith(ORIGIN + "/") || u === ORIGIN;
  // Restrodine's own pages under another local name (localhost, or the web server's own port): bring them
  // back to the app's address instead of handing them to the browser.
  const local = (u) => {
    try {
      const x = new URL(u);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(x.hostname)) return null;
      if (![String(PROXY_PORT), String(ports.web)].includes(x.port)) return null;
      return ORIGIN + x.pathname + x.search + x.hash;
    } catch { return null; }
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url)) {
      // Print views (bills, tickets, QR sheets) open in their own window.
      return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: iconPath(), webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true } } };
    }
    const back = local(url);
    if (back) { mainWindow.loadURL(back); return { action: "deny" }; }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  // The web server's own address must never reach the window. Next.js builds sign-in redirects from it
  // (http://localhost:<web port>/login), and a window left there talks to the web server directly: its sign-in
  // is saved for the wrong address, so this computer is never set up for offline billing, and nothing goes
  // through the router that switches between the cloud and this computer's copy.
  session.defaultSession.webRequest.onBeforeRequest({ urls: [`http://localhost:${ports.web}/*`, `http://127.0.0.1:${ports.web}/*`] }, (d, cb) => {
    const u = new URL(d.url);
    log("kept in the app:", u.pathname);
    cb({ redirectURL: ORIGIN + u.pathname + u.search + u.hash });
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (own(url)) return;
    e.preventDefault();
    const back = local(url);
    if (back) { log("kept in the app:", url); mainWindow.loadURL(back); return; }
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  mainWindow.on("close", (e) => {
    if (!quitting && config.closeToTray) {
      e.preventDefault();
      mainWindow.hide();
      if (!config.trayHintShown && Notification.isSupported()) {
        new Notification({ title: "Restrodine is still running", body: "It keeps printing tickets and syncing bills. Open it again from the icon by the clock.", silent: true }).show();
        config.trayHintShown = true;
        saveConfig();
      }
    }
  });
  mainWindow.once("ready-to-show", () => {
    mainWindow.maximize();
    mainWindow.show();
    if (splashWindow) { splashWindow.destroy(); splashWindow = null; }
  });
  mainWindow.loadURL(`${ORIGIN}/app`);
}

function showMain() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function updateTray(s) {
  if (!tray) return;
  const label = s.mode === "cloud" ? (s.registered ? "Online" : "Online (offline billing not set up)") : s.mode === "edge" ? `Offline${s.pending ? ` · ${s.pending} to send` : ""}` : s.mode === "down" ? "No internet" : "Starting…";
  tray.setToolTip(`Restrodine · ${label}`);
  const login = app.getLoginItemSettings();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Restrodine", click: showMain },
    { label, enabled: false },
    { label: "Sync now", enabled: s.registered && s.cloudReachable, click: () => syncNow() },
    { type: "separator" },
    { label: "Start when Windows starts", type: "checkbox", checked: login.openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }) },
    { label: "Keep running when the window is closed", type: "checkbox", checked: config.closeToTray, click: (i) => { config.closeToTray = i.checked; saveConfig(); } },
    { label: "Open log folder", click: () => shell.openPath(LOGS) },
    { type: "separator" },
    { label: "Quit Restrodine", click: () => quitApp() },
  ]));
}

async function syncNow() {
  try {
    const r = await edgeCall("/sync", "POST");
    if (r.json?.status) state.edge = r.json.status; else if (r.status === 200) state.edge = r.json;
  } catch (e) { log("sync", e.message); }
  pushStatus();
  return desktopStatus();
}

ipcMain.handle("rd:status", () => desktopStatus());
ipcMain.handle("rd:sync", () => syncNow());
ipcMain.handle("rd:scan-printers", async () => {
  try { await edgeCall("/printers/scan", "POST"); } catch {}
  return true;
});

// ------------------------------------------------------------------ start and stop

async function quitApp() {
  if (quitting) return;
  quitting = true;
  log("quitting");
  for (const c of Object.values(children)) { try { c.kill(); } catch {} }
  await stopPostgres();
  app.exit(0);
}

app.on("second-instance", showMain);
app.on("window-all-closed", () => {});
app.on("before-quit", (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

app.whenReady().then(async () => {
  app.setAppUserModelId("net.restrodine.desktop");
  createSplash();
  try {
    if (!fs.existsSync(path.join(RES, "bin", exe("restrodine-desktop")))) throw new Error(`Restrodine's files are missing from ${RES}. Reinstall the app.`);
    try {
      await startRouter();
    } catch (e) {
      throw new Error(`Port ${PROXY_PORT} on this computer is taken by another program, or Restrodine is already running. Close it and try again.`);
    }
    splash("Starting the local database…");
    await startPostgres();
    splash("Starting Restrodine…");
    await startEdge();
    await startWeb();
    await checkCloud();
    await pollEdge();
    if (state.mode === "starting") state.mode = state.cloudOk ? "cloud" : state.edge?.ready ? "edge" : "down";
    log("started in mode", state.mode);
    tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
    tray.on("click", showMain);
    updateTray(desktopStatus());
    createMain();
    setInterval(checkCloud, 4000);
    setInterval(pollEdge, 2500);
    setInterval(() => { maybeRegister().catch(() => {}); }, 3000);
    session.defaultSession.cookies.on("changed", (_e, cookie, _cause, removed) => {
      if (cookie.name === "rd_session" && !removed) setTimeout(() => maybeRegister().catch(() => {}), 500);
    });
  } catch (e) {
    log("start failed", e.stack || e.message);
    if (splashWindow) splashWindow.destroy();
    // Show the last error lines of the services' logs, so a photo of this box is enough to find the cause.
    const tail = ["web.log", "restrodine-desktop.log", "postgres.log"].map((f) => {
      try {
        const lines = fs.readFileSync(path.join(LOGS, f), "utf8").split(/\r?\n/).filter((l) => /error|cannot|fatal|panic/i.test(l));
        return lines.length ? `${f}: ${lines.slice(-2).join(" | ").slice(0, 300)}` : "";
      } catch { return ""; }
    }).filter(Boolean).join("\n");
    dialog.showErrorBox("Restrodine couldn't start", `${e.message}\n${tail ? "\n" + tail + "\n" : ""}\nDetails are in ${LOGS}`);
    quitting = true;
    for (const c of Object.values(children)) { try { c.kill(); } catch {} }
    await stopPostgres();
    app.exit(1);
  }
});
