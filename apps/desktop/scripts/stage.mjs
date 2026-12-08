// Puts together what the app ships next to itself, in stage/<platform>/: Postgres, the Restrodine
// programs (Go, cross-compiled) and the web app (Next.js standalone).
//
//   node scripts/stage.mjs win32     for the Windows installer (from any OS)
//   node scripts/stage.mjs darwin    to try the app on a Mac (development only)
//
// Postgres comes from the zonky embedded-postgres binaries (vendor/dl, see README), which include the
// btree_gist and citext extensions Restrodine needs.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const platform = process.argv[2] ?? process.platform;
const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const repo = resolve(desktop, "..", "..");
const out = join(desktop, "stage", platform);
const only = process.argv.slice(3); // optional: pgsql bin web

const step = (name) => only.length === 0 || only.includes(name);
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });

mkdirSync(out, { recursive: true });

if (step("pgsql")) {
  const archive = join(desktop, "vendor", "dl", platform === "win32" ? "postgres-windows-x86_64.txz" : "postgres-darwin-arm_64.txz");
  if (!existsSync(archive)) throw new Error(`missing ${archive}: see README (Postgres binaries)`);
  const dest = join(out, "pgsql");
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  sh("tar", ["-xJf", archive, "-C", dest]);
  // Not needed to run the server: translations, docs, import libraries, the GUI toolkit of the installer tools.
  for (const p of ["share/locale", "share/doc", "include"]) rmSync(join(dest, p), { recursive: true, force: true });
  for (const dir of ["bin", "lib"]) {
    for (const f of readdirSync(join(dest, dir))) {
      if (/^wx.*\.dll$/i.test(f) || /\.(lib|a|pdb)$/i.test(f)) rmSync(join(dest, dir, f), { force: true });
    }
  }
  console.log("pgsql staged");
}

if (step("bin")) {
  const dest = join(out, "bin");
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const goos = platform === "win32" ? "windows" : platform;
  const goarch = platform === "win32" ? "amd64" : process.arch === "arm64" ? "arm64" : "amd64";
  const ext = platform === "win32" ? ".exe" : "";
  sh("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", join(dest, "restrodine-desktop" + ext), "./cmd/restrodine-desktop"], {
    cwd: join(repo, "server"),
    env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: "0" },
  });
  console.log("bin staged");
}

if (step("web")) {
  const web = join(repo, "apps", "web");
  // A separate build folder, so the app's build never disturbs `pnpm dev`.
  const env = {
    ...process.env,
    STANDALONE: "1",
    NEXT_DIST_DIR: ".next-desktop",
    NEXT_TELEMETRY_DISABLED: "1",
    API_INTERNAL_URL: "http://127.0.0.1:47830/api",
    APP_HOSTS: "127.0.0.1,localhost",
    WEB_URL: "http://127.0.0.1:47830",
  };
  // next build rewrites these two for the other build folder; put them back afterwards.
  const keep = ["next-env.d.ts", "tsconfig.json"].map((f) => [join(web, f), readFileSync(join(web, f))]);
  try {
    sh("pnpm", ["exec", "next", "build"], { cwd: web, env });
  } finally {
    for (const [f, b] of keep) writeFileSync(f, b);
  }
  const built = join(web, ".next-desktop");
  const dest = join(out, "web");
  rmSync(dest, { recursive: true, force: true });
  // Next's standalone output links its packages with pnpm symlinks pointing at this computer's own folders.
  // cpSync's dereference only follows the top-level link, so copy with cp -L, which turns every link into real files;
  // a link left behind would point at a path that doesn't exist on the restaurant's PC ("Cannot find module 'next'").
  if (process.platform === "win32") cpSync(join(built, "standalone"), dest, { recursive: true, dereference: true });
  else sh("cp", ["-RL", join(built, "standalone") + "/.", dest]);
  cpSync(join(built, "static"), join(dest, ".next-desktop", "static"), { recursive: true });
  cpSync(join(web, "public"), join(dest, "public"), { recursive: true });
  // With the links made real, Node no longer finds a package's neighbours inside .pnpm (next needs styled-jsx,
  // @swc/helpers...). Put every package at the top of node_modules too, as npm would; the first version found wins.
  const nm = join(dest, "node_modules"), store = join(nm, ".pnpm");
  if (existsSync(store)) {
    for (const entry of readdirSync(store)) {
      const inner = join(store, entry, "node_modules");
      if (!existsSync(inner)) continue;
      for (const name of readdirSync(inner)) {
        const pkgs = name.startsWith("@") ? readdirSync(join(inner, name)).map((n) => `${name}/${n}`) : [name];
        for (const p of pkgs) {
          if (!existsSync(join(nm, p))) cpSync(join(inner, p), join(nm, p), { recursive: true });
        }
      }
    }
  }
  // Native image libraries built for this Mac would not load on Windows; Next falls back without them.
  rmSync(join(dest, "node_modules", "sharp"), { recursive: true, force: true });
  rmSync(join(dest, "node_modules", "@img"), { recursive: true, force: true });
  for (const f of readdirSync(dest, { recursive: true })) {
    if (lstatSync(join(dest, String(f))).isSymbolicLink()) throw new Error(`web/${f} is still a link; the app would not start on another computer`);
  }
  console.log("web staged");
}

const size = (p) => { let s = 0; for (const f of readdirSync(p, { recursive: true })) { try { const st = statSync(join(p, String(f))); if (st.isFile()) s += st.size; } catch {} } return s; };
console.log(`stage/${platform}: ${(size(out) / 1e6).toFixed(0)} MB`);
