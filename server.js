/**
 * SQL Studio — MySQL Proxy Server
 * 
 * This server receives SQL queries from the browser and
 * forwards them to your MySQL database.
 * 
 * INSTALL:  npm install
 * RUN:      node server.js
 *           — or —
 *           npm start
 * 
 * PORT: 4000 (change PORT env var to override)
 */

const express = require("express");
const mysql   = require("mysql2/promise");
const cors    = require("cors");
const helmet  = require("helmet");
require("dotenv").config();

const app  = express();
const PORT = process.env.PORT || 4000;

// ── Middleware ──────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.ALLOWED_ORIGIN || "*",   // lock down in production!
  methods: ["POST", "GET", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
}));
app.use(express.json({ limit: "10mb" }));

// ── Health check ────────────────────────────────────────
app.get("/health", (req, res) => {
  res.json({ ok: true, service: "sql-studio-proxy", time: new Date().toISOString() });
});

// ── Databases list ──────────────────────────────────────
app.post("/databases", async (req, res) => {
  const { host, port, user, password } = req.body;
  let conn;
  try {
    conn = await mysql.createConnection({
      host, port: parseInt(port) || 3306,
      user, password,
      connectTimeout: 8000,
    });
    const [rows] = await conn.query("SHOW DATABASES");
    res.json({ ok: true, databases: rows.map(r => Object.values(r)[0]) });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
});

// ── Main query endpoint ─────────────────────────────────
app.post("/query", async (req, res) => {
  const { host, port, user, password, database, sql } = req.body;

  if (!sql || !sql.trim()) {
    return res.json({ ok: false, error: "No SQL provided." });
  }
  if (!host || !user) {
    return res.json({ ok: false, error: "Missing host or user." });
  }

  let conn;
  try {
    conn = await mysql.createConnection({
      host,
      port:     parseInt(port) || 3306,
      user,
      password: password || "",
      database: database || undefined,
      multipleStatements: true,
      connectTimeout: 8000,
      dateStrings: true,           // return dates as strings, not JS Date objects
    });

    // Execute — mysql2 returns different shapes for SELECT vs DML
    const [rows, fields] = await conn.execute(sql);

    // DML / DDL (INSERT, UPDATE, DELETE, CREATE, etc.) — rows is a ResultSetHeader
    if (!fields) {
      return res.json({
        ok:           true,
        columns:      [],
        values:       [],
        affectedRows: rows.affectedRows ?? 0,
        insertId:     rows.insertId   ?? null,
        changedRows:  rows.changedRows ?? 0,
        message:      rows.info        || "",
      });
    }

    // SELECT — build columns + values arrays
    const columns = fields.map(f => f.name);
    const values  = rows.map(row => columns.map(col => {
      const v = row[col];
      // Serialize Buffer (BLOB) as hex string
      if (Buffer.isBuffer(v)) return v.toString("hex");
      return v === undefined ? null : v;
    }));

    return res.json({ ok: true, columns, values, affectedRows: null, insertId: null });

  } catch (e) {
    return res.json({ ok: false, error: e.message });
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
});

// ── Multi-statement import endpoint ────────────────────
// Splits the SQL into individual statements and runs each one,
// returning a summary. Used by the Import SQL feature.
app.post("/import", async (req, res) => {
  const { host, port, user, password, database, sql } = req.body;
  if (!sql) return res.json({ ok: false, error: "No SQL provided." });

  // Split on semicolons, skip comments and empty lines
  const statements = sql
    .split(/;\s*(?:\n|$)/)
    .map(s => s.trim())
    .filter(s => s.length > 2 && !/^--/.test(s) && !/^\/\*/.test(s));

  let conn;
  const results = { ok: 0, fail: 0, errors: [] };
  try {
    conn = await mysql.createConnection({
      host, port: parseInt(port) || 3306,
      user, password: password || "",
      database: database || undefined,
      multipleStatements: false,
      connectTimeout: 8000,
    });

    for (const stmt of statements) {
      try {
        await conn.execute(stmt);
        results.ok++;
      } catch (e) {
        results.fail++;
        results.errors.push({ stmt: stmt.substring(0, 80), error: e.message });
      }
    }

    return res.json({ ok: true, ...results });
  } catch (e) {
    return res.json({ ok: false, error: e.message });
  } finally {
    if (conn) await conn.end().catch(() => {});
  }
});

// ── Start ───────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n  SQL Studio Proxy running on http://localhost:${PORT}`);
  console.log(`  Health check: http://localhost:${PORT}/health`);
  console.log(`  Query endpoint: http://localhost:${PORT}/query\n`);
});
