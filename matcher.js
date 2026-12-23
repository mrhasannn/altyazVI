/*
 * altyazVI - eşleştirme çekirdeği
 * Hem Web Worker içinde (importScripts) hem Node testlerinde (require) çalışır.
 *
 * Satırları normalize eder, kelime ters indeksi kurar, konuşma tanımadan gelen
 * hatalı/eksik metinlerle bulanık eşleştirme yapar ve sahne içinde sıralı
 * bağlamı (bir sonraki diyalog satırı) ödüllendirir.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Matcher = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // İçerik taşımayan, eşleşme kalitesini şişiren yaygın kelimeler.
  const STOP = new Set((
    'a an the and or but if of to in on at for with from by is am are was were be been being ' +
    'do does did doing have has had having i you he she it we they me him her us them my your ' +
    'his its our their this that these those what which who whom whose will would can could ' +
    'should shall may might must not no nor so as up out about into over after before then ' +
    'than too very just also only own same such off down again further once here there when ' +
    'where why how all any both each few more most other some s t re ve ll d m o y im ive id ' +
    'ill youre youve youd youll hes shes its were theyre theyve theyd theyll whats thats whos ' +
    'lets gotta gonna wanna kinda sorta yeah yeh yep nope ok okay oh ah uh um hmm hey hi hello yo'
  ).split(/\s+/));

  const MAX_DF = 8000;        // bundan sık kelimeler indekste aranmaz
  const FUZZY_DF = 600;       // nadir kelimelerde yazım hatası toleransı
  const SEQ_WINDOW = 32;      // eşleşmeden sonra sırayla bakılacak satır sayısı
  const SEQ_TTL = 60000;      // sahne bağlamının geçerlilik süresi (ms)
  const REPEAT_TTL = 60000;   // aynı satırın tekrar gösterilmemesi için (ms)
  const GLOBAL_MIN = 0.58;    // global eşleşme için taban puan eşiği
  const SEQ_MIN = 0.5;        // sıradaki satır için taban puan eşiği
  const CONTENT_IDF_SINGLE = 7; // tek içerik kelimeli global eşleşme için nadirlik

  const RE_TAG = /~[^~]*~/g;
  const RE_HTML = /<[^>]*>/g;
  const RE_APOS = /[\u2018\u2019\u02bc\u0060\u00b4]/g;
  const RE_DIACRITICS = /[\u0300-\u036f]/g;
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

  function cleanText(raw) {
    let s = String(raw == null ? '' : raw);
    s = s.replace(RE_TAG, ' ').replace(RE_HTML, ' ');
    s = s.replace(/&(#?\w+);/g, function (m, name) {
      const v = ENTITIES[name.toLowerCase()];
      return v === undefined ? m : v;
    });
    return s.replace(/\s+/g, ' ').trim();
  }

  // Metni karşılaştırılabilir kelimelere ayırır.
  // Aksanlar sadeleşir, kesme işaretleri atılır (don't -> dont, y'know -> yknow).
  function tokens(s) {
    if (s == null) return [];
    s = String(s);
    if (s.normalize) s = s.normalize('NFD').replace(RE_DIACRITICS, '');
    s = s.toLowerCase().replace(RE_APOS, "'");
    s = s.replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ');
    s = s.trim();
    return s ? s.split(' ') : [];
  }

  function uniq(arr) {
    const seen = new Set(), out = [];
    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      if (!seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }

  // Damerau-Levenshtein (komşu harf yer değiştirmesi 1 sayılır), üst sınır kontrollü.
  function editDistance(a, b, max) {
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    if (a === b) return 0;
    const prev2 = new Int16Array(lb + 1), prev = new Int16Array(lb + 1), cur = new Int16Array(lb + 1);
    for (let j = 0; j <= lb; j++) prev[j] = j;
    for (let i = 1; i <= la; i++) {
      cur[0] = i;
      let rowMin = cur[0];
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= lb; j++) {
        const cb = b.charCodeAt(j - 1);
        const cost = ca === cb ? 0 : 1;
        let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
          const tr = prev2[j - 2] + 1;
          if (tr < v) v = tr;
        }
        cur[j] = v;
        if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      prev2.set(prev); prev.set(cur);
    }
    return prev[lb];
  }

  function Matcher() {
    this.texts = [];
    this.rowTable = [];
    this.tableKeys = [];
    this._tableId = new Map();
    this.postings = null;
    this.N = 0;
    this._vocab = null;
    // sıralı sahne bağlamı
    this.lastRow = -1;
    this.lastAt = 0;
    this.shown = new Map();        // row -> gösterim zamanı
    this.recentTables = new Map(); // tableId -> son görülme
  }

  Matcher.prototype.add = function (tableKey, rawText) {
    const display = cleanText(rawText);
    if (!/[a-z0-9]/i.test(display)) return;
    let tid = this._tableId.get(tableKey);
    if (tid === undefined) {
      tid = this.tableKeys.length;
      this.tableKeys.push(tableKey);
      this._tableId.set(tableKey, tid);
    }
    this.texts.push(display);
    this.rowTable.push(tid);
  };

  Matcher.prototype.build = function () {
    if (this.postings) return this;
    this.N = this.texts.length;
    this.rowTable = Int32Array.from(this.rowTable);
    const postings = new Map();
    for (let i = 0; i < this.N; i++) {
      const ts = uniq(tokens(this.texts[i]));
      for (let k = 0; k < ts.length; k++) {
        const t = ts[k];
        const a = postings.get(t);
        if (a === undefined) postings.set(t, [i]);
        else a.push(i);
      }
    }
    // Büyük listeleri tipli diziye çevir (bellek tasarrufu).
    for (const [t, a] of postings) {
      if (a.length >= 64) postings.set(t, Int32Array.from(a));
    }
    this.postings = postings;
    this._vocab = null;
    return this;
  };

  Matcher.prototype.idf = function (tok) {
    const p = this.postings.get(tok);
    const df = p ? p.length : 0;
    return Math.log(1 + this.N / (1 + df));
  };

  Matcher.prototype.tableName = function (key) {
    // s0842 -> story/0842, c0000 -> core/0000, m0001 -> minigame/0001
    const map = { s: 'story', c: 'core', m: 'minigame' };
    const g = map[key.charAt(0)] || key.charAt(0);
    return g + '/' + key.slice(1);
  };

  Matcher.prototype._neighbors = function (tok, maxDist, limit) {
    if (!this._vocab) this._vocab = Array.from(this.postings.keys());
    const L = tok.length;
    const found = [];
    for (let i = 0; i < this._vocab.length; i++) {
      const v = this._vocab[i];
      if (v === tok) continue;
      if (Math.abs(v.length - L) > maxDist) continue;
      const d = editDistance(tok, v, maxDist);
      if (d <= maxDist) found.push({ tok: v, d: d, df: this.postings.get(v).length });
    }
    found.sort(function (a, b) { return a.d - b.d || a.df - b.df; });
    return found.slice(0, limit);
  };

  // Sorgu kelimelerini indeks terimlerine açar. Kelime sözlükte yoksa veya
  // nadir bir kelimeyse yazım yakınları düşük ağırlıkla eklenir.
  Matcher.prototype._expand = function (qTokens) {
    const seen = new Set();
    const terms = new Map(); // terim -> en yüksek ağırlık (satır puanlaması için tüm kelimeler)
    const search = [];      // global ters indeks adayları için {tok, w, idf, df}
    const commonTerms = []; // aday sıralamasını iyileştirmek için yaygın ama çok da uçuk olmayan kelimeler
    const fallbackTokens = [];
    let totalMass = 0;
    for (let i = 0; i < qTokens.length; i++) {
      const t = qTokens[i];
      if (seen.has(t)) continue;
      seen.add(t);
      const p = this.postings.get(t);
      const df = p ? p.length : 0;
      const cands = [];
      let mass = 0, hasExact = false;
      if (df > 0) {
        const idf = Math.log(1 + this.N / (1 + df));
        const c = { tok: t, w: 1, idf: idf, df: df };
        cands.push(c);
        mass = idf; // birebir eşleşme varsa kavram kütlesi odur
        hasExact = true;
        if (df <= MAX_DF) search.push(c);
        else {
          fallbackTokens.push(c);
          if (df <= 45000) commonTerms.push(c);
        }
      }
      // Sözlükte olmayan veya nadir kelimelerde yazım yakınları
      if (t.length >= 4 && (df === 0 || (df > 0 && df <= FUZZY_DF))) {
        const maxDist = df === 0 ? (t.length >= 8 ? 2 : 1) : (t.length >= 5 ? 2 : 1);
        const neigh = this._neighbors(t, maxDist, 3);
        for (let k = 0; k < neigh.length; k++) {
          const n = neigh[k];
          if (n.df > MAX_DF) continue;
          const w = n.d === 1 ? 0.72 : 0.52;
          const c = { tok: n.tok, w: w, idf: Math.log(1 + this.N / (1 + n.df)), df: n.df };
          cands.push(c);
          search.push(c);
          if (!hasExact && c.w * c.idf > mass) mass = c.w * c.idf;
        }
      }
      if (!cands.length) continue;
      for (let k = 0; k < cands.length; k++) {
        const c = cands[k];
        const old = terms.get(c.tok);
        if (old === undefined || old < c.w) terms.set(c.tok, c.w);
      }
      totalMass += mass;
    }
    // Hiç nadir kelime yoksa (ör. "What it do, what it do?") yaygın kelimelerin
    // en seyrek olanlarıyla aday toplanır; sıralı sahnede zaten pencere taranır.
    let seedTerms = search;
    if (!seedTerms.length && fallbackTokens.length) {
      seedTerms = fallbackTokens.filter(function (c) { return c.df <= 60000; });
      if (!seedTerms.length) {
        let min = fallbackTokens[0];
        for (let i = 1; i < fallbackTokens.length; i++) if (fallbackTokens[i].df < min.df) min = fallbackTokens[i];
        seedTerms = [min];
      }
      commonTerms.length = 0; // bunlar zaten seed olarak eklendi
    }
    return { terms: terms, seedTerms: seedTerms, commonTerms: commonTerms, totalMass: totalMass };
  };

  Matcher.prototype._isShown = function (row, now) {
    const t = this.shown.get(row);
    return t !== undefined && now - t < REPEAT_TTL;
  };

  Matcher.prototype._searchTokens = function (qTokens, now) {
    if (!this.N) return null;
    const exp = this._expand(qTokens);
    if (!exp.totalMass) return null;

    // Ters indeksten aday toplama
    const hits = new Map();
    for (const c of exp.seedTerms) {
      const p = this.postings.get(c.tok);
      // Bulanık (yazım yakını) adaylar sıralamada birebir eşleşmelerin önüne geçmesin.
      const w = c.w === 1 ? 1 : c.w * c.w;
      const v = w * c.idf;
      for (let k = 0; k < p.length; k++) {
        const r = p[k];
        hits.set(r, (hits.get(r) || 0) + v);
      }
    }
    // Yaygın sorgu kelimeleri yeni aday eklemez; yalnızca mevcut adayları
    // (hepsi o kelimeyi içeriyorsa) gerçekten içerenleri öne çıkarır.
    if (exp.commonTerms.length && hits.size && exp.seedTerms !== exp.commonTerms) {
      for (let ci = 0; ci < exp.commonTerms.length; ci++) {
        const c = exp.commonTerms[ci];
        const p = this.postings.get(c.tok);
        const v = c.w * c.idf;
        for (let k = 0; k < p.length; k++) {
          const r = p[k];
          const old = hits.get(r);
          if (old !== undefined) hits.set(r, old + v);
        }
      }
    }
    let ranked = Array.from(hits);
    ranked.sort(function (a, b) { return b[1] - a[1]; });
    const rows = new Set();
    // İlk 160 aday her zaman değerlendirilir. İlk 160'ın sonundaki puanla
    // eşit olan (berabere kalan) adaylar da değerlendirilir; aksi halde
    // "I dunno." / "That good?" gibi kısa satırlar sıralamada 160 dışında
    // kalıp bulunamıyordu. Çok büyük eşitlik gruplarına karşı üst sınır var.
    const BASE_LIMIT = 160;
    const MAX_EVAL = 3000;
    const cutoff = ranked.length > BASE_LIMIT ? ranked[BASE_LIMIT - 1][1] : -Infinity;
    let evaluated = 0;
    for (let i = 0; i < ranked.length; i++) {
      const w = ranked[i][1];
      if (evaluated >= BASE_LIMIT && w < cutoff) break;
      if (evaluated >= MAX_EVAL) break;
      const r = ranked[i][0];
      if (this._isShown(r, now)) continue;
      rows.add(r);
      evaluated++;
    }

    // Sıralı sahne penceresi (ters indeksten bağımsız)
    const seqInfo = new Map();
    const ctxFresh = this.lastRow >= 0 && now - this.lastAt <= SEQ_TTL;
    if (ctxFresh) {
      const base = this.lastRow, tid = this.rowTable[base];
      const end = Math.min(this.N - 1, base + SEQ_WINDOW);
      for (let j = base + 1; j <= end; j++) {
        if (this.rowTable[j] !== tid) break;
        if (this._isShown(j, now)) continue;
        rows.add(j);
        seqInfo.set(j, j - base);
      }
    }

    let best = null;
    for (const r of rows) {
      const ts = uniq(tokens(this.texts[r]));
      let matched = 0, rowMass = 0, matchedTokens = 0, distinctContent = 0, maxIdf = 0;
      for (let k = 0; k < ts.length; k++) {
        const t = ts[k];
        const idf = this.idf(t);
        rowMass += idf;
        const cw = exp.terms.get(t);
        if (cw !== undefined) {
          matched += cw * idf;
          matchedTokens++;
          if (!STOP.has(t)) {
            distinctContent++;
            if (idf > maxIdf) maxIdf = idf;
          }
        }
      }
      if (!matched) continue;
      const coverage = Math.min(1, matched / exp.totalMass);
      const precision = rowMass > 0 ? Math.min(1, matched / rowMass) : 0;
      const base = 0.62 * coverage + 0.38 * precision;

      const off = seqInfo.get(r) || 0;
      let eligible;
      if (off) {
        eligible = base >= SEQ_MIN;
      } else {
        eligible = base >= GLOBAL_MIN && (
          distinctContent >= 2 ||
          (distinctContent >= 1 && maxIdf >= CONTENT_IDF_SINGLE) ||
          (matchedTokens >= 3 && base >= 0.85) ||
          (matchedTokens >= 2 && base >= 0.98)
        );
      }
      if (!eligible) continue;

      let bonus = 0;
      if (off) bonus = 0.16 * Math.pow(0.94, off - 1);
      else if (ctxFresh) {
        const tid = this.rowTable[r];
        const seen = this.recentTables.get(tid);
        if (seen !== undefined && now - seen <= 120000) bonus = 0.03;
      }
      const score = base + bonus;
      if (!best || score > best.score ||
          (score === best.score && (base > best.base || (base === best.base && off && off < best.seq)))) {
        best = {
          row: r,
          score: score,
          base: base,
          coverage: coverage,
          precision: precision,
          seq: off,
          table: this.tableKeys[this.rowTable[r]]
        };
      }
    }
    return best;
  };

  // Ana arama. Metin, önceki cümlelerle birikmiş olabileceğinden önce tamamı
  // denenir; iyi bir eşleşme yoksa son kelimelere doğru daraltılır.
  Matcher.prototype.find = function (query, now) {
    now = now || Date.now();
    let toks = tokens(query);
    if (toks.length > 36) toks = toks.slice(-36);
    if (!toks.length) return null;

    let best = this._searchTokens(toks, now);
    if (best && best.base >= 0.8) return this._finish(best);
    if (toks.length > 5) {
      const sizes = [12, 8, 5];
      for (let i = 0; i < sizes.length; i++) {
        const k = Math.min(sizes[i], toks.length - 1);
        if (k < 1) continue;
        const b = this._searchTokens(toks.slice(-k), now);
        if (b && (!best || b.score > best.score + 0.02)) best = b;
      }
    }
    return best ? this._finish(best) : null;
  };

  Matcher.prototype._finish = function (b) {
    b.text = this.texts[b.row];
    b.tableName = this.tableName(b.table);
    return b;
  };

  // Seçilen satırı bağlama işle: sıradaki satırlar artık aday olur.
  Matcher.prototype.commit = function (hit, now) {
    now = now || Date.now();
    const r = hit.row;
    this.shown.set(r, now);
    this.lastRow = r;
    this.lastAt = now;
    this.recentTables.set(this.rowTable[r], now);
    if (this.shown.size > 64) {
      for (const [row, t] of this.shown) {
        if (now - t > REPEAT_TTL) this.shown.delete(row);
      }
    }
  };

  // Eşleşen satırdan sonra aynı tablodaki diyalog satırları (önçeviri için).
  Matcher.prototype.nextRows = function (row, count) {
    const out = [];
    if (row < 0 || row >= this.N) return out;
    const tid = this.rowTable[row];
    const end = Math.min(this.N - 1, row + count);
    for (let j = row + 1; j <= end; j++) {
      if (this.rowTable[j] !== tid) break;
      out.push({ row: j, table: this.tableKeys[tid], text: this.texts[j] });
    }
    return out;
  };

  // Satırın temizlenmiş metni (test/araçlar için)
  Matcher.prototype.get = function (row) {
    return row >= 0 && row < this.N ? this.texts[row] : null;
  };

  Matcher.cleanText = cleanText;
  Matcher.tokens = tokens;
  Matcher.editDistance = editDistance;
  return Matcher;
});
