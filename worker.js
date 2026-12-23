/*
 * altyazVI - Web Worker
 * Veriyi indirir/önbelleğe alır, ayrıştırır, Matcher nesnelerini kurar ve
 * ana sayfadan gelen sorguları eşleştirir.
 */
importScripts('matcher.js');

const RAW_URL = 'https://raw.githubusercontent.com/psviethoa/gta6-text-lang/refs/heads/main/en-US.tsv';
const CACHE_NAME = 'altyazi-data-v5';
const PREFIX = { core: 'c', story: 's', minigame: 'm' };

let ds = { story: null, core: null };
let follow = null;            // { which: 'story'|'core', row, at } takip modu
let consumedUtt = -1;         // eşleşme üretmiş son SR sonuç indeksi
let consumedSession = -1;     // consumedUtt'in ait olduğu SR oturumu
let mode = 'packaged';        // 'packaged' | 'raw'
let coreUrl = 'data/core.tsv';
let useCore = false;
let prefetchCount = 12;
let loadId = 0;
let coreLoading = null;

let cachePromise = null;
function getCache() {
  if (!cachePromise) {
    cachePromise = (typeof caches !== 'undefined' ? caches.open(CACHE_NAME) : Promise.reject())
      .catch(function () { return null; });
  }
  return cachePromise;
}

function say(msg) { postMessage({ type: 'status', msg: msg }); }

function fail(scope, err) {
  postMessage({ type: 'error', scope: scope, message: (err && err.message) || String(err) });
}

async function fetchText(url, label) {
  const cache = await getCache();
  if (cache) {
    try {
      const hit = await cache.match(url);
      if (hit) {
        say(label + ' (önbellekten okunuyor)…');
        return await hit.text();
      }
    } catch (e) { /* önbellek yoksa normal indir */ }
  }
  say(label + ' indiriliyor…');
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' — ' + url);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts = [];
  let size = 0, lastPost = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    parts.push(step.value);
    size += step.value.length;
    if (size - lastPost > 400000) {
      lastPost = size;
      say(label + ' indiriliyor: ' + (size / 1e6).toFixed(1) + ' MB' + (total ? ' / ' + (total / 1e6).toFixed(1) + ' MB' : ''));
    }
  }
  const blob = new Blob(parts, { type: 'text/plain; charset=utf-8' });
  if (cache) { try { await cache.put(url, new Response(blob, { headers: { 'content-type': 'text/plain; charset=utf-8' } })); } catch (e) { /* kota */ } }
  return await blob.text();
}

// Hızlı paket dosyası: her satır  <tablo>\t<metin>  (tablo: s0842, c0000, m0001)
function parseCompact(text) {
  const story = new Matcher(), core = new Matcher();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const k = line.indexOf('\t');
    if (k < 1) continue;
    const key = line.slice(0, k);
    const body = line.slice(k + 1);
    if (key.charCodeAt(0) === 99) core.add(key, body); // 'c'
    else story.add(key, body);
  }
  return { story: story, core: core };
}

// ---- Ham TSV (RFC 4180) ayrıştırma ----
function parseQuotedLine(line) {
  const cols = [];
  let i = 0, n = line.length;
  for (;;) {
    let field = '';
    if (line.charCodeAt(i) === 34) { // tırnakla başlayan alan
      i++;
      for (;;) {
        if (i >= n) break;
        const c = line.charCodeAt(i);
        if (c === 34) {
          if (line.charCodeAt(i + 1) === 34) { field += '"'; i += 2; continue; }
          i++; break;
        }
        field += line[i++];
      }
      // kapanış tırnağından sonra sekme veya satır sonu gelmeli
      if (line.charCodeAt(i) === 9) i++;
    } else {
      const tab = line.indexOf('\t', i);
      if (tab < 0) { field = line.slice(i); i = n; }
      else { field = line.slice(i, tab); i = tab + 1; }
    }
    cols.push(field);
    if (i >= n) break;
  }
  return cols;
}

function unescapeField(s) {
  if (s.indexOf('\\') < 0) return s;
  return s.replace(/\\([ntr\\])/g, function (m, c) {
    return c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : '\\';
  });
}

function splitTSVLine(line) {
  return line.indexOf('"') >= 0 ? parseQuotedLine(line) : line.split('\t');
}

