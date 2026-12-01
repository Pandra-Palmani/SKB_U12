// Ersetzt die Claude-Datenbank durch den eigenen Server (REST + Abfrage alle 4 Sekunden)
(function () {
  const api = async (method, url, body) => {
    const r = await fetch(url, { method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const e = new Error(j.error || "Fehler"); e.status = r.status; throw e; }
    return j;
  };
  let me = null, cache = {}, listeners = {}, timer = null, last = {};

  async function refresh() {
    try {
      const data = await api("GET", "/api/data");
      for (const c of Object.keys(data)) {
        const h = JSON.stringify(data[c]);
        if (h === last[c]) continue;
        last[c] = h; cache[c] = data[c];
        (listeners[c] || []).forEach(fn => fn());
      }
    } catch (e) { if (e.status === 401) location.reload(); }
  }
  const snap = c => {
    const docs = Object.entries(cache[c] || {}).map(([id, d]) => ({ id, exists: true, data: () => d, metadata: {} }));
    return { docs, size: docs.length, empty: !docs.length, metadata: {} };
  };
  const dbApi = {
    collection(c) {
      return {
        doc(id) {
          return {
            id,
            async set(d) { await api("PUT", `/api/doc/${c}/${id}`, d); await refresh(); },
            async delete() { await api("DELETE", `/api/doc/${c}/${id}`); await refresh(); },
          };
        },
        onSnapshot(next) {
          (listeners[c] = listeners[c] || []).push(() => next(snap(c)));
          if (cache[c]) next(snap(c));
          if (!timer) { timer = setInterval(refresh, 4000); document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); }); }
          refresh();
          return () => {};
        },
      };
    },
  };
  const userApi = { canEdit: async () => !!(me && me.admin), isOwner: async () => false, id: async () => me && me.id };

  window.claude = { use: async name => (!me ? null : name === "db" ? dbApi : name === "user" ? userApi : null) };

  function authScreen() {
    const css = `
    .au{position:fixed;inset:0;z-index:50;background:linear-gradient(135deg,#0b4fb3,#1e6fe0);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}
    .au .box{background:#fff;color:#0f2447;border-radius:20px;padding:20px;width:100%;max-width:380px;box-shadow:0 10px 40px rgba(0,0,0,.3);font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
    .au h1{margin:0 0 2px;font-size:22px;color:#0b4fb3}.au p{margin:0 0 12px;color:#5b6b8a;font-size:14px}
    .au input{width:100%;font:inherit;padding:12px;border:1.5px solid #dbe5f5;border-radius:12px;margin-top:8px;background:#fff;color:#0f2447}
    .au button.go{width:100%;margin-top:12px;background:#1e6fe0;color:#fff;border:0;border-radius:12px;padding:13px;font:inherit;font-weight:700}
    .au .tabs{display:flex;background:#e6efff;border-radius:12px;padding:3px;margin-bottom:10px}
    .au .tabs button{flex:1;border:0;background:none;padding:9px;border-radius:10px;font:inherit;font-weight:600;color:#0f2447}
    .au .tabs button.on{background:#1e6fe0;color:#fff}
    .au .err{color:#c63d3d;font-size:14px;margin-top:8px;min-height:18px}
    .au .hint{font-size:13px;color:#5b6b8a;margin-top:6px}`;
    const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
    const o = document.createElement("div"); o.className = "au";
    let mode = "login";
    const draw = () => {
      o.innerHTML = `<div class="box"><h1>⚽ SKB U12</h1><p>Team-App für Eltern und Trainer</p>
      <div class="tabs"><button data-m="login" class="${mode === "login" ? "on" : ""}">Anmelden</button><button data-m="reg" class="${mode === "reg" ? "on" : ""}">Neu registrieren</button></div>
      <input id="a-f" placeholder="Vorname" autocomplete="given-name"><input id="a-l" placeholder="Nachname" autocomplete="family-name">
      <input id="a-p" type="password" placeholder="Passwort${mode === "reg" ? " (mind. 6 Zeichen)" : ""}" autocomplete="${mode === "reg" ? "new-password" : "current-password"}">
      ${mode === "reg" ? `<input id="a-t" placeholder="Team-Code (vom Trainer)" autocapitalize="none"><input id="a-a" placeholder="Admin-Code (nur für Trainer-Admins)" autocapitalize="none"><div class="hint">Die Registrierung ist einmalig. Danach bleibst du angemeldet.</div>` : ""}
      <div class="err" id="a-e"></div><button class="go" id="a-go">${mode === "reg" ? "Registrieren" : "Anmelden"}</button></div>`;
    };
    o.onclick = async e => {
      const t = e.target;
      if (t.dataset.m) { mode = t.dataset.m; draw(); return; }
      if (t.id !== "a-go") return;
      const g = id => (document.getElementById(id) || {}).value || "";
      const err = document.getElementById("a-e"); err.textContent = "";
      try {
        const b = { first: g("a-f"), last: g("a-l"), password: g("a-p") };
        if (mode === "reg") { b.teamCode = g("a-t"); b.adminCode = g("a-a"); }
        await api("POST", mode === "reg" ? "/api/register" : "/api/login", b);
        location.reload();
      } catch (x) { err.textContent = x.message; }
    };
    o.onkeydown = e => { if (e.key === "Enter") document.getElementById("a-go").click(); };
    draw(); document.body.appendChild(o);
  }

  function addLogout() {
    const h = document.querySelector("header"); if (!h) return;
    const b = document.createElement("button");
    b.textContent = "Abmelden"; b.style.cssText = "float:right;border:1px solid rgba(255,255,255,.6);background:none;color:#fff;border-radius:99px;padding:4px 12px;font:inherit;font-size:13px";
    b.onclick = async () => { try { await api("POST", "/api/logout"); } catch (e) {} location.reload(); };
    h.prepend(b);
  }

  // Anmeldestatus VOR der App klären (die App wartet darauf)
  window.__ready = api("GET", "/api/me").then(u => { me = u; window.__me = u; }).catch(() => { me = null; }).then(() => {
    const go = () => { if (!me) authScreen(); else addLogout(); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go); else go();
  });
})();
