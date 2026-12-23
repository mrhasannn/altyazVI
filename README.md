# altyazVI — Canlı Türkçe Altyazı

GTA VI oynarken ara sahnelerdeki İngilizce konuşmaları mikrofondan dinler, oyunun kendi altyazı verisiyle (`en-US.tsv`) eşleştirir ve Türkçesini anında ekranda gösterir. Sahnede söylenecek sonraki satırları arka planda önceden çevirdiği için altyazılar sırayla, beklemeden akar.

Canlı sürüm: <https://mrhasannn.github.io/altyazVI/>

> Bu sürüm (v5.3) tek sayfa bir web uygulamasıdır. Kurulum gerektirmez; Chrome veya Edge ile açıp “Dinlemeye başla” demen yeterli.

## Özellikler

- **Mikrofonla canlı dinleme:** Web Speech API ile İngilizce konuşmayı gerçek zamanlı yazar; geçici (interim) ve kesin (final) sonuçları birleştirir.
- **Bulanık eşleştirme:** Yazım/konuşma tanıma hatalarına toleranslı akıllı eşleştirme (`matcher.js`). Kelime sırasını koruyarak önek hizalar; kısaltmaları, çekimleri ve küçük ASR hatalarını tolere eder. Son eşleşen tabloyu yalnızca yumuşak bir bağlam işareti olarak kullanır.
- **Oyun altyazısı gibi ilerleme:** Bir satırın başı duyulduğu anda tam satır ekrana gelir, cümlenin bitmesi beklenmez. Uzun bir satırın kalanı "satır kilidi" ile tamamlanır; tek bir konuşma sonucunda birden çok oyun altyazısı varsa sırayla gösterilir (gösterilen kısım tüketilir, kalan metin yeniden aranır). Ekrandaki satır, sonrakinin çevirisi hazır olana kadar değişmez. Tablo sırası kronolojik olmadığı için satır sırası körlemesine takip edilmez.
- **Hızlı başlangıç verisi:** 49 MB'lık ham TSV yerine, yalnızca diyaloglardan üretilmiş kompakt `data/story.tsv` (245.801 TSV satırı; çalışırken 315.185 altyazı parçasına ayrılır, ~11 MB) kullanılır. İlk açılıştan sonra veri tarayıcı önbelleğinden (Cache Storage) okunur.
- **Anında Türkçe çeviri:** Google Translate (yedek: MyMemory) üzerinden çevirir; sonuçlar IndexedDB'de saklanır, tekrar eden satırlar anında gelir.
- **Önçeviri:** Eşleşen satırdan sonra aynı tablodaki tahmini sonraki 12 satır (ayarlanabilir) arka planda çevrilir.
- **Sahne geçmişi:** Ekranın üstünde son iki satır, ortada büyük Türkçe altyazı, altında İngilizce orijinal metin görünür. Yeni satırın çevirisi hazır olana kadar o anki altyazı ekranda kalır; yeni çeviri hazır olunca değişir ve o da bir sonraki gelene kadar ekranda kalır.
- **Üstte göster (PiP):** Destekleyen tarayıcılarda altyazıyı her zaman üstte kalan küçük bir pencerede gösterir.
- **Ortam diyalogları (isteğe bağlı):** “Ortam konuşmalarını da ara” seçeneğiyle hikâye dışındaki (`core`: polis telsizi, NPC konuşmaları) ~296 bin altyazı parçası da aranır.
- **Yedek veri kaynağı:** Paketli veri bulunamazsa uzaktaki ham TSV'yi indirir; kendi TSV dosyanı veya farklı bir adresi de yükleyebilirsin.
- **Tanılama paneli:** Veri durumu, duyulan metin, son eşleşmenin tablosu/satırı/puanı, önçeviri sayacı ve olay günlüğü.

## Kullanım

1. <https://mrhasannn.github.io/altyazVI/> adresini **Chrome** veya **Edge** ile aç (Safari'de Web Speech desteği sınırlı olabilir; masaüstü Chrome/Edge önerilir).
2. “Durdur” yazısının “Hazır: … satır” olmasını bekle (ilk açılışta birkaç saniye).
3. **Oyun sesi hoparlörden gelsin.** Kulaklık takarsan mikrofon oyun sesini duyamaz. Ses seviyesi konuşmaların anlaşılacağı kadar açık olsun.
4. **Dinlemeye başla** düğmesine bas ve mikrofon iznini ver.
5. Ara sahne başladığında konuşmalar otomatik olarak yakalanır; ekranda büyük Türkçe altyazı görünür.
6. İstersen **Üstte göster** ile altyazıyı ayrı bir pencerede tutabilirsin.

### Ayarlar ve deneme