function parseRawTSV(text) {
  const story = new Matcher(), core = new Matcher();
  const lines = text.split('\n');
  let colGroup = 1, colTable = 2, colCat = 5, colText = 6, headerSeen = false;
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    if (!line) continue;
    if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
    const c = splitTSVLine(line);
    if (!headerSeen) {
      headerSeen = true;
      const ig = c.indexOf('group'), it = c.indexOf('table'), ic = c.indexOf('category'), ix = c.indexOf('text');
      if (ig >= 0 && it >= 0 && ic >= 0 && ix >= 0) {
        colGroup = ig; colTable = it; colCat = ic; colText = ix;
        continue; // başlık satırı
      }
    }
    if (c.length <= colText || c[colCat] !== 'dialogue') continue;
    const prefix = PREFIX[c[colGroup]];
    if (!prefix) continue;
    const body = unescapeField(c[colText]);
    if (!body.trim()) continue;
    const key = prefix + c[colTable];
    if (prefix === 'c') core.add(key, body);
    else story.add(key, body);
  }
  return { story: story, core: core };
}

async function loadPackaged(m) {
  const id = ++loadId;
  const t0 = Date.now();
  mode = 'packaged';
  coreUrl = m.coreUrl || 'data/core.tsv';
  useCore = !!m.all;
  if (typeof m.prefetch === 'number') prefetchCount = m.prefetch;
  ds = { story: null, core: null };
  follow = null;
  consumedUtt = -1; consumedSession = -1;
  coreLoading = null;
  try {
    const text = await fetchText(m.storyUrl, 'Altyazı verisi');
    if (id !== loadId) return;
    say('Dizin hazırlanıyor…');
    const parsed = parseCompact(text);
    ds.story = parsed.story.build();
    let coreCount = 0, coreLoaded = false;
    if (useCore && coreUrl) {
      try {
        const ctext = await fetchText(coreUrl, 'Ortam diyalogları');
        if (id !== loadId) return;
        say('Ortam dizini hazırlanıyor…');
        ds.core = parseCompact(ctext).core.build();
        coreCount = ds.core.N; coreLoaded = true;
      } catch (e) {
        // Ortam verisi yoksa hızlı sürüm yine de çalışsın
        useCore = false;
        if (id === loadId) fail('core', e);
      }
    }
    if (id !== loadId) return;
    postMessage({
      type: 'ready', source: 'packaged',
      counts: { story: ds.story.N, core: coreCount, coreLoaded: coreLoaded },
      ms: Date.now() - t0
    });
  } catch (e) {
    if (id === loadId) fail('packaged', e);
  }
}

async function loadRaw(m) {
  const id = ++loadId;
  const t0 = Date.now();
  mode = 'raw';
  useCore = !!m.all;
  if (typeof m.prefetch === 'number') prefetchCount = m.prefetch;
  ds = { story: null, core: null };
  follow = null;
  consumedUtt = -1; consumedSession = -1;
  coreLoading = null;
  try {
    let text;
    if (m.file) {
      say('Dosya okunuyor…');
      text = await m.file.text();
    } else {
      text = await fetchText(m.url, 'TSV');
    }
    if (id !== loadId) return;
    say('TSV ayrıştırılıyor…');
    const parsed = parseRawTSV(text);
    if (id !== loadId) return;
    say('Dizin hazırlanıyor…');
    ds.story = parsed.story.build();
    ds.core = parsed.core.build();
    if (id !== loadId) return;
    useCore = !!m.all; // kullanıcı bu sırada değiştirdiyse config mesajı günceller
    postMessage({
      type: 'ready', source: 'raw',
      counts: { story: ds.story.N, core: ds.core.N, coreLoaded: true },
      ms: Date.now() - t0
    });
  } catch (e) {
    if (id === loadId) fail('raw', e);
  }
}

async function loadCorePackaged() {
  if (!ds.story || ds.core || mode !== 'packaged' || !coreUrl) return;
  if (coreLoading) return coreLoading;
  const storyRef = ds.story;
  coreLoading = (async function () {
    try {
      say('Ortam diyalogları indiriliyor…');
      const text = await fetchText(coreUrl, 'Ortam diyalogları');
      if (ds.story !== storyRef) return; // bu sırada başka veri yüklendi
      say('Ortam dizini hazırlanıyor…');
      ds.core = parseCompact(text).core.build();
      postMessage({
        type: 'ready', source: 'packaged', partial: 'core',
        counts: { story: ds.story.N, core: ds.core.N, coreLoaded: true },
        ms: 0
      });
    } catch (e) {
      if (ds.story === storyRef) {
        useCore = false;
        fail('core', e);
      }
    } finally {
      coreLoading = null;
    }
  })();
  return coreLoading;
}

function applyConfig(m) {
  if (typeof m.prefetch === 'number') prefetchCount = Math.max(0, Math.min(40, m.prefetch | 0));
  if (m.all === false) useCore = false;
  if (m.all === true) {
    useCore = true;
    if (ds.story && !ds.core) {
      if (mode === 'packaged') loadCorePackaged();
      else useCore = false; // ham TSV'de core zaten kurulmuş olmalı
    }
  }
}

