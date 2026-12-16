// Puts in place what the Android app carries, before Gradle builds it:
//   app/libnode/                         Node for Android (nodejs-mobile), headers + libnode.so
//   app/src/main/jniLibs/arm64-v8a/      librdengine.so: the Go engine built for android/arm64
//   app/src/main/assets/bundle.zip       the screens (the same Next.js build as the Windows app) and the
//                                        runtime (router + local database), unpacked on the phone at first start
//   app/src/main/assets/bundle.version   changes when the bundle does, so the phone unpacks it again
//
//   node scripts/stage.mjs              everything
//   node scripts/stage.mjs engine       only some steps: libnode engine web runtime bundle
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NODE_MOBILE = "v18.20.4";
const NODE_MOBILE_SHA256 = "bd7321eaa1a7602fbe0bb87302df2d79d87835cf4363fbdd17c350dbb485c2af"; // the release file first fetched, 2026-12-10
// nodejs-mobile's own libnode.so is built --with-intl=none: no Intl and no \p{...} regexes, so the screens
// (Next.js) can't load. This one is the same v18.20.4 source built --with-intl=full-icu (NDK r24, API 24,
// arm64; recipe in apps/android/README.md). Headers still come from the release zip above.
const LIBNODE_ICU_URL = "https://github.com/anantsparrow/restrodine/releases/download/libnode-v18.20.4-icu/libnode-v18.20.4-icu-arm64.so.gz";
const LIBNODE_ICU_SHA256 = "38d727aac14112157c24f235216f6ffbdcd1184a177d3b944a493e185b9cd71a";

const here = dirname(fileURLToPath(import.meta.url));
const android = resolve(here, "..");
const repo = resolve(android, "..", "..");
const app = join(android, "app");
const work = join(android, "stage");
const only = process.argv.slice(2);
const step = (n) => only.length === 0 || only.includes(n);
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });
const sha256 = (f) => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(f).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
const find = (dir, test) => { for (const f of readdirSync(dir, { recursive: true })) if (test(String(f))) return join(dir, String(f)); return null; };
mkdirSync(work, { recursive: true });

if (step("libnode")) {
  const zip = join(work, `nodejs-mobile-${NODE_MOBILE}-android.zip`);
  if (!existsSync(zip)) sh("curl", ["-fL", "--retry", "3", "-o", zip, `https://github.com/nodejs-mobile/nodejs-mobile/releases/download/${NODE_MOBILE}/nodejs-mobile-${NODE_MOBILE}-android.zip`]);
  const got = await sha256(zip);
  if (got !== NODE_MOBILE_SHA256) throw new Error(`nodejs-mobile download doesn't match: ${got}`);
  console.log(`nodejs-mobile ${NODE_MOBILE} sha256 ${got}`);
  const tmp = join(work, "libnode-unzip");
  rmSync(tmp, { recursive: true, force: true });
  sh("unzip", ["-q", zip, "-d", tmp]);
  const icuGz = join(work, "libnode-v18.20.4-icu-arm64.so.gz");
  if (!existsSync(icuGz)) sh("curl", ["-fL", "--retry", "3", "-o", icuGz, LIBNODE_ICU_URL]);
  const icuGot = await sha256(icuGz);
  if (icuGot !== LIBNODE_ICU_SHA256) throw new Error(`libnode (ICU) download doesn't match: ${icuGot}`);
  const lib = join(work, "libnode.so");
  execFileSync("sh", ["-c", `gunzip -c "${icuGz}" > "${lib}"`]);
  const hdr = find(tmp, (f) => f.endsWith("include/node/node.h"));
  if (!hdr) throw new Error("nodejs-mobile archive: libnode.so or node.h not found");
  const dest = join(app, "libnode");
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(join(dest, "bin", "arm64-v8a"), { recursive: true });
  cpSync(lib, join(dest, "bin", "arm64-v8a", "libnode.so"));
  cpSync(dirname(hdr), join(dest, "include", "node"), { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  console.log("libnode staged");
}

if (step("engine")) {
  const dest = join(app, "src", "main", "jniLibs", "arm64-v8a");
  mkdirSync(dest, { recursive: true });
  // Named lib*.so so Android installs it with the app's native libraries, where it may be run.
  sh("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", join(dest, "librdengine.so"), "./cmd/restrodine-desktop"], {
    cwd: join(repo, "server"),
    env: { ...process.env, GOOS: "android", GOARCH: "arm64", CGO_ENABLED: "0" },
  });
  console.log("engine staged");
}

if (step("web")) {
  // The same screens build as the Windows app (it runs on any platform), into apps/desktop/stage/android/web.
  sh("node", [join(repo, "apps", "desktop", "scripts", "stage.mjs"), "android", "web"]);
}

if (step("runtime")) {
  const src = join(android, "runtime");
  const dest = join(work, "bundle", "runtime");
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const f of ["main.mjs", "db.mjs", "package.json", "package-lock.json"]) cpSync(join(src, f), join(dest, f));
  sh("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: dest });
  console.log("runtime staged");
}

if (step("bundle")) {
  const bundle = join(work, "bundle");
  const web = join(repo, "apps", "desktop", "stage", "android", "web");
  if (!existsSync(web)) throw new Error("screens not built: run the web step");
  rmSync(join(bundle, "web"), { recursive: true, force: true });
  sh("cp", ["-R", web + "/.", join(bundle, "web")]);
  const assets = join(app, "src", "main", "assets");
  mkdirSync(assets, { recursive: true });
  const zip = join(assets, "bundle.zip");
  rmSync(zip, { force: true });
  sh("zip", ["-qr", "-X", zip, "web", "runtime"], { cwd: bundle });
  writeFileSync(join(assets, "bundle.version"), (await sha256(zip)).slice(0, 16) + "\n");
  console.log(`bundle staged: ${(statSync(zip).size / 1e6).toFixed(0)} MB`);
}
