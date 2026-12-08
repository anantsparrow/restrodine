# Restrodine for Windows

The Restrodine screens in a Windows app that keeps billing, kitchen tickets, the cash register and printing
working when the internet drops, and syncs with restrodine.net when it's back.

## How it works

- `main.cjs` starts, on the computer: Postgres (`resources/pgsql`, data in `%APPDATA%\Restrodine\pgdata`),
  `restrodine-desktop.exe` (the Go API on that copy: `server/cmd/restrodine-desktop`), and the web app
  (Next.js standalone). The window loads `http://127.0.0.1:47830`, a small router in `main.cjs`: pages come
  from the web app, `/api` goes to restrodine.net while it answers and to the computer's copy while it doesn't.
- Sync (`server/internal/edge`, cloud side `server/internal/api/desktop.go`): a manager signing in registers
  the computer (code D1, D2…, its own offline bill series `D1-25-26/00001`). Settings flow down only and are
  read-only offline; orders, register shifts, expenses and new guests made offline are sent up.
- Printing is built in: the computer is the restaurant's print agent. It prints ESC/POS to printers installed
  in Windows (USB, RAW through the spooler) and to network printers (port 9100), and reports the printers it
  finds; the first one is added for bills automatically.

The cloud must run the same migrations as the app (the app refuses to sync with a different schema and asks
for an update).

## Build the installer (from a Mac or Linux)

1. Postgres binaries (once): download into `vendor/dl/` and unzip the `.txz` from
   `io/zonky/test/postgres/embedded-postgres-binaries-windows-amd64/17.12.0` (Maven Central), and the
   `darwin-arm64v8` one to try the app on a Mac. Put Microsoft's `vc_redist.x64.exe` in `build/`.
2. `pnpm install`
3. `pnpm dist:win` → `dist/Restrodine-Setup-<version>.exe`

Try it on a Mac: `node scripts/stage.mjs darwin pgsql bin`, link `stage/darwin/web` to `stage/win32/web`,
then `RESTRODINE_CLOUD_API=http://localhost:8890 pnpm dev`.

The installer is not code-signed yet: Windows SmartScreen shows "Windows protected your PC" (More info → Run anyway).
