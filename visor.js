/* =====================================================================
   NeuroMetrics · visor de la tablet (02-12-2026)

   Enseña, sin el PC y sin red, el dashboard de NeuroMetrics tal como lo
   deja exportado tablet/exportar_tablet.py: una página por sesión (con las
   cinco vistas) y los vídeos de los estudios. Todo se guarda en la propia
   tablet (IndexedDB) al importar el paquete .zip; después funciona offline.
   ===================================================================== */
(function () {
  "use strict";

  const VIEWER_VERSION = "1.0 · 02-12-2026";
  const FORMAT = 1;
  const VIDEO_TOKEN = "__NMVIDEO__/";
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ------------------------------------------------------------------
  // Almacén en la tablet (IndexedDB): "files" = sesiones y vídeos, "meta" = paquete y preferencias
  // ------------------------------------------------------------------
  let _db = null;
  function db() {
    if (_db) return Promise.resolve(_db);
    return new Promise((res, rej) => {
      const r = indexedDB.open("neurometrics-tablet", 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains("files")) d.createObjectStore("files");
        if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
      };
      r.onsuccess = () => { _db = r.result; res(_db); };
      r.onerror = () => rej(r.error || new Error("No se pudo abrir el almacén de la tablet"));
    });
  }
  async function idb(store, mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const tx = d.transaction(store, mode);
      let out;
      tx.oncomplete = () => res(out);
      tx.onabort = tx.onerror = () => rej(tx.error || new Error("Error del almacén de la tablet"));
      const r = fn(tx.objectStore(store));
      if (r) r.onsuccess = () => { out = r.result; };
    });
  }
  const get = (store, key) => idb(store, "readonly", (s) => s.get(key));
  const put = (store, key, val) => idb(store, "readwrite", (s) => s.put(val, key));
  const del = (store, key) => idb(store, "readwrite", (s) => s.delete(key));
  const keys = (store) => idb(store, "readonly", (s) => s.getAllKeys());
  const clear = (store) => idb(store, "readwrite", (s) => s.clear());

  // ------------------------------------------------------------------
  // Lectura del .zip (sin librerías): directorio central + DecompressionStream
  // ------------------------------------------------------------------
  async function zipEntries(file) {
    const tailLen = Math.min(file.size, 65557 + 20);
    const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    let eocd = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("El fichero no es un paquete .zip de NeuroMetrics.");
    let count = tail.getUint16(eocd + 10, true), cdSize = tail.getUint32(eocd + 12, true), cdOff = tail.getUint32(eocd + 16, true);
    if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) {        // ZIP64
      const loc = eocd - 20;
      if (loc >= 0 && tail.getUint32(loc, true) === 0x07064b50) {
        const z64 = Number(tail.getBigUint64(loc + 8, true));
        const z = new DataView(await file.slice(z64, z64 + 56).arrayBuffer());
        if (z.getUint32(0, true) !== 0x06064b50) throw new Error("Paquete .zip dañado (ZIP64).");
        count = Number(z.getBigUint64(32, true)); cdSize = Number(z.getBigUint64(40, true)); cdOff = Number(z.getBigUint64(48, true));
      }
    }
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const dec = new TextDecoder("utf-8");
    const out = [];
    let p = 0;
    for (let k = 0; k < count; k++) {
      if (cd.getUint32(p, true) !== 0x02014b50) throw new Error("Paquete .zip dañado (directorio).");
      const method = cd.getUint16(p + 10, true);
      let comp = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
      const nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
      let off = cd.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
      for (let e = p + 46 + nl, end = e + el; e + 4 <= end;) {
        const id = cd.getUint16(e, true), len = cd.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (size === 0xFFFFFFFF) { size = Number(cd.getBigUint64(q, true)); q += 8; }
          if (comp === 0xFFFFFFFF) { comp = Number(cd.getBigUint64(q, true)); q += 8; }
          if (off === 0xFFFFFFFF) { off = Number(cd.getBigUint64(q, true)); q += 8; }
        }
        e += 4 + len;
      }
      out.push({ name, method, comp, size, off });
      p += 46 + nl + el + cl;
    }
    for (const en of out) {
      const h = new DataView(await file.slice(en.off, en.off + 30).arrayBuffer());
      if (h.getUint32(0, true) !== 0x04034b50) throw new Error("Paquete .zip dañado (" + en.name + ").");
      en.data = en.off + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    }
    return out;
  }
  function entryBlob(file, en, type) {
    const raw = file.slice(en.data, en.data + en.comp);
    if (en.method === 0) return Promise.resolve(new Blob([raw], { type: type || "" }));
    if (en.method === 8) {
      if (!("DecompressionStream" in window)) throw new Error("Este navegador es demasiado antiguo: actualiza Chrome.");
      return new Response(raw.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob()
        .then((b) => (type ? new Blob([b], { type }) : b));
    }
    throw new Error("Compresión del .zip no admitida (" + en.name + ").");
  }

  // ------------------------------------------------------------------
  // Estado
  // ------------------------------------------------------------------
  const S = { manifest: null, videos: {}, sessionId: null, tab: 0, videoChoice: {}, urls: {}, doc: null, rendering: false };

  function fmtSize(n) {
    if (!isFinite(n)) return "—";
    if (n >= 1e9) return (n / 1e9).toFixed(1).replace(".", ",") + " GB";
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(".", ",") + " MB";
    return Math.max(1, Math.round(n / 1e3)) + " KB";
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }); }
    catch (e) { return iso || "—"; }
  }
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $("#nm-toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || 4200);
  }

  // ------------------------------------------------------------------
  // Importar un paquete
  // ------------------------------------------------------------------
  function progress(frac, text) {
    $("#nm-prog-bar").style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + "%";
    if (text != null) $("#nm-prog-txt").textContent = text;
  }

  async function importPackage(file) {
    closeSheet();
    showScreen("import");
    progress(0, "Leyendo el paquete…");
    try {
      const entries = await zipEntries(file);
      const manEntry = entries.find((e) => e.name === "paquete.json");
      if (!manEntry) throw new Error("Este .zip no es un paquete de NeuroMetrics (falta paquete.json).");
      const manifest = JSON.parse(await (await entryBlob(file, manEntry)).text());
      if (!manifest || !Array.isArray(manifest.sessions)) throw new Error("paquete.json no es válido.");
      if ((manifest.format || 1) > FORMAT) throw new Error("El paquete es de una versión más nueva del exportador: actualiza el visor (abre la app con internet).");

      const stored = (await get("meta", "videos")) || {};
      const sesEntries = entries.filter((e) => e.name.startsWith("sesiones/") && e.name.endsWith(".json"));
      const vidEntries = entries.filter((e) => e.name.startsWith("videos/") && e.size > 0);
      const total = sesEntries.reduce((a, e) => a + e.comp, 0) + vidEntries.reduce((a, e) => a + e.comp, 0) || 1;
      let done = 0;

      for (let i = 0; i < sesEntries.length; i++) {
        const e = sesEntries[i];
        progress(done / total, `Sesión ${i + 1} de ${sesEntries.length}…`);
        const blob = await entryBlob(file, e, "application/json");
        await put("files", e.name, blob);
        done += e.comp;
      }
      for (let i = 0; i < vidEntries.length; i++) {
        const e = vidEntries[i];
        const name = e.name.slice("videos/".length);
        if (stored[name] === e.size && (await videoComplete(name))) {
          done += e.comp;
          progress(done / total, `Vídeo ${name}: ya estaba en la tablet.`);
          continue;
        }
        await storeVideo(file, e, name, (f) => progress((done + f * e.comp) / total,
          `Guardando el vídeo ${name}: ${Math.round(f * 100)} % de ${fmtSize(e.size)}…`));
        stored[name] = e.size;
        if (S.urls[name]) { URL.revokeObjectURL(S.urls[name]); delete S.urls[name]; }
        done += e.comp;
      }
      // Sesiones que ya no están en el paquete: fuera (los vídeos se conservan)
      const keep = new Set(manifest.sessions.map((s) => "sesiones/" + s.id + ".json"));
      for (const k of await keys("files")) if (String(k).startsWith("sesiones/") && !keep.has(k)) await del("files", k);
      manifest.importedAt = new Date().toISOString();
      await put("meta", "videos", stored);
      await put("meta", "manifest", manifest);
      S.manifest = manifest; S.videos = stored; S.videoChoice = {};
      progress(1, "Paquete importado.");
      const missing = (manifest.videos || []).filter((v) => !stored[v.name]).map((v) => v.name);
      const keepSession = manifest.sessions.some((s) => s.id === S.sessionId) ? S.sessionId : manifest.sessions[0] && manifest.sessions[0].id;
      await openSession(keepSession);
      toast(`Paquete importado: ${manifest.sessions.length} sesión(es)` +
            (missing.length ? `. Faltan en la tablet los vídeos: ${missing.join(", ")}.` : "."), 6000);
    } catch (err) {
      console.error(err);
      showScreen(S.manifest ? null : "welcome");
      toast("No se pudo importar: " + (err && err.message ? err.message : err), 8000);
    }
  }

  // ------------------------------------------------------------------
  // Pintar una sesión
  // ------------------------------------------------------------------
  // Vídeos: se COPIAN a la tablet en trozos de 16 MB (un Blob sacado del .zip seguiría apuntando al
  // fichero y, al borrar el .zip de Descargas, el vídeo dejaría de verse). Al abrir, los trozos se unen
  // en un solo Blob sin volver a copiarlos.
  const CHUNK = 16 * 1024 * 1024;
  const videoType = (name) => (/\.webm$/i.test(name) ? "video/webm" : "video/mp4");
  async function storeVideo(file, en, name, onProgress) {
    if (en.method !== 0) throw new Error("El vídeo " + name + " va comprimido en el .zip: vuelve a exportar el paquete.");
    const old = await get("files", "videos/" + name);
    const n = Math.max(1, Math.ceil(en.size / CHUNK));
    await put("files", "videos/" + name, { chunks: 0, size: en.size, type: videoType(name) });   // incompleto hasta el final
    for (let k = 0; k < n; k++) {
      const a = en.data + k * CHUNK, b = Math.min(en.data + en.size, a + CHUNK);
      const buf = await file.slice(a, b).arrayBuffer();           // copia real en memoria (16 MB como mucho)
      await put("files", `videos/${name}#${k}`, new Blob([buf], { type: "application/octet-stream" }));
      if (onProgress) onProgress((k + 1) / n);
    }
    const oldN = old && typeof old === "object" && !(old instanceof Blob) ? old.chunks || 0 : 0;
    for (let k = n; k < oldN; k++) await del("files", `videos/${name}#${k}`);
    await put("files", "videos/" + name, { chunks: n, size: en.size, type: videoType(name) });
  }
  async function videoComplete(name) {
    const m = await get("files", "videos/" + name);
    return !!(m && (m instanceof Blob || m.chunks > 0));
  }
  async function videoUrl(name) {
    if (!name) return "";
    if (S.urls[name]) return S.urls[name];
    const m = await get("files", "videos/" + name);
    if (!m) return "";
    let blob = m instanceof Blob ? m : null;
    if (!blob && m.chunks > 0) {
      const parts = [];
      for (let k = 0; k < m.chunks; k++) {
        const c = await get("files", `videos/${name}#${k}`);
        if (!c) return "";
        parts.push(c);
      }
      blob = new Blob(parts, { type: m.type || videoType(name) });
    }
    if (!blob) return "";
    S.urls[name] = URL.createObjectURL(blob);
    return S.urls[name];
  }

  async function openSession(id) {
    if (!S.manifest || !S.manifest.sessions.length) { showScreen("welcome"); return; }
    const info = S.manifest.sessions.find((s) => s.id === id) || S.manifest.sessions[0];
    $("#nm-loading").hidden = false;
    try {
      const blob = await get("files", "sesiones/" + info.id + ".json");
      if (!blob) throw new Error("La sesión no está en la tablet: vuelve a importar el paquete.");
      const doc = JSON.parse(await blob.text());
      S.doc = doc; S.sessionId = info.id;
      put("meta", "lastSession", info.id).catch(() => {});

      // Vídeo: el del paquete o el que se haya elegido en el visor
      let html = doc.html;
      const chosen = Object.prototype.hasOwnProperty.call(S.videoChoice, info.id) ? S.videoChoice[info.id] : doc.video;
      const names = new Set();
      html.replace(/__NMVIDEO__\/([^"'&<>]+?\.(?:mp4|webm|mov|mkv|avi|m4v))/gi, (m, n) => { names.add(n); return m; });
      let missing = null;
      for (const n of names) {
        const want = doc.video && n === doc.video ? chosen : n;
        const url = await videoUrl(want);
        if (!url) missing = want;
        html = html.split(VIDEO_TOKEN + n).join(url || "about:blank#sin-video");
      }

      const root = $("#nm-root");
      root.innerHTML =
        '<div class="stApp" data-testid="stApp"><div class="stAppViewContainer" data-testid="stAppViewContainer">' +
        '<section class="stMain" data-testid="stMain"><div class="block-container stMainBlockContainer" data-testid="stMainBlockContainer">' +
        html + "</div></section></div></div>";
      document.title = "NeuroMetrics · " + (info.label || info.file);
      showScreen(null);
      setupTopbar(doc, info, chosen);
      selectTab(firstTabs(), S.tab, false);
      setupPlots(doc);
      if (missing) toast(`El vídeo «${missing}» no está en la tablet: importa un paquete con vídeos.`, 6500);
    } catch (err) {
      console.error(err);
      toast(String(err && err.message ? err.message : err), 7000);
      if (!S.doc) showScreen("welcome");
    } finally {
      $("#nm-loading").hidden = true;
    }
  }

  // ---- barra superior: selectores de sesión y de vídeo, botón «Paquete» ----
  function nativeSelect(widgetEl, options, value, onChange) {
    const box = $(".nm-select-box", widgetEl);
    if (!box) return;
    const sel = document.createElement("select");
    sel.className = "nm-native";
    sel.setAttribute("aria-label", widgetEl.getAttribute("data-nm-label") || "");
    options.forEach(([v, label]) => { const o = document.createElement("option"); o.value = v; o.textContent = label; sel.appendChild(o); });
    sel.value = value;
    const valEl = $(".nm-select-value", box);
    const paint = () => { const o = sel.options[sel.selectedIndex]; if (valEl && o) valEl.textContent = o.textContent; };
    paint();
    sel.addEventListener("change", () => { paint(); onChange(sel.value); });
    box.appendChild(sel);
    widgetEl.classList.remove("nm-static-widget");
  }

  function setupTopbar(doc, info, chosenVideo) {
    const sesEl = $('[data-nm-widget="selectbox"][data-nm-label="Sesión"]');
    if (sesEl) {
      nativeSelect(sesEl, S.manifest.sessions.map((s) => [s.id, s.label || s.file]), info.id, (v) => openSession(v));
    }
    const vidEl = $('[data-nm-widget="selectbox"][data-nm-label="Vídeo"]');
    if (vidEl) {
      if (doc.video) {
        const names = Object.keys(S.videos).sort((a, b) => a.localeCompare(b, "es"));
        if (!names.includes(doc.video)) names.unshift(doc.video);
        nativeSelect(vidEl, names.map((n) => [n, n + (S.videos[n] ? " · " + fmtSize(S.videos[n]) : " · no está en la tablet")]),
          chosenVideo || doc.video, (v) => { S.videoChoice[info.id] = v; openSession(info.id); });
      } else {
        vidEl.title = "Esta sesión se exportó sin vídeo (elígelo en el PC y vuelve a exportar).";
      }
    }
    $$('[data-nm-widget="popover"]').forEach((p) => {
      const b = $("button", p);
      if (!b) return;
      b.textContent = "Paquete";
      b.title = "Paquete de sesiones: importar uno nuevo, ver qué hay en la tablet";
      b.addEventListener("click", openSheet);
    });
  }

  // ---- pestañas (st.tabs): las pulsa el control de la barra o la portada ----
  function firstTabs() { return $('#nm-root [data-testid="stTabs"]'); }
  function tabParts(host) {
    const list = host && host.querySelector(':scope > [role="tablist"]');
    return { tabs: list ? $$(':scope > [role="tab"]', list) : [], panels: host ? $$(':scope > [role="tabpanel"]', host) : [] };
  }
  function selectTab(host, i, notify) {
    if (!host) return;
    const { tabs, panels } = tabParts(host);
    if (!tabs.length) return;
    i = Math.max(0, Math.min(tabs.length - 1, i | 0));
    tabs.forEach((t, k) => { t.setAttribute("aria-selected", k === i ? "true" : "false"); t.tabIndex = k === i ? 0 : -1; });
    panels.forEach((p, k) => { p.hidden = k !== i; });
    if (host === firstTabs()) { S.tab = i; put("meta", "lastTab", i).catch(() => {}); }
    if (notify !== false) {
      [60, 400].forEach((ms) => setTimeout(() => window.dispatchEvent(new Event("resize")), ms));
    }
  }
  document.addEventListener("click", (ev) => {
    const tab = ev.target.closest && ev.target.closest('[data-testid="stTabs"] [role="tab"]');
    if (!tab) return;
    const host = tab.closest('[data-testid="stTabs"]');
    const { tabs } = tabParts(host);
    const i = tabs.indexOf(tab);
    if (i >= 0) { ev.preventDefault(); selectTab(host, i); }
  });

  // ---- gráficas Plotly: se dibujan al hacerse visibles ----
  let plotIO = null;
  function setupPlots(doc) {
    if (plotIO) plotIO.disconnect();
    const figs = {};
    (doc.figs || []).forEach((f) => { figs[f.id] = f; });
    const els = $$("#nm-root .nm-plotly");
    els.forEach((el) => {
      if (!figs[el.dataset.nmFig]) {
        el.classList.add("nm-nofig");
        el.textContent = "Gráfica no disponible en el paquete";
      }
    });
    if (!window.Plotly) return;
    plotIO = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const el = e.target, f = figs[el.dataset.nmFig];
        plotIO.unobserve(el);
        if (!f) return;
        try {
          const fig = JSON.parse(f.fig);
          const layout = Object.assign({}, fig.layout || {}, { autosize: true });
          delete layout.width;
          const cfg = Object.assign({ displaylogo: false }, f.config || {}, { responsive: true });
          el.style.height = (layout.height ? layout.height : 450) + "px";
          window.Plotly.newPlot(el, fig.data || [], layout, cfg);
        } catch (err) { console.error(err); el.classList.add("nm-nofig"); el.textContent = "No se pudo dibujar la gráfica"; }
      });
    }, { rootMargin: "200px 0px" });
    els.forEach((el) => { if (figs[el.dataset.nmFig]) plotIO.observe(el); });
  }

  // ------------------------------------------------------------------
  // Pantallas del visor: bienvenida, importación, panel «Paquete»
  // ------------------------------------------------------------------
  function showScreen(which) {
    $("#nm-welcome").hidden = which !== "welcome";
    $("#nm-import").hidden = which !== "import";
  }
  function pickFile() { const inp = $("#nm-file"); inp.value = ""; inp.click(); }

  async function openSheet() {
    const m = S.manifest;
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted().catch(() => false) : false;
    const vids = Object.keys(S.videos).sort();
    const wanted = new Set(((m && m.videos) || []).map((v) => v.name));
    (m ? m.sessions : []).forEach((s) => { if (s.video) wanted.add(s.video); });
    const allV = Array.from(new Set([...wanted, ...vids])).sort((a, b) => a.localeCompare(b, "es"));
    $("#nm-sheet-body").innerHTML = m ? `
      <div class="nm-facts">
        <div><b>${m.sessions.length}</b><span>sesiones en la tablet</span></div>
        <div><b>${vids.length}</b><span>vídeos guardados</span></div>
        <div><b>${esc(fmtDate(m.created))}</b><span>exportado en el PC</span></div>
        <div><b>${esc(fmtDate(m.importedAt))}</b><span>importado en la tablet</span></div>
        <div><b>${est ? esc(fmtSize(est.usage)) : "—"}</b><span>ocupa en la tablet${persisted ? " (protegido)" : ""}</span></div>
        <div><b>${est ? esc(fmtSize(est.quota)) : "—"}</b><span>espacio disponible para la app</span></div>
      </div>
      <ul class="nm-list">${allV.map((n) => `<li><span>${esc(n)}</span><span class="${S.videos[n] ? "nm-ok" : "nm-miss"}">${S.videos[n] ? esc(fmtSize(S.videos[n])) : "falta"}</span></li>`).join("") || "<li><span>Sin vídeos</span><span></span></li>"}</ul>`
      : "<p>Todavía no hay ningún paquete en la tablet.</p>";
    $("#nm-sheet-ver").textContent = "Visor " + VIEWER_VERSION + (m ? " · paquete de " + esc(m.studies_root || "") : "");
    $("#nm-sheet").hidden = false;
  }
  function closeSheet() { $("#nm-sheet").hidden = true; }

  async function wipe() {
    if (!confirm("¿Borrar de la tablet todas las sesiones y los vídeos? No se puede deshacer (los originales siguen en el PC).")) return;
    closeSheet();
    Object.values(S.urls).forEach((u) => URL.revokeObjectURL(u));
    S.urls = {}; S.manifest = null; S.videos = {}; S.doc = null; S.sessionId = null;
    await clear("files"); await clear("meta");
    $("#nm-root").innerHTML = "";
    showScreen("welcome");
    toast("Datos borrados de la tablet.");
  }

  // ------------------------------------------------------------------
  // Arranque
  // ------------------------------------------------------------------
  async function boot() {
    $("#nm-file").addEventListener("change", (e) => { const f = e.target.files && e.target.files[0]; if (f) importPackage(f); });
    $$("[data-nm-pick]").forEach((b) => b.addEventListener("click", pickFile));
    $("#nm-sheet-close").addEventListener("click", closeSheet);
    $("#nm-sheet").addEventListener("click", (e) => { if (e.target.id === "nm-sheet") closeSheet(); });
    $("#nm-wipe").addEventListener("click", wipe);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });

    if ("serviceWorker" in navigator && window.isSecureContext) {
      navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Sin modo offline:", e));
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

    try {
      S.manifest = (await get("meta", "manifest")) || null;
      S.videos = (await get("meta", "videos")) || {};
      S.tab = (await get("meta", "lastTab")) || 0;
      const last = await get("meta", "lastSession");
      if (S.manifest && S.manifest.sessions && S.manifest.sessions.length) await openSession(last);
      else showScreen("welcome");
    } catch (err) {
      console.error(err);
      showScreen("welcome");
      toast("No se pudo leer el almacén de la tablet: " + (err && err.message ? err.message : err), 8000);
    }
  }
  window.__nmViewer = { importPackage, openSession, selectTab: (i) => selectTab(firstTabs(), i), state: S };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
