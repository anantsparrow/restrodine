// Checks the staged app before it is packed, so a broken installer never reaches a restaurant:
//   1. no symlinks anywhere in stage/<platform>/web (they would point at this computer's folders),
//   2. the web server starts on its own, with the build folder it came from moved out of reach, and serves
//      the pages the app opens first.
//   node scripts/verify.mjs win32
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const platform = process.argv[2] ?? process.platform;
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(desktop, "stage", platform, "web");
const source = resolve(desktop, "..", "web", ".next-desktop");
const fail = (m) => { console.error("VERIFY FAILED: " + m); process.exit(1); };

if (!existsSync(join(web, "server.js"))) fail(`${web}/server.js is missing`);
for (const f of readdirSync(web, { recursive: true })) {
  if (lstatSync(join(web, String(f))).isSymbolicLink()) fail(`web/${f} is a link`);
}

const get = (port, path) => new Promise((res) => {
  const req = http.get({ host: "127.0.0.1", port, path, timeout: 3000 }, (r) => { r.resume(); res(r.statusCode); });
  req.on("error", () => res(0)); req.on("timeout", () => { req.destroy(); res(0); });
});

const hidden = source + ".verify-hidden";
if (existsSync(source)) renameSync(source, hidden);
const port = 47000 + Math.floor(Math.random() * 900);
let log = "";
const child = spawn(process.execPath, ["server.js"], {
  cwd: web, env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1", NODE_ENV: "production", API_INTERNAL_URL: "http://127.0.0.1:1/api", NEXT_TELEMETRY_DISABLED: "1" },
});
child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
try {
  let ok = false;
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    if ((await get(port, "/icon.svg")) === 200) { ok = true; break; }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ok) fail("the web server did not start:\n" + log.slice(-2000));
  for (const p of ["/login", "/app"]) {
    const code = await get(port, p);
    if (code === 0 || code >= 500) fail(`${p} answered ${code}:\n` + log.slice(-2000));
  }
  console.log("verify ok: no links, web server starts and serves /icon.svg, /login, /app");
} finally {
  child.kill();
  if (existsSync(hidden)) renameSync(hidden, source);
}