- **Deneme (mikrofon olmadan):** İngilizce bir cümle yazıp Enter'a basarak eşleştirme ve çeviriyi test edebilirsin.
- **Önçeviri:** “Eşleşen satırdan sonraki satırları önceden çevir” seçeneği ve 0–30 arası satır sayısı.
- **Ortam konuşmalarını da ara:** Açıldığında `data/core.tsv` (~9,7 MB) indirilir ve aranır; biraz daha fazla bellek kullanır.
- **Veri kaynağı:** Alternatif ham TSV adresini yapıştırıp “Adresten yükle” veya bilgisayardaki `.tsv` dosyasını seçebilirsin. “Hızlı veriye dön” paketli veriye geri döner.
- **Tanılama:** Sorun giderirken buradaki bilgileri paylaşmak kolaydır. “Çeviri önbelleğini temizle” yalnızca kayıtlı çevirileri siler.

## Gereksinimler

- Güncel **Chrome** veya **Edge** (masaüstü önerilir). Opera, Brave gibi Chromium tabanlı tarayıcılarda konuşma tanıma çalışmayabilir.
- Sayfa **HTTPS** veya `localhost` üzerinden açılmalı (GitHub Pages HTTPS'tir).
- **İnternet bağlantısı:** Tarayıcının konuşma tanıma servisi (Chrome'da Google), sesi sunucuya gönderir; ayrıca çeviri için Google Translate / MyMemory'ye erişim gerekir.
- Çalışan bir **mikrofon** ve sayfaya verilmiş izin.

## Sorun giderme

| Belirti | Olası neden ve çözüm |
| --- | --- |
| “Bu tarayıcı konuşma tanımayı desteklemiyor” | Chrome/Edge kullanın. Sayfanın HTTPS veya localhost ile açıldığından emin olun. Gizli/InPrivate pencerede bazı özellikler kısıtlanabilir; normal pencerede deneyin. |
| “Mikrofon izni verilmedi” | Adres çubuğundaki site ayarları (kilit simgesi) → Mikrofon → **İzin ver** → sayfayı yenileyip tekrar başlatın. İşletim sistemi gizlilik ayarlarında tarayıcı mikrofon izni açık olsun. |
| “Mikrofon bulunamadı” | Varsayılan giriş aygıtını kontrol edin; harici mikrofonu Windows/Chrome ayarlarından seçin. |
| “Konuşma tanıma servisine ulaşılamıyor (network)” | Chrome'un konuşma tanıma servisi ağınızdan erişilemiyor demektir. İnterneti, VPN/proxy/firewall ayarlarını kontrol edin; farklı bir ağ deneyin. Uygulama 4 kez artan bekleme süresiyle (1–8 sn) otomatik yeniden dener; yine olmazsa durur. Sayfa “ağ hatası” verince **Google** aramasının açıldığını test edin; kurumsal/okul ağları veya bazı mobil operatörler engelliyor olabilir. |
| Dinliyor ama altyazı gelmiyor | Oyun dili İngilizce olmalı. Oyun sesiyle mikrofonun duyduğundan emin olun (kulaklık kullanmayın, sesi açın). Sezgisel/altyazıda olmayan replikler (ör. homurdanma) eşleşmez. “Ortam konuşmalarını da ara” seçeneğini açmayı deneyin. Tanılama panelindeki **Duyulan** satırına bakın: yazı geliyorsa eşleştirme, hiç yazı gelmiyorsa mikrofon/konuşma tanıma sorunudur. |
| “Çeviri yapılamadı (servis/engel?)” | Google Translate kapalı/engelli olabilir; uygulama MyMemory yedeğini de dener. İnterneti veya VPN'i değiştirin; bir süre sonra tekrar deneyin. Bu sırada İngilizce metin gösterilmeye devam eder. |
| Yanlış satır gösteriliyor | Konuşma tanıma ilk kelimeleri yanlış duymuş olabilir; cümlenin devamı geldikçe eşleştirme doğru hizaya döner ve ekrandaki satır düzeltilir. Birbirine çok benzeyen kısa repliklerde (“Tamam.”, “Hadi.”) nadiren farklı bir kopya seçilebilir; çevirisi aynıdır. |
| İlk yükleme yavaş | İlk açılışta ~3,6 MB sıkıştırılmış veri indirilir ve dizin ~1–3 saniyede hazırlanır. Sonraki açılışlar önbellekten hızlıdır. |

## Gizlilik

- Ses, tarayıcının Web Speech API'si tarafından işlenmek üzere tarayıcı üreticisinin/servisinin (Chrome'da Google) sunucularına gider.
- Eşleşen İngilizce metinler çeviri için Google Translate'e (gerekirse MyMemory'ye) gönderilir.
- Bu projenin kendi sunucusu yoktur; hiçbir veri proje sahibine gönderilmez. Çeviriler yalnızca tarayıcıdaki IndexedDB'de, veri dosyaları Cache Storage'da tutulur.

## Geliştirme

Dosya yapısı:

