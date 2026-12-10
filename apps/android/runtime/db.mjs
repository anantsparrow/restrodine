// The restaurant's copy on the phone: PostgreSQL (PGlite, Postgres built to WebAssembly) in its own
// thread, served on a Unix socket inside the app's private folder so the Restrodine engine (Go) talks to
// it like any Postgres. Only this app can open that folder, so nothing else on the phone can reach it.
//
// PGlite is a single Postgres session. The engine opens several connections, so this file shares the one
// session between them, safely:
//   - a connection's messages run as one unbroken unit up to each Sync (or simple Query): another
//     connection's statement can never land between this one's Parse and Execute;
//   - a connection that opens a transaction keeps the database to itself until it commits or rolls back,
//     so nobody else's statement runs inside its transaction;
//   - a connection that drops mid-transaction has it rolled back.
import { workerData, parentPort } from "node:worker_threads";
import { createServer } from "node:net";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

const { dataDir, socketDir } = workerData;
mkdirSync(socketDir, { recursive: true });
const path = join(socketDir, ".s.PGSQL.5432");
rmSync(path, { force: true }); // left behind if the app was stopped mid-way

const t0 = Date.now();
const db = await PGlite.create({ dataDir, extensions: { citext, btree_gist } });

// ---------------------------------------------------------------- one session, taken in turns

let owner = null; // the connection holding the database (running a unit, or inside a transaction)
const waiting = []; // [conn, resolve]

function take(conn) {
  if (owner === null || owner === conn) { owner = conn; return Promise.resolve(); }
  return new Promise((resolve) => waiting.push([conn, resolve]));
}

function release(conn) {
  if (owner !== conn) return;
  owner = null;
  const next = waiting.shift();
  if (next) { owner = next[0]; next[1](); }
}

// ---------------------------------------------------------------- the wire

const SSL_REQUEST = 80877103, GSS_REQUEST = 80877104, CANCEL_REQUEST = 80877102;
let nextId = 1;

function serve(socket) {
  const conn = { id: nextId++, socket, buf: Buffer.alloc(0), started: false, unit: [], busy: Promise.resolve(), closed: false };
  socket.setNoDelay?.(true);

  socket.on("data", (chunk) => {
    conn.buf = Buffer.concat([conn.buf, chunk]);
    // Run units one after another, in the order they arrived.
    conn.busy = conn.busy.then(() => drain(conn)).catch((e) => { console.error(`db conn ${conn.id}:`, e); socket.destroy(); });
  });
  socket.on("error", () => {});
  socket.on("close", () => {
    conn.closed = true;
    conn.busy = conn.busy.then(async () => {
      if (owner === conn) {
        if (db.isInTransaction()) await db.exec("ROLLBACK").catch(() => {});
        release(conn);
      }
      const i = waiting.findIndex((w) => w[0] === conn);
      if (i >= 0) waiting.splice(i, 1);
    });
  });
}

async function drain(conn) {
  for (;;) {
    if (!conn.started) {
      // Before start-up, messages have no type byte: SSL/GSS requests (answer "no"), cancel, then start-up.
      if (conn.buf.length < 8) return;
      const len = conn.buf.readInt32BE(0), code = conn.buf.readInt32BE(4);
      if (conn.buf.length < len) return;
      const msg = conn.buf.subarray(0, len);
      conn.buf = conn.buf.subarray(len);
      if (code === SSL_REQUEST || code === GSS_REQUEST) { conn.socket.write("N"); continue; }
      if (code === CANCEL_REQUEST) { conn.socket.end(); return; }
      await run(conn, [msg]);
      conn.started = true;
      continue;
    }
    if (conn.buf.length < 5) return;
    const type = conn.buf[0], len = conn.buf.readInt32BE(1) + 1;
    if (conn.buf.length < len) return;
    const msg = conn.buf.subarray(0, len);
    conn.buf = conn.buf.subarray(len);
    if (type === 0x58 /* X: terminate */) { conn.socket.end(); return; }
    conn.unit.push(msg);
    // A unit ends at Sync (S), a simple Query (Q), or Flush (H, the client waits for answers).
    if (type === 0x53 || type === 0x51 || type === 0x48) {
      const unit = conn.unit;
      conn.unit = [];
      await run(conn, unit);
    }
  }
}

async function run(conn, unit) {
  await take(conn);
  try {
    if (conn.closed) return;
    for (const msg of unit) {
      const out = await db.execProtocolRaw(new Uint8Array(msg));
      if (out.length && !conn.socket.destroyed) conn.socket.write(Buffer.from(out));
    }
  } finally {
    // Inside a transaction the connection keeps the database until it ends it (or drops, and the close
    // handler rolls it back).
    if (!db.isInTransaction()) release(conn);
  }
}

const server = createServer(serve);
server.listen(path, () => parentPort.postMessage({ ready: true, ms: Date.now() - t0 }));

parentPort.on("message", async (m) => {
  if (m === "close") {
    server.close();
    await db.close().catch(() => {});
    parentPort.postMessage({ closed: true });
  }
});
