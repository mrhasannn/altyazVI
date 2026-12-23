/*
 * altyazVI - eşleştirme çekirdeği
 * Hem Web Worker içinde (importScripts) hem Node testlerinde (require) çalışır.
 *
 * Tasarım:
 *  - TSV satırlarındaki ~sl:...~, ~n~, ~m~ gibi oyun etiketleri ayrı altyazı
 *    parçalarına (cue) bölünür; her parça tek bir senaryo satırıdır.
 *  - Sorgu, senaryo satırının başına (veya ASR birkaç kelimeyi yutmuşsa
 *    yakınına) sıralı hizalama ile oturtulur. Kelime sırası korunur; kısa
 *    dolgu kelimeleri atlanabilir, içerik kelimeleri atlanırsa ceza alır.
 *  - Tablo sırası kronolojik olmadığı için satır sırası takip edilmez.
 *    Son eşleşen tablo yalnızca küçük bir bağlam avantajı sağlar.
 *  - Cümlenin başı duyulduğunda yeterli kanıt varsa tam satır döndürülür.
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
    'lets gotta gonna wanna kinda sorta yeah yeh yep yup nope ok okay aw oh ah uh um hmm hey hi ' +
    'hello yo'
  ).split(/\s+/));

  const TABLE_TTL = 180000;     // aynı görev/sahne tablosu bağlamının ömrü
  const TABLE_BONUS = 0.4;      // aktif tablo adayına küçük avantaj
  const RECENT_BONUS = 0.08;    // yakın zamanda görülmüş başka tabloya çok küçük avantaj
  const REPEAT_TTL = 60000;     // aynı satırın tekrar gösterimi için
  const REPEAT_PENALTY = 0.22;
  const MAX_CANDIDATES = 7000;
  const POSTING_MAX = 5000;
  const AMBIG_MARGIN = 0.14;
  const LOCK_TTL = 12000;       // kabul edilen satırın kalanını tamamlama süresi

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
  // Aksanlar sadeleşir, kesme işaretleri ve sık kullanılan kısaltmalar
  // (I'm -> i am, c'mon -> come on, wanna -> want to ...) iki tarafta da aynı
  // biçime getirilir; böylece ASR'nin açık yazımı ile senaryodaki kısaltma
  // eşleşir (ör. "How did it go?" ↔ "How'd it go?").
  function tokens(s) {
    if (s == null) return [];
    s = String(s);
    if (s.normalize) s = s.normalize('NFD').replace(RE_DIACRITICS, '');
    // Köşeli parantezli sahne notları ([laughs], [groans]...) eşleşmede yok sayılır.
    s = s.replace(/\[[^\]]*\]/g, ' ');
    s = s.toLowerCase().replace(RE_APOS, "'");
    s = s.replace(/\bcan't\b/g, 'can not')
      .replace(/\bwon't\b/g, 'will not')
      .replace(/\bshan't\b/g, 'shall not')
      .replace(/\bain't\b/g, 'is not')
      .replace(/\b(\w+)n't\b/g, '$1 not')
      .replace(/\bcannot\b/g, 'can not');
    s = s.replace(/\b(how|what|where|who|when|why)'d\b/g, '$1 did');
    s = s.replace(/\b([a-z]+)'re\b/g, '$1 are')
      .replace(/\b([a-z]+)'ve\b/g, '$1 have')
      .replace(/\b([a-z]+)'ll\b/g, '$1 will')
      .replace(/\bi'm\b/g, 'i am')
      .replace(/\b(how|what|who|where|when|why)'s\b/g, '$1 is')
      .replace(/\b(it|that|there|here|he|she)'s\b/g, '$1 is')
      .replace(/\blet's\b/g, 'let us');
    s = s.replace(/'em\b/g, ' them')
      .replace(/'cause\b/g, ' because')
      .replace(/\bcuz\b/g, ' because')
      .replace(/\bcos\b/g, ' because')
      .replace(/\bgonna\b/g, 'going to')
      .replace(/\bwanna\b/g, 'want to')
      .replace(/\bgotta\b/g, 'got to')
      .replace(/\bhafta\b/g, 'have to')
      .replace(/\bkinda\b/g, 'kind of')
      .replace(/\bsorta\b/g, 'sort of')
      .replace(/\boutta\b/g, 'out of')
      .replace(/\blemme\b/g, 'let me')
      .replace(/\bgimme\b/g, 'give me')
      .replace(/\bdunno\b/g, 'do not know')
      .replace(/\b(?:c'mon|cmon)\b/g, 'come on')
      .replace(/\by'?know\b/g, 'you know')
      .replace(/\by'?all\b/g, 'you all')
      .replace(/\b'?kay\b/g, 'okay')
      .replace(/\bk\b/g, 'okay')
      .replace(/\baww+\b/g, 'aw')
      .replace(/\b(?:hmm+|mm+|mhm+)\b/g, 'hmm')
      .replace(/\b(?:yeh|yep|yup)\b/g, 'yeah')
      .replace(/\bhoe\b/g, 'ho')
      .replace(/\btakeaway\b/g, 'take away')
      .replace(/\bok\b/g, 'okay');
    s = s.replace(/'/g, '').replace(/[^a-z0-9]+/g, ' ');
    s = s.trim();
    return s ? s.split(' ') : [];
  }

  // Basit İngilizce gövdeleme (yalnızca eşleştirme için; gösterim metni değişmez).
  function stem(t) {
    if (t.length > 4 && /ies$/.test(t)) return t.slice(0, -3) + 'y';
    if (t.length > 4 && /(ches|shes|sses|xes|zes)$/.test(t)) return t.slice(0, -2);
    if (t.length > 3 && /s$/.test(t) && !/(ss|us|is)$/.test(t)) return t.slice(0, -1);
    if (t.length > 5 && /ing$/.test(t)) return t.slice(0, -3);
    if (t.length > 4 && /in'$/.test(t)) return t.slice(0, -2);
    if (t.length > 4 && /ed$/.test(t) && !/eed$/.test(t)) return t.slice(0, -2);
    return t;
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

  // İki kelime ASR hatalarına toleranslı biçimde aynı mı?
  function tokMatch(a, b) {
    if (a === b) return 2; // birebir
    const la = a.length, lb = b.length;
    if (Math.min(la, lb) < 3) return 0;
    if (minStem(a, b)) return 1;
    if (Math.min(la, lb) >= 4 && (a.indexOf(b) === 0 || b.indexOf(a) === 0)) return 1;
    if (Math.min(la, lb) >= 4 && Math.abs(la - lb) <= 1 && editDistance(a, b, 1) <= 1) return 1;
    if (Math.min(la, lb) >= 6 && Math.abs(la - lb) <= 2 && editDistance(a, b, 2) <= 2) return 1;
    return 0;
  }
  function minStem(a, b) {
    const sa = stem(a), sb = stem(b);
    return sa === sb;
  }

  // Oyun metnindeki etiketleri altyazı parçalarına böler.
  // ~sl:...~ (zamanlı altyazı satırı), ~n~ (satır sonu), ~m~ (konuşmacı
  // değişimi) ayrı parçalardır. ~tone~ / ~t~ gibi biçim etiketleri cleanText
  // tarafından temizlenir.
  // Bir parçayı cümle sonlarından böler. Yalnızca iki taraf da en az iki
  // kelimeyse bölünür; "Mr. Smith" gibi kısaltmalar bir arada kalır.
  const RE_SENT_END = /([.!?]+["'\u201d\u2019)]?)\s+(?=[A-Z0-9"\u201c\u2018\u00bf\u00a1])/g;
  function splitSentences(t) {
    const out = [];
    let start = 0, m;
    RE_SENT_END.lastIndex = 0;
    while ((m = RE_SENT_END.exec(t))) {
      const left = t.slice(start, m.index + m[1].length).trim();
      const right = t.slice(m.index + m[0].length).trim();
      if (tokens(left).length >= 3 && tokens(right).length >= 3) {
        out.push(left);
        start = m.index + m[0].length;
      }
    }
    const rest = t.slice(start).trim();
    if (rest) out.push(rest);
    return out;
  }

  function splitCues(raw) {
    const s = String(raw == null ? '' : raw);
    const parts = s.split(/~sl:[^~]*~|~n~|~m~/g);
    const out = [];
    const seen = new Set();
    for (let i = 0; i < parts.length; i++) {
      const t = cleanText(parts[i]);
      if (!/[a-z0-9]/i.test(t)) continue;
      const sub = splitSentences(t);
      for (let k = 0; k < sub.length; k++) {
        // Aynı TSV satırındaki birebir yinelenen parçayı (ör. Camila Fuentes.)
        // ikinci kez ekleme.
        const sig = tokens(sub[k]).join(' ');
        if (!sig || seen.has(sig)) continue;
        seen.add(sig);
        out.push(sub[k]);
      }
    }
    return out;
  }

  function Matcher() {
    this.texts = [];
    this.rowTable = [];
    this.tableKeys = [];
    this._tableId = new Map();
    this.tableRows = [];
    this.postings = null;
    this.N = 0;
    this._vocab = null;
    this._firstIndex = null;
    this._stemTokens = null;
    this._tokCache = [];
    this._wCache = new Map();
    this._neighCache = new Map();
    // bağlam
    this.lastTable = -1;
    this.lastTableAt = 0;
    this.shown = new Map();        // row -> gösterim zamanı
    this.recentTables = new Map(); // tableId -> son görülme
    this.lockRow = -1;             // kabul edilen satır: kalanı beklenir
    this.lockE = 0;                // bu satırda eşleşmiş son E konumu + 1
    this.lockAt = 0;
  }

  Matcher.prototype.add = function (tableKey, rawText) {
    const cues = splitCues(rawText);
    if (!cues.length) return;
    let tid = this._tableId.get(tableKey);
    if (tid === undefined) {
      tid = this.tableKeys.length;
      this.tableKeys.push(tableKey);
      this._tableId.set(tableKey, tid);
      this.tableRows.push([]);
    }
    const rows = this.tableRows[tid];
    for (let i = 0; i < cues.length; i++) {
      const row = this.texts.length;
      this.texts.push(cues[i]);
      this.rowTable.push(tid);
      rows.push(row);
    }
  };

  Matcher.prototype.build = function () {
    if (this.postings) return this;
    this.N = this.texts.length;
    this.rowTable = Int32Array.from(this.rowTable);
    const postings = new Map();
    const firstIndex = new Map();
    const tokCache = new Array(this.N);
    for (let i = 0; i < this.N; i++) {
      const tk = tokens(this.texts[i]);
      const w = new Float32Array(tk.length);
      tokCache[i] = { toks: tk, w: w, totalW: 0 };
      const ts = uniq(tk);
      for (let k = 0; k < ts.length; k++) {
        const t = ts[k];
        const a = postings.get(t);
        if (a === undefined) postings.set(t, [i]);
        else a.push(i);
      }
      if (tk.length) {
        const f = tk[0];
        const keys = [f];
        const sf = stem(f);
        if (sf !== f) keys.push(sf);
        for (let k = 0; k < keys.length; k++) {
          const key = keys[k];
          const a = firstIndex.get(key);
          if (a === undefined) firstIndex.set(key, [i]);
          else a.push(i);
        }
      }
    }
    // Büyük listeleri tipli diziye çevir (bellek tasarrufu).
    for (const [t, a] of postings) {
      if (a.length >= 64) postings.set(t, Int32Array.from(a));
    }
    this.postings = postings;
    this._firstIndex = firstIndex;
    this._tokCache = tokCache;
    this._vocab = null;
    // Kök -> sözlük kelimeleri (parties/party gibi çekim farkları için).
    const stemTokens = new Map();
    for (const t of postings.keys()) {
      const s = stem(t);
      let a = stemTokens.get(s);
      if (!a) { a = []; stemTokens.set(s, a); }
      a.push(t);
    }
    this._stemTokens = stemTokens;
    return this;
  };

  Matcher.prototype.idf = function (tok) {
    const p = this.postings.get(tok);
    const df = p ? p.length : 0;
    return Math.log(1 + this.N / (1 + df));
  };

  Matcher.prototype._weight = function (tok) {
    let w = this._wCache.get(tok);
    if (w !== undefined) return w;
    const p = this.postings && this.postings.get(tok);
    const df = p ? p.length : 0;
    const idf = Math.log(1 + this.N / (1 + df));
    w = Math.min(1, 0.16 + idf / 9.5);
    this._wCache.set(tok, w);
    return w;
  };

  Matcher.prototype._rowData = function (r) {
    const d = this._tokCache[r];
    if (d && d.ready) return d;
    return d;
  };

  // build sırasında token dizileri oluşturuldu ama ağırlıklar henüz yok;
  // ilk kullanımda satır ağırlıklarını doldur.
  function ensureWeights(m, d) {
    if (d.ready) return;
    let total = 0;
    for (let i = 0; i < d.toks.length; i++) {
      const w = m._weight(d.toks[i]);
      d.w[i] = w;
      total += w;
    }
    d.totalW = total;
    d.ready = true;
  }

  Matcher.prototype.tableName = function (key) {
    // s0842 -> story/0842, c0000 -> core/0000, m0001 -> minigame/0001
    const map = { s: 'story', c: 'core', m: 'minigame' };
    const g = map[key.charAt(0)] || key.charAt(0);
    return g + '/' + key.slice(1);
  };

  Matcher.prototype._neighbors = function (tok, maxDist) {
    if (!this._vocab) this._vocab = Array.from(this.postings.keys());
    const key = tok + '|' + maxDist;
    if (this._neighCache.has(key)) return this._neighCache.get(key);
    const L = tok.length;
    const found = [];
    for (let i = 0; i < this._vocab.length; i++) {
      const v = this._vocab[i];
      if (v === tok) continue;
      if (Math.abs(v.length - L) > maxDist) continue;
      const d = editDistance(tok, v, maxDist);
      if (d <= maxDist) found.push(v);
      if (found.length >= 8) break;
    }
    this._neighCache.set(key, found);
    return found;
  };

  // Sorgu kelimelerinden aday satır kümesi çıkarır.
  Matcher.prototype._candidates = function (Q, now) {
    const cand = new Set();
    const addRows = function (arr) {
      if (!arr) return;
      for (let i = 0; i < arr.length; i++) {
        cand.add(arr[i]);
        if (cand.size >= MAX_CANDIDATES) return;
      }
    };
    const activeFresh = this.lastTable >= 0 && now - this.lastTableAt <= TABLE_TTL;
    if (activeFresh) {
      const rows = this.tableRows[this.lastTable];
      if (rows && rows.length <= 3000) addRows(rows);
    }
    const seen = new Set();
    const list = [];
    for (let i = 0; i < Q.length; i++) {
      const t = Q[i];
      if (seen.has(t)) continue;
      seen.add(t);
      const p = this.postings.get(t);
      const df = p ? p.length : 0;
      list.push({ t: t, df: df });
    }
    list.sort(function (a, b) { return a.df - b.df; });

    for (let i = 0; i < list.length; i++) {
      const t = list[i].t;
      // Kök ve yakın yazım varyantları
      const variants = [];
      const st = stem(t);
      const sameStem = this._stemTokens.get(st);
      if (sameStem) {
        for (let k = 0; k < sameStem.length && k < 24; k++) variants.push(sameStem[k]);
      }
      if (variants.indexOf(t) < 0) variants.push(t);
      const dfT = (this.postings.get(t) || []).length;
      if (dfT === 0 && t.length >= 4) {
        const nb = this._neighbors(t, t.length >= 8 ? 2 : 1);
        for (let k = 0; k < nb.length; k++) variants.push(nb[k]);
      }
      for (let vi = 0; vi < variants.length; vi++) {
        const v = variants[vi];
        addRows(this._firstIndex.get(v));
        const pv = this.postings.get(v);
        if (pv && pv.length <= POSTING_MAX) addRows(pv);
        if (cand.size >= MAX_CANDIDATES) break;
      }
      if (cand.size >= MAX_CANDIDATES) break;
    }
    return cand;
  };

  function isStopTok(t) { return STOP.has(t); }

  // Q penceresini E satırına sıralı hizalar. Q'nun tamamı ya da E'nin tamamı
  // tüketilen en iyi sınır bulunur; ASR'nin atladığı/yanlış duyduğu kelimeler
  // sınırlı cezayla köprülenir.
  function alignCue(m, Q, WQ, s, n, E, EW) {
    const mm = E.length;
    if (n <= 0 || mm <= 0) return null;
    const cols = mm + 1;
    const size = (n + 1) * cols;
    const dp = new Float64Array(size);
    const ch = new Uint8Array(size);
    // ilk sıra: beklenen satırın başındaki kelimeleri atlama
    for (let j = 1; j <= mm; j++) {
      const et = E[j - 1];
      const pen = (isStopTok(et) ? 0.18 : 0.58) * EW[j - 1];
      dp[j] = dp[j - 1] - pen;
      ch[j] = 3;
    }
    for (let i = 1; i <= n; i++) {
      const qt = Q[s + i - 1];
      const qw = WQ[s + i - 1];
      const penQ = (isStopTok(qt) ? 0.14 : 0.5) * qw;
      dp[i * cols] = dp[(i - 1) * cols] - penQ;
      ch[i * cols] = 2;
      for (let j = 1; j <= mm; j++) {
        const et = E[j - 1];
        const ew = EW[j - 1];
        const cost = tokMatch(qt, et);
        let best = -1e9, choice = 0;
        if (cost) {
          const rew = qw * (cost === 2 ? 1 : 0.82);
          best = dp[(i - 1) * cols + j - 1] + rew;
          choice = 1;
        }
        const skipQ = dp[(i - 1) * cols + j] - penQ;
        if (skipQ > best) { best = skipQ; choice = 2; }
        const skipE = dp[i * cols + j - 1] - (isStopTok(et) ? 0.18 : 0.58) * ew;
        if (skipE > best) { best = skipE; choice = 3; }
        dp[i * cols + j] = best;
        ch[i * cols + j] = choice;
      }
    }
    // İki sınır: sorgunun tamamı tüketildi (kısmi satır olabilir) veya
    // beklenen satırın tamamı tüketildi (sorgunun devamı sonraki satır olabilir).
    let jA = 0, scoreA = -1e9;
    for (let j = 0; j <= mm; j++) {
      const v = dp[n * cols + j];
      if (v > scoreA) { scoreA = v; jA = j; }
    }
    let iB = 0, scoreB = -1e9;
    for (let i = 0; i <= n; i++) {
      const v = dp[i * cols + mm];
      if (v > scoreB) { scoreB = v; iB = i; }
    }
    let endI, endJ;
    if (scoreB > scoreA + 1e-9) { endI = iB; endJ = mm; }
    else { endI = n; endJ = jA; }

    // Geri izleme
    let i = endI, j = endJ;
    let matchedQWeight = 0, matchedEW = 0, matchedCount = 0, strongCount = 0;
    let matchedContentCount = 0, matchedContentWeight = 0, exactCount = 0;
    let skippedQStopWeight = 0, skippedQContentWeight = 0;
    let leadStopWeight = 0, leadContentWeight = 0;
    let skippedEContentWeight = 0;
    let lastMatchedQAbs = -1, lastMatchedE = -1, firstMatchedE = -1;
    let seenMatch = false;
    while (i > 0 || j > 0) {
      const c = ch[i * cols + j];
      if (c === 1) {
        const qi = s + i - 1;
        const ej = j - 1;
        matchedQWeight += WQ[qi];
        matchedEW += EW[ej];
        matchedCount++;
        if (!isStopTok(Q[qi])) { matchedContentCount++; matchedContentWeight += WQ[qi]; }
        if (tokMatch(Q[qi], E[ej]) === 2) exactCount++;
        if (EW[ej] >= 0.78) strongCount++;
        if (!seenMatch) { seenMatch = true; lastMatchedQAbs = qi; lastMatchedE = ej; }
        firstMatchedE = ej;
        i--; j--;
      } else if (c === 2) {
        const qi = s + i - 1;
        const qt = Q[qi];
        // Son eşleşmeden sonraki sorgu kelimeleri sonraki satıra ait olabilir;
        // sorgu kapsamı hesabına katma.
        if (seenMatch) {
          if (isStopTok(qt)) skippedQStopWeight += WQ[qi];
          else skippedQContentWeight += WQ[qi];
        } else if (isStopTok(qt)) {
          leadStopWeight += WQ[qi];
        } else {
          leadContentWeight += WQ[qi];
        }
        i--;
      } else {
        const et = E[j - 1];
        if (!isStopTok(et)) skippedEContentWeight += EW[j - 1];
        j--;
      }
    }
    if (!matchedCount) return null;

    let ePrefixContentWeight = 0;
    for (let k = 0; k < firstMatchedE; k++) {
      if (!isStopTok(E[k])) ePrefixContentWeight += EW[k];
    }
    const qDenom = matchedQWeight + skippedQContentWeight + 0.15 * skippedQStopWeight;
    const qCov = qDenom > 0 ? matchedQWeight / qDenom : 0;
    let totalEW = 0;
    for (let k = 0; k < mm; k++) totalEW += EW[k];
    const eCov = totalEW > 0 ? matchedEW / totalEW : 0;
    const fullEnd = endJ === mm;
    const prefixGood = ePrefixContentWeight <= 0.01;

    return {
      matchedQWeight: matchedQWeight,
      matchedEW: matchedEW,
      matchedCount: matchedCount,
      matchedContentCount: matchedContentCount,
      matchedContentWeight: matchedContentWeight,
      exactCount: exactCount,
      strongCount: strongCount,
      qCov: qCov,
      eCov: eCov,
      fullEnd: fullEnd,
      prefixGood: prefixGood,
      ePrefixContentWeight: ePrefixContentWeight,
      skippedEContentWeight: skippedEContentWeight,
      skippedQContentWeight: skippedQContentWeight,
      leadStopWeight: leadStopWeight,
      leadContentWeight: leadContentWeight,
      firstMatchedE: firstMatchedE,
      lastMatchedQAbs: lastMatchedQAbs,
      lastMatchedE: lastMatchedE
    };
  }

  // Adayın gösterilebilir olup olmadığına karar verir. Amaç: cümlenin başı
  // duyulduğunda tam satırı göstermek, ama tek bir yaygın kelimeyle yanlış
  // satıra atlamamak. Ağırlıklar veri setinin büyüklüğüne göre değiştiği için
  // eşikler ham ağırlık yerine kelime sayısı/kapsama üzerinden kurulur.
  function eligible(r) {
    if (!r || r.matchedCount < 1) return false;
    if (r.qCov < 0.42) return false;
    if (r.eCov < 0.16) return false;
    if (!r.prefixGood && r.eCov < 0.42) return false;
    const mc = r.matchedCount, cc = r.matchedContentCount;
    const sig = r.sig || '';
    if (mc === 1) {
      if (cc < 1) return false; // tek başına "you", "the" gibi kelimeler yetmez
      const firstLen = (sig.split(' ')[0] || '').length;
      const strongSingle = r.strongCount >= 1 && r.matchedQWeight >= 0.5 && r.qCov >= 0.6;
      const singleExact = r.fullEnd && r.qCov >= 0.85 && r.eCov >= 0.85 && firstLen >= 3;
      // Cümlenin ilk kelimesi uzun ve birebir duyulduysa (ör. "Donnie")
      // oyun altyazısı gibi tam satırı göstermek için yeterlidir.
      const prefixExact = r.prefixGood && r.qCov >= 0.85 && r.exactCount >= 1 && firstLen >= 5;
      if (!(strongSingle || singleExact || prefixExact)) return false;
      if (firstLen < 5 && !r.fullEnd) return false;
      return true;
    }
    if (mc === 2) {
      if (cc < 1 && !(r.fullEnd && r.qCov >= 0.85 && r.eCov >= 0.85)) return false;
      if (r.qCov < 0.6) return false;
      return true;
    }
    // 3+ kelime: en az bir içerik kelimesi ya da cümlenin tamamına yakını.
    if (cc < 1 && !(r.fullEnd && r.qCov >= 0.85)) return false;
    return true;
  }

  Matcher.prototype._evaluate = function (Q, WQ, s, n, cand, now, leadPenalty) {
    const list = [];
    const activeFresh = this.lastTable >= 0 && now - this.lastTableAt <= TABLE_TTL;
    const activeTid = activeFresh ? this.lastTable : -1;
    for (const r of cand) {
      const d = this._rowData(r);
      if (!d || !d.toks.length) continue;
      ensureWeights(this, d);
      const a = alignCue(this, Q, WQ, s, n, d.toks, d.w);
      if (!a) continue;
      const tid = this.rowTable[r];
      const sig = d.toks.join(' ');
      const res = a;
      res.row = r;
      res.table = tid;
      res.sig = sig;
      if (!eligible(res)) continue;

      let tableBonus = 0;
      if (activeTid >= 0) {
        if (tid === activeTid) tableBonus = TABLE_BONUS;
        else {
          const seen = this.recentTables.get(tid);
          if (seen !== undefined && now - seen <= TABLE_TTL) tableBonus = RECENT_BONUS;
        }
      }
      res.inContext = activeTid >= 0 && tid === activeTid;
      const shownAt = this.shown.get(r);
      const repeatPen = (shownAt !== undefined && now - shownAt < REPEAT_TTL) ? REPEAT_PENALTY : 0;
      // Cümlenin başındaki kelimeleri atlayan aday, o sözün başka bir satıra
      // ait olma ihtimali yüksek olduğundan belirgin şekilde geriye düşer.
      // Böylece tek bir SR sonucunda birden çok altyazı satırı varsa en
      // baştaki satır gösterilir; kalanı tüketilip yeniden aranır.
      let rank = res.matchedQWeight * 0.85 + res.qCov * 0.9 + res.eCov * 1.1 +
        (res.fullEnd ? 0.3 : 0) + (res.prefixGood ? 0.15 : 0) -
        res.ePrefixContentWeight * 0.15 - res.leadContentWeight * 1.15 -
        res.leadStopWeight * 0.06 - leadPenalty + tableBonus - repeatPen;
      res.rank = rank;
      res.qEnd = s + res.lastMatchedQAbs + 1;
      list.push(res);
    }
    return list;
  };

  function sameDisplay(a, b) { return a.sig === b.sig; }

  // "Change of plan." / "Change of plans." gibi yalnızca son kelimesi çekim
  // farkıyla ayrılan satırlar aynı altyazı sayılır.
  function nearSame(a, b) {
    const x = a.sig.split(' '), y = b.sig.split(' ');
    const n = Math.min(x.length, y.length);
    if (n < 2 || Math.abs(x.length - y.length) > 1) return false;
    for (let i = 0; i < n - 1; i++) if (x[i] !== y[i]) return false;
    return stem(x[n - 1]) === stem(y[n - 1]);
  }

  function decide(list) {
    if (!list.length) return null;
    list.sort(function (a, b) { return b.rank - a.rank || a.row - b.row; });
    const top = list[0];
    for (let i = 1; i < list.length; i++) {
      const o = list[i];
      if (sameDisplay(top, o) || nearSame(top, o)) continue;
      // İki farklı satır aynı duyulan sözü eşit derecede açıklıyorsa bekle.
      const topStrongFull = top.fullEnd && top.qCov >= 0.82;
      const oStrongFull = o.fullEnd && o.qCov >= 0.82;
      if (topStrongFull && !oStrongFull) {
        if (o.rank > top.rank - AMBIG_MARGIN && o.matchedQWeight >= top.matchedQWeight - 0.15 && o.qCov >= top.qCov - 0.1) {
          return null;
        }
        continue;
      }
      if (topStrongFull && oStrongFull) {
        // Yalnızca iki satır da sorguyu benzer ölçüde açıklıyorsa belirsiz say.
        if (o.rank > top.rank - AMBIG_MARGIN &&
            o.matchedQWeight >= top.matchedQWeight - 0.2 &&
            o.qCov >= top.qCov - 0.15) return null;
        continue;
      }
      if (!topStrongFull) {
        if (o.qCov >= top.qCov - 0.12 && o.matchedQWeight >= top.matchedQWeight - 0.28) return null;
        if (o.rank > top.rank - AMBIG_MARGIN) return null;
      }
    }
    return top;
  }

  // Kabul edilen satırın kalanını, gelen konuşmanın başlangıcıyla eşleştirir.
  // Böylece uzun bir satırın yalnızca başı duyulduğunda satır ekranda kalır ve
  // kalan kelimeler başka kısa satırlarla karıştırılmadan tüketilir.
  Matcher.prototype._continueLock = function (Q, WQ, now) {
    if (this.lockRow < 0) return null;
    if (now - this.lockAt > LOCK_TTL) { this.lockRow = -1; return null; }
    const r = this.lockRow;
    const d = this._tokCache[r];
    if (!d) { this.lockRow = -1; return null; }
    ensureWeights(this, d);
    const ePos = this.lockE;
    if (ePos >= d.toks.length) { this.lockRow = -1; return null; }
    const E = d.toks.slice(ePos), EW = d.w.slice(ePos);
    const a = alignCue(this, Q, WQ, 0, Q.length, E, EW);
    if (!a) return null;
    a.sig = d.toks.join(' ');
    if (!eligible(a)) return null;
    if (a.leadContentWeight > 0.4) return null;
    a.row = r; a.table = this.rowTable[r];
    a.inContext = true;
    a.rank = 99;
    a.qEnd = a.lastMatchedQAbs + 1;
    a.cont = true;
    a.lockE = ePos + a.lastMatchedE + 1;
    return a;
  };

  Matcher.prototype.find = function (query, now) {
    now = now || Date.now();
    let Q = tokens(query);
    if (!Q.length) return null;
    if (Q.length > 80) {
      // Çok uzun birikmiş tamponda son 80 kelimeye bak.
      Q = Q.slice(Q.length - 80);
    }
    const WQ = new Float32Array(Q.length);
    for (let i = 0; i < Q.length; i++) WQ[i] = this._weight(Q[i]);
    const locked = this._continueLock(Q, WQ, now);
    if (locked) return this._finish(locked, Q);
    const cand = this._candidates(Q, now);
    if (!cand.size) return null;

    // 1) Tam sorgu penceresi
    let list = this._evaluate(Q, WQ, 0, Q.length, cand, now, 0);
    let best = decide(list);
    if (best) return this._finish(best, Q);
    if (list.length) return null; // belirsiz: daha fazla kelime bekle

    // 2) Sorgunun başındaki eski/artık kelimeleri atıp son pencerelere bak
    if (Q.length > 5) {
      const lens = [12, 8, 5];
      let prefW = 0, prefContentW = 0;
      const starts = [];
      for (let k = 0; k < lens.length; k++) {
        const st = Q.length - Math.min(lens[k], Q.length - 1);
        if (st > 0 && starts.indexOf(st) < 0) starts.push(st);
      }
      starts.sort(function (a, b) { return a - b; });
      let lastFilled = 0;
      let bestTail = null;
      for (let si = 0; si < starts.length; si++) {
        const st = starts[si];
        while (lastFilled < st) {
          const t = Q[lastFilled], w = WQ[lastFilled];
          prefW += w;
          if (!isStopTok(t)) prefContentW += w;
          lastFilled++;
        }
        const leadPenalty = prefContentW * 0.12 + (prefW - prefContentW) * 0.02;
        const tl = this._evaluate(Q, WQ, st, Q.length - st, cand, now, leadPenalty);
        const b = decide(tl);
        if (b && (!bestTail || b.rank > bestTail.rank)) bestTail = b;
      }
      if (bestTail) return this._finish(bestTail, Q);
    }
    return null;
  };

  Matcher.prototype._finish = function (b, Q) {
    const complete = Math.min(1, b.qCov * 0.5 + b.eCov * 0.5);
    b.text = this.texts[b.row];
    b.tableName = this.tableName(this.tableKeys[b.table]);
    b.score = b.rank;
    b.base = complete;
    b.coverage = b.qCov;
    b.precision = b.eCov;
    b.consume = b.qEnd;
    b.content = b.matchedContentCount;
    b.count = b.matchedCount;
    // Güçlü eşleşme: cümlenin devamını tüketebilecek kadar kanıt var.
    b.strong = !!b.cont || (b.count >= 3 && b.content >= 1) ||
      (b.count >= 2 && b.content >= 2 && b.base >= 0.85);
    // Gösterim: güçlü eşleşmeler her zaman; zayıflar yalnızca aktif sahne
    // tablosundan ve en az iki anlamlı kelimeyle.
    b.show = b.strong || (!!b.inContext && b.count >= 2 &&
      (b.content >= 1 || (b.fullEnd && b.eCov >= 0.85)));
    if (!b.cont) b.lockE = b.lastMatchedE + 1;
    b.seq = 0;
    return b;
  };

  // Seçilen satırı bağlama işle: tablo bağlamı güncellenir.
  Matcher.prototype.commit = function (hit, now) {
    now = now || Date.now();
    const r = hit.row;
    const tid = this.rowTable[r];
    this.shown.set(r, now);
    this.lastTable = tid;
    this.lastTableAt = now;
    this.recentTables.set(tid, now);
    // Yalnızca yeterince kanıtlı ve yarıda kalmış satırlarda devam kilidi kur.
    // Farklı bir satır kabul edildiyse eski kilit geçersizdir.
    if (hit.row !== this.lockRow) {
      if (!hit.fullEnd && hit.count >= 2 && hit.content >= 1) {
        this.lockRow = r;
        this.lockE = hit.lockE !== undefined ? hit.lockE : hit.lastMatchedE + 1;
        this.lockAt = now;
      } else {
        this.lockRow = -1;
      }
    } else if (hit.fullEnd) {
      this.lockRow = -1;
    } else {
      this.lockE = hit.lockE !== undefined ? hit.lockE : hit.lastMatchedE + 1;
      this.lockAt = now;
    }
    if (this.shown.size > 96) {
      for (const [row, t] of this.shown) {
        if (now - t > REPEAT_TTL) this.shown.delete(row);
      }
    }
  };

  Matcher.prototype.resetContext = function () {
    this.lastTable = -1;
    this.lastTableAt = 0;
    this.shown.clear();
    this.recentTables.clear();
    this.lockRow = -1; this.lockE = 0; this.lockAt = 0;
  };

  // Eşleşen satırdan sonra aynı tablodaki diyalog satırları (önçeviri için).
  // Tablo sırası kronolojik olmadığından bu yalnızca ihtimale dayalı bir
  // önçeviri listesidir.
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

  // Sorgunun ilk kToken kelimesini ham metinden tıraşlar (çok satırlı SR
  // sonucunun kalanını sonraki satır için kullanmak üzere).
  function consumeTokens(raw, kTokens) {
    if (!raw) return '';
    if (kTokens <= 0) return raw;
    const s = String(raw);
    const re = /\S+/g;
    let m, used = 0;
    while ((m = re.exec(s))) {
      const w = tokens(m[0]);
      if (!w.length) continue;
      used += w.length;
      if (used >= kTokens) return s.slice(m.index + m[0].length).trim();
    }
    return '';
  }
  Matcher.prototype.consumeTokens = consumeTokens;
  Matcher.consumeTokens = consumeTokens;

  // Satırın temizlenmiş metni (test/araçlar için)
  Matcher.prototype.get = function (row) {
    return row >= 0 && row < this.N ? this.texts[row] : null;
  };

  Matcher.cleanText = cleanText;
  Matcher.tokens = tokens;
  Matcher.splitCues = splitCues;
  Matcher.editDistance = editDistance;
  Matcher.tokMatch = tokMatch;
  Matcher.stem = stem;
  return Matcher;
});
