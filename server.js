// SKB U12 Team-App – eigenständiger Server (ohne externe Abhängigkeiten)
// Benötigt Node.js >= 22.13 (eingebautes SQLite).
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PUBLIC = path.join(__dirname, "public");
const SESSION_DAYS = 400;
const COLLECTIONS = ["events", "players", "votes", "comments", "config", "banned"];

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "app.db"));
db.exec(`
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, key TEXT UNIQUE NOT NULL, first TEXT NOT NULL, last TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS docs(col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(col,id));
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
`);

const q = {
  getMeta: db.prepare("SELECT v FROM meta WHERE k=?"),
  setMeta: db.prepare("INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)"),
  userByKey: db.prepare("SELECT * FROM users WHERE key=?"),
  userById: db.prepare("SELECT * FROM users WHERE id=?"),
  addUser: db.prepare("INSERT INTO users(id,key,first,last,salt,hash,created) VALUES(?,?,?,?,?,?,?)"),
  addSession: db.prepare("INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)"),
  getSession: db.prepare("SELECT * FROM sessions WHERE token=? AND expires>?"),
  delSession: db.prepare("DELETE FROM sessions WHERE token=?"),
  allDocs: db.prepare("SELECT col,id,data FROM docs"),
  getDoc: db.prepare("SELECT data FROM docs WHERE col=? AND id=?"),
  putDoc: db.prepare("INSERT OR REPLACE INTO docs(col,id,data) VALUES(?,?,?)"),
  delDoc: db.prepare("DELETE FROM docs WHERE col=? AND id=?"),
  countDocs: db.prepare("SELECT COUNT(*) AS n FROM docs"),
};

// ---------- Codes (Teamcode für alle, Admincode für Admin-Namen) ----------
function code(name, envVar) {
  if (process.env[envVar]) return process.env[envVar];
  let r = q.getMeta.get(name);
  if (!r) {
    q.setMeta.run(name, crypto.randomBytes(4).toString("hex"));
    r = q.getMeta.get(name);
  }
  return r.v;
}
const TEAM_CODE = code("team_code", "TEAM_CODE");
const ADMIN_CODE = code("admin_code", "ADMIN_CODE");

// ---------- Startdaten ----------
if (q.countDocs.get().n === 0) {
  try {
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, "seed.json"), "utf8"));
    for (const c of Object.keys(seed))
      for (const [id, data] of Object.entries(seed[c])) q.putDoc.run(c, id, JSON.stringify(data));
    console.log("Startdaten (Termine, Kader, Admins) geladen.");
  } catch (e) { console.log("Keine Startdaten geladen:", e.message); }
}

// ---------- Hilfsfunktionen ----------
const norm = s => String(s || "").trim().toLowerCase().split(/\s+/).join(" ");
const clean = s => String(s || "").trim().replace(/\s+/g, " ").slice(0, 60);
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString("hex");
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function adminNames() {
  const r = q.getDoc.get("config", "admins");
  try { return (JSON.parse(r.data).names || []).map(norm); } catch { return []; }
}
const isAdmin = u => !!u && adminNames().includes(u.key);
const isBanned = u => !!q.getDoc.get("banned", u.id);

function json(res, code_, obj, headers = {}) {
  res.writeHead(code_, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(obj));
}
function readBody(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", c => { n += c.length; if (n > max) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}")); } catch { reject(new Error("bad json")); } });
    req.on("error", reject);
  });
}
function cookie(req, name) {
  const m = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith(name + "="));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : "";
}
function setSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const exp = Date.now() + SESSION_DAYS * 864e5;
  q.addSession.run(sha(token), userId, exp);
  const secure = process.env.COOKIE_SECURE === "1" || req.headers["x-forwarded-proto"] === "https";
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}
function authUser(req) {
  const t = cookie(req, "sid");
  if (!t) return null;
  const s = q.getSession.get(sha(t), Date.now());
  return s ? q.userById.get(s.user_id) : null;
}
const meInfo = u => ({ id: u.id, first: u.first, last: u.last, admin: isAdmin(u), banned: isBanned(u) });

// einfache Bremse gegen Passwort-Raten
const tries = new Map();
function tooMany(key) {
  const now = Date.now(), a = (tries.get(key) || []).filter(t => now - t < 10 * 60e3);
  tries.set(key, a);
  return a.length >= 8;
}
const fail = key => tries.set(key, [...(tries.get(key) || []), Date.now()]);

