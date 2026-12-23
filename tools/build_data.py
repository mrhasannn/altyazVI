#!/usr/bin/env python3
"""GTA VI en-US.tsv dosyasından uygulamanın hızlı yüklediği kompakt veriyi üretir.

Kullanım:
    python3 tools/build_data.py                  # uzaktaki varsayılan TSV'yi indirir
    python3 tools/build_data.py en-US.tsv        # yerel TSV dosyası
    python3 tools/build_data.py https://.../en-US.tsv

Çıktılar:
    data/story.tsv  -> story + minigame diyalogları  (varsayılan, hızlı)
    data/core.tsv   -> core (ortam / polis / rastgele) diyalogları

Biçim: her satır  <tablo>\t<metin>
    tablo = grup baş harfi + tablo numarası  (s0842, c0000, m0001 ...)
Satırdaki diyaloglar oyunun kayıt sırasını korur.
"""
import csv
import io
import os
import sys
import urllib.request

DEFAULT_URL = "https://raw.githubusercontent.com/psviethoa/gta6-text-lang/refs/heads/main/en-US.tsv"
GROUPS = {"core": "c", "story": "s", "minigame": "m"}


def open_source(src):
    if src.startswith(("http://", "https://")):
        print(f"İndiriliyor: {src}", flush=True)
        req = urllib.request.Request(src, headers={"User-Agent": "altyaziVI-build/1.0"})
        return io.TextIOWrapper(urllib.request.urlopen(req), encoding="utf-8", newline="")
    return open(src, "r", encoding="utf-8", newline="")


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_URL
    here = os.path.dirname(os.path.abspath(__file__))
    outdir = os.path.join(os.path.dirname(here), "data")
    os.makedirs(outdir, exist_ok=True)

    story_path = os.path.join(outdir, "story.tsv")
    core_path = os.path.join(outdir, "core.tsv")
    counts = {"s": 0, "c": 0, "m": 0}

    with open_source(src) as f, \
            open(story_path, "w", encoding="utf-8", newline="\n") as fs, \
            open(core_path, "w", encoding="utf-8", newline="\n") as fc:
        reader = csv.reader(f, delimiter="\t")
        header = next(reader, None)
        if not header or "text" not in header or "category" not in header:
            raise SystemExit("Beklenen TSV başlığı bulunamadı (text/category kolonları yok).")
        i_group = header.index("group")
        i_table = header.index("table")
        i_cat = header.index("category")
        i_text = header.index("text")

        for row in reader:
            if len(row) <= max(i_group, i_table, i_cat, i_text):
                continue
            if row[i_cat] != "dialogue":
                continue
            prefix = GROUPS.get(row[i_group])
            text = row[i_text].strip()
            if not prefix or not text:
                continue
            # Kompakt dosya satır tabanlıdır: sekme/satır sonu bulunmamalı.
            text = text.replace("\t", " ").replace("\r", " ").replace("\n", " ")
            key = prefix + row[i_table]
            out = fs if prefix != "c" else fc
            out.write(key + "\t" + text + "\n")
            counts[prefix] += 1

    for name, path in (("story.tsv", story_path), ("core.tsv", core_path)):
        size = os.path.getsize(path) / 1e6
        print(f"{name}: {size:.2f} MB")
    print(f"story: {counts['s']} satır, minigame: {counts['m']} satır, core: {counts['c']} satır")
    print("Tamamlandı:", outdir)


if __name__ == "__main__":
    main()