function globalFind(cur, query, now) {
  const a = cur.story ? cur.story.find(query, now) : null;
  const b = (useCore && cur.core) ? cur.core.find(query, now) : null;
  if (a && b) return b.score > a.score ? { hit: b, which: 'core' } : { hit: a, which: 'story' };
  if (a) return { hit: a, which: 'story' };
  if (b) return { hit: b, which: 'core' };
  return null;
}

function postResult(m, hit, which, matcher, now) {
  matcher.commit(hit, now);
  const next = prefetchCount > 0
    ? matcher.nextRows(hit.row, prefetchCount).map(function (x) { return x.text; })
    : [];
  postMessage({
    type: 'hit', seq: m.seq, kind: m.kind || 'mic',
    hit: {
      ds: which, row: hit.row, table: hit.table, tableName: hit.tableName, text: hit.text,
      score: +hit.score.toFixed(3), base: +hit.base.toFixed(3),
      coverage: +hit.coverage.toFixed(3), precision: +hit.precision.toFixed(3),
      seqOffset: hit.seq, next: next, follow: !!hit.follow
    }
  });
}

function postNoHit(m, followed) {
  postMessage({
    type: 'hit', seq: m.seq, kind: m.kind || 'mic', hit: null,
    followed: !!followed
  });
}

function doSearch(m) {
  const cur = ds;
  const now = Date.now();
  const kind = m.kind || 'mic';
  if (follow && !cur[follow.which]) follow = null;

  // SR oturumlarındaki sonuç indeksleri 0'dan başlar. Aynı oturumda eşleşme
  // üretmiş bir sonucun kalan/final yankısı gelirse hiçbir şeyi değiştirme.
  let utt = -1;
  if (kind === 'mic') {
    utt = typeof m.utt === 'number' ? m.utt : -1;
    const sess = typeof m.session === 'number' ? m.session : 0;
    if (sess !== consumedSession) { consumedSession = sess; consumedUtt = -1; }
    if (utt >= 0 && utt <= consumedUtt) { postNoHit(m, true); return; }
  }

  // Bir satır bulunduktan sonra sahne takibi: global arama yapmadan sıradaki
  // satırları bekle; duyulan başlangıç eşleşince tam satıra geç.
  if (kind === 'mic' && follow) {
    if (now - follow.at <= Matcher.FOLLOW_TTL) {
      const fm = cur[follow.which];
      let fr = null;
      try { fr = fm.followStep(m.q, now, follow.row); }
      catch (e) { fr = null; }

      if (fr && fr.status === 'advance') {
        follow = { which: follow.which, row: fr.hit.row, at: now };
        if (utt >= 0) consumedUtt = utt;
        postResult(m, fr.hit, follow.which, fm, now);
        return;
      }
      if (fr && fr.status === 'ignore') {
        postNoHit(m, true);
        return;
      }
      if (fr && fr.status === 'no_match') {
        // Sahne değişmiş olabilir: yeterince uzun bir cümle global olarak
        // yüksek güvenle eşleşiyorsa takipten çık.
        const qt = Matcher.tokens(m.q);
        let g = null;
        if (qt.length >= 3) {
          g = globalFind(cur, m.q, now);
          if (g && !(g.hit.base >= 0.82 || (qt.length >= 5 && g.hit.base >= 0.72))) g = null;
        }
        if (!g) { postNoHit(m, true); return; }
        follow = { which: g.which, row: g.hit.row, at: now };
        if (utt >= 0) consumedUtt = utt;
        postResult(m, g.hit, g.which, cur[g.which], now);
        return;
      }
      // 'clear' (tablo bitti) veya beklenmeyen durum: global aramaya düş
      follow = null;
    } else {
      follow = null;
    }
  }

  const g = globalFind(cur, m.q, now);
  if (!g) { postNoHit(m, false); return; }
  if (kind === 'mic') {
    follow = { which: g.which, row: g.hit.row, at: now };
    if (utt >= 0) consumedUtt = utt;
  }
  postResult(m, g.hit, g.which, cur[g.which], now);
}

self.onmessage = function (ev) {
  const m = ev.data || {};
  switch (m.type) {
    case 'loadPackaged': loadPackaged(m); break;
    case 'loadRaw': loadRaw(m); break;
    case 'config': applyConfig(m); break;
    case 'resetFollow': follow = null; consumedUtt = -1; consumedSession = -1; break;
    case 'search':
      if (!ds.story) postMessage({ type: 'hit', seq: m.seq, kind: m.kind || 'mic', hit: null, notReady: true });
      else doSearch(m);
      break;
    default: break;
  }
};