// ---------- Schreibregeln ----------
function writeDoc(u, col, id, data) {
  if (!COLLECTIONS.includes(col) || !/^[\w.-]{1,80}$/.test(id)) return [400, "Ungültig"];
  if (isBanned(u) && !isAdmin(u)) return [403, "Zugang entfernt"];
  if (isAdmin(u)) {
    if (col === "votes" && id === u.id) { data.first = u.first; data.last = u.last; } // eigener Name bleibt der Kontoname
    q.putDoc.run(col, id, JSON.stringify(data));
    return [200];
  }
  if (col !== "votes" || id !== u.id) return [403, "Keine Berechtigung"];
  // Eltern: nur eigene Abstimmung; Name und Kinder bleiben fest (nur Admins ändern das)
  const ex = q.getDoc.get("votes", id);
  const old = ex ? JSON.parse(ex.data) : null;
  const doc = { first: u.first, last: u.last, v: data.v && typeof data.v === "object" ? data.v : {} };
  if (old && ((old.players && old.players.length) || old.player)) {
    doc.players = old.players || []; doc.player = old.player || "";
  } else {
    const pl = Array.isArray(data.players) ? data.players.filter(x => typeof x === "string").slice(0, 10) : [];
    const known = pl.filter(x => q.getDoc.get("players", x));
    if (!known.length) return [400, "Bitte mindestens ein Kind auswählen"];
    doc.players = known; doc.player = "";
  }
  q.putDoc.run("votes", id, JSON.stringify(doc));
  return [200];
}

// ---------- HTTP ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".webmanifest": "application/manifest+json" };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;

    if (p === "/api/register" && req.method === "POST") {
      const b = await readBody(req);
      const first = clean(b.first), last = clean(b.last), pw = String(b.password || "");
      if (!first || !last) return json(res, 400, { error: "Bitte Vor- und Nachname angeben." });
      if (pw.length < 6) return json(res, 400, { error: "Das Passwort braucht mindestens 6 Zeichen." });
      if (tooMany("reg:" + ip)) return json(res, 429, { error: "Zu viele Versuche. Bitte später erneut versuchen." });
      if (!same(String(b.teamCode || "").trim().toLowerCase(), TEAM_CODE.toLowerCase())) { fail("reg:" + ip); return json(res, 403, { error: "Der Team-Code stimmt nicht." }); }
      const key = norm(first + " " + last);
      if (adminNames().includes(key) && !same(String(b.adminCode || "").trim().toLowerCase(), ADMIN_CODE.toLowerCase())) { fail("reg:" + ip); return json(res, 403, { error: "Für diesen Namen ist der Admin-Code nötig." }); }
      if (q.userByKey.get(key)) return json(res, 409, { error: "Dieser Name ist bereits registriert. Bitte melde dich an." });
      const id = crypto.randomUUID().replace(/-/g, "").slice(0, 20), salt = crypto.randomBytes(16).toString("hex");
      q.addUser.run(id, key, first, last, salt, hashPw(pw, salt), Date.now());
      return json(res, 200, meInfo(q.userById.get(id)), { "Set-Cookie": setSession(req, res, id) });
    }
    if (p === "/api/login" && req.method === "POST") {
      const b = await readBody(req);
      const key = norm(clean(b.first) + " " + clean(b.last));
      if (tooMany("login:" + ip + key)) return json(res, 429, { error: "Zu viele Versuche. Bitte in 10 Minuten erneut versuchen." });
      const u = q.userByKey.get(key);
      if (!u || !same(hashPw(String(b.password || ""), u.salt), u.hash)) { fail("login:" + ip + key); return json(res, 401, { error: "Name oder Passwort stimmt nicht." }); }
      return json(res, 200, meInfo(u), { "Set-Cookie": setSession(req, res, u.id) });
    }
    if (p === "/api/logout" && req.method === "POST") {
      const t = cookie(req, "sid"); if (t) q.delSession.run(sha(t));
      return json(res, 200, { ok: true }, { "Set-Cookie": "sid=; Path=/; HttpOnly; Max-Age=0" });
    }

    if (p.startsWith("/api/")) {
      const u = authUser(req);
      if (!u) return json(res, 401, { error: "Nicht angemeldet" });
      if (p === "/api/me") return json(res, 200, meInfo(u));
      if (p === "/api/data" && req.method === "GET") {
        const out = Object.fromEntries(COLLECTIONS.map(c => [c, {}]));
        for (const r of q.allDocs.all()) if (out[r.col]) out[r.col][r.id] = JSON.parse(r.data);
        return json(res, 200, out);
      }
      const m = p.match(/^\/api\/doc\/(\w+)\/([\w.-]+)$/);
      if (m && req.method === "PUT") {
        const data = await readBody(req, 32 * 1024);
        if (!data || typeof data !== "object" || Array.isArray(data)) return json(res, 400, { error: "Ungültig" });
        const [c, err] = writeDoc(u, m[1], m[2], data);
        return json(res, c, err ? { error: err } : { ok: true });
      }
      if (m && req.method === "DELETE") {
        if (!isAdmin(u)) return json(res, 403, { error: "Keine Berechtigung" });
        if (!COLLECTIONS.includes(m[1])) return json(res, 400, { error: "Ungültig" });
        q.delDoc.run(m[1], m[2]);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: "Nicht gefunden" });
    }

    // statische Dateien
    let f = p === "/" ? "/index.html" : p;
    const file = path.join(PUBLIC, path.normalize(f).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("Nicht gefunden"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 400, { error: "Anfrage fehlgeschlagen" });
  }
});

server.listen(PORT, () => {
  console.log(`SKB U12 Team-App läuft auf Port ${PORT}`);
  console.log(`Team-Code (für alle Eltern):   ${TEAM_CODE}`);
  console.log(`Admin-Code (nur für die Admins): ${ADMIN_CODE}`);
});