```
index.html          Arayüz, konuşma tanıma döngüsü, çeviri ve önçeviri kuyruğu
worker.js           Web Worker: veri indirme/önbellek, TSV ayrıştırma, arama
matcher.js          Eşleştirme çekirdeği (normalizasyon, ters indeks, bulanık arama, sahne bağlamı)
data/story.tsv      Kompakt hikâye/minigame diyalogları  (grup s/m)
data/core.tsv       Kompakt ortam diyalogları             (grup c)
tools/build_data.py Ham en-US.tsv'den kompakt verileri üretir
```

Yerel olarak çalıştırma:

```bash
python3 -m http.server 8765
# Tarayıcıda: http://localhost:8765/
```

Mikrofon `localhost` dışında HTTPS ister; GitHub Pages HTTPS sağlar.

### Veriyi yeniden üretme

Kaynak: `psviethoa/gta6-text-lang` deposundaki `en-US.tsv` (`group`, `table`, `category`, `text` kolonları; `category=dialogue`).

```bash
python3 tools/build_data.py                      # uzaktaki varsayılan TSV'yi indirir
python3 tools/build_data.py /yol/en-US.tsv       # yerel dosyadan üretir
python3 tools/build_data.py https://ornek/en-US.tsv
```

Çıktı biçimi her satırda `<tablo>\t<metin>` şeklindedir (`s0842`, `c0000`, `m0001`). Satır sırası oyunun tablo sırasını korur; ancak bu sıra kronolojik değildir, bu yüzden eşleştirme sıraya değil metnin kendisine dayanır. `matcher.js` satırları çalışırken `~sl`, `~n~~m~` gibi oyun etiketlerinden ve cümle sonlarından ayrı altyazı parçalarına böler.

### Yayınlama

Bu klasör GitHub Pages'in kök dizininden yayınlanır. Değişiklikleri `main` dalına gönderdiğinizde GitHub Pages otomatik güncellenir:

```bash
git add index.html worker.js matcher.js data tools README.md
git commit -m "v5: canlı Türkçe altyazı, bulanık eşleştirme ve önçeviri"
git push origin main
```

### Test notları

- Eşleştirme doğruluğu Node ile 315.185 altyazı parçası üzerinde ölçüldü: rastgele tam cümlelerde %72 (birebir aynı satır; aynı metnin kopyaları farklı satır sayıldığı için gerçek metin doğruluğu daha yüksek), bozuk ASR benzeri girdide (kelime bozulma oranı %12–25) %53–59. Sorgu süresi ~15–30 ms.
- Arayüz Playwright ile test edildi: paketli veri yükleme, çeviri + IndexedDB kalıcılığı, önçeviri tamamlanması, ortam verisi açma/kapama, PiP güncellemesi, sahte `SpeechRecognition` ile sıralı sahne akışı, çok satırlı tek SR sonucunun sırayla gösterimi, uzun satırın kalanının kilitlenmesi, gecikmeli çeviride önceki altyazıyı ekranda tutma, `no-speech` sonrası yeniden başlatma, `network` hatasında artan gecikmeli 4 deneme, paketli veri 404 olduğunda ham TSV'ye otomatik geçiş ve 49 MB ham TSV dosyasından yükleme. Gerçekçi akış testi YouTube otomatik altyazı kelime zamanlamalarıyla sahte SR üzerinden yapıldı.
- Gerçek mikrofon ve tarayıcı konuşma tanıma servisi, sunucu tarafı olmayan test ortamında doğrulanamadı; kendi cihazınızda Chrome/Edge ile deneyin.

## Bilinen sınırlar

- Web Speech API kalitesi tarayıcıya, mikrofona, ortam gürültüsüne ve ağa bağlıdır. GTA VI'nın özel isimlerini yanlış yazabilir; bulanık eşleştirme bunun bir kısmını telafi eder.
- İlk cümle çok kısa ve yaygın bir kelimeyse (ör. tek başına “What?” veya “Lucia!”) yanlış pozitifleri önlemek için global eşleşme reddedilir; sahne bağlamı başladıktan sonra kısa satırlar sırayla yakalanır.
- Tablo sırası kronolojik olmadığından sıradaki satır tahmin edilemez; eşleştirme her zaman duyulan metne göre yapılır. Aynı tablo bağlamı yalnızca yakın rakipler arasında avantaj sağlar.
- Aynı metin veri setinde birden çok kez geçebilir; sıra bağlamı yoksa ilk/güçlü eşleşme seçilir, çeviri aynıdır.
- Çeviri Google'ın genel (anahtarsız) uç noktasını kullanır; yoğun kullanımda geçici olarak sınırlanabilir. Bu durumda MyMemory yedeği ve önbellek devreye girer.
- `documentPictureInPicture` yalnızca masaüstü Chromium tabanlı tarayıcılarda vardır; yoksa düğme gizlenir.
