# Regex Seismograph

Bazı düzenli ifadeler (regex) yanlış girdiyle karşılaşınca programı dondurur. Bir desen yazın: bu araç bunun mümkün olup olmadığını söyler, donmaya yol açan girdiyi bulur ve regex motorunun o girdiyle ne yaptığını çizer.

**Canlı demo:** https://soulforcode.github.io/regex-seismograph/

[English README](README.md)

![^(\w+\s?)*$ deseni üstel olarak işaretlenmiş. Alttaki grafik, motorun dokuz karakter üzerinde yüzlerce kez ileri geri gittiğini gösteriyor.](docs/screenshot.jpg)

Grafik bir sismograf gibi okunur. Yükseklik girdideki konumu gösterir, zaman sağa doğru akar. Sağlıklı bir desen bir kez tırmanır ve iner. Yukarıdaki ise tekrar denemek için sürekli geri düşüyor: 9 karakter için 766 okuma.

## Neden önemli?

Çoğu dil regex'leri geri izlemeyle (backtracking) eşleştirir: bir yol dener, olmazsa geri dönüp başka yol dener. Bazı desenlerde yol sayısı öyle hızlı artar ki kısa bir metin işlemciyi günlerce meşgul edebilir. Buna ReDoS (regex ile hizmet engelleme) denir ve gerçek kesintilere yol açmıştır:

- [Cloudflare, 2019](https://blog.cloudflare.com/details-of-the-cloudflare-outage-on-july-2-2019/): yeni bir güvenlik duvarı kuralı dünya çapındaki sunucuların işlemcisini tüketti.
- [Stack Overflow, 2016](https://adtmag.com/Blogs/Dev-Watch/2016/07/stack-overflow-crash.aspx): uzun bir boşluk dizisi içeren bir gönderi siteyi çökertti.

İki desen de uygulamadaki örnekler arasında.

## Özellikler

- **Kanıtlı sonuç.** Üstel, polinom (ölçülen derecesiyle) ya da doğrusal. Bir desene ancak gerçek bir girdi bulunup maliyetinin arttığı görüldükten sonra tehlikeli denir.
- **Donmaya yol açan girdi.** Tek satır JavaScript olarak kopyalanabilir.
- **İz grafiği.** Motorun okuduğu her karakter sırasıyla çizilir, girdi uzunluğu kaydırıcıyla değişir.
- **Sebep.** Çakışan döngüleri kırmızı gösteren bir ray diyagramı ve kısa bir açıklama.
- **Gerçek deneme.** Tarayıcının kendi motoru giderek uzayan girdilerle ölçülür. Ölçüm, takılırsa durdurulan ayrı bir iş parçacığında çalışır.
- **Paylaşılabilir bağlantı.** Desen adres çubuğunda saklanır.

Her şey tarayıcıda çalışır. Sunucu yoktur, yazdıklarınız hiçbir yere gönderilmez. Uygulamanın arayüzü İngilizcedir.

![\w karakterini tekrarlayan iki döngü kırmızı çizilmiş. Yanındaki grafikte tarayıcının kendi motoru 28 karakter için 1,3 saniye harcıyor.](docs/explanation.jpg)

## Kurulum ve kullanım

[Node.js](https://nodejs.org) 24 veya üstü gerekir.

```sh
npm install
npm run dev      # yerel sunucuyu başlatır, yazdığı adresi tarayıcıda açın
npm test         # testleri çalıştırır
npm run build    # tipleri denetler, siteyi dist/ klasörüne yazar
```

GitHub Pages'te yayınlamak için *Settings > Pages* altında kaynak olarak **GitHub Actions** seçin, sonra *Actions* sekmesinden *Deploy to GitHub Pages* iş akışını çalıştırın.

Çözümleme kısmı sayfadan bağımsızdır, koddan da çağrılabilir. Node.js, TypeScript dosyalarını doğrudan çalıştırır:

```js
import { analyze } from './src/core/analyze.ts';

const { verdict, attack } = analyze('^(a+)+$');
console.log(verdict);             // "exponential"
console.log(attack.growth.base);  // yaklaşık 2: her yeni "a" işi ikiye katlar
```

## Nasıl çalışıyor?

```
desen ──> ayrıştırıcı ──> otomat ──> belirsizlik araması ──> saldırı ──> sonuç
               │                                                │
               └─────────> eşleştirici (adımlarını sayar) <─────┘
```

| `src/core` içindeki dosya | Görevi |
| --- | --- |
| `parser.ts` | Deseni ağaca çevirir, JavaScript'in eski sözdizimini de tanır |
| `charset.ts`, `alphabet.ts` | Karakter kümeleri, büyük/küçük harf eşleme, alfabe sıkıştırma |
| `automaton.ts` | Yolları sayan bir otomat kurar |
| `ambiguity.ts`, `graph.ts` | Aynı metni birden çok yolla okuyabilen döngüleri bulur |
| `matcher.ts` | Adımlarını sayan ve kaydeden, geri izlemeli bir regex motoru |
| `attack.ts` | Bulguyu girdiye çevirir, maliyetinin nasıl arttığını ölçer |

Projenin çalışma zamanında hiçbir bağımlılığı yoktur. Vite, Vitest ve TypeScript yalnızca geliştirme içindir.

### 1. Sayan bir otomat

Geri izlemeli bir motor, aynı metin çok sayıda yolla okunabildiğinde ve bu yolların hepsi başarısız olduğunda yavaşlar. Yani asıl soru, yol sayısının ne hızla arttığıdır.

Ders kitabındaki otomat bunu yanıtlayamaz, çünkü bir durumun diğerini izleyip *izleyemediğini* tutar. `(a*)*` deseninde tek durum kendisini hem iç döngüden hem dış döngüden izler, olağan kurulum bu ikisini birleştirir. Buradaki ise geçişlerinde yol *sayısını* taşıyan bir Glushkov otomatıdır. Bu örnekte sayı 2'dir.

### 2. Büyüme hızını bulmak

[Weber ve Seidl (1991)](https://doi.org/10.1016/0304-3975(91)90381-B), büyümeyi otomatın biçiminin belirlediğini gösterdi:

- **Üstel:** Bir durum, aynı metinle iki farklı yoldan kendine dönebiliyorsa. Bunu bulmak için otomatın iki kopyası aynı anda yürütülür. Tarjan algoritması, kopyaların ayrılıp yeniden buluştuğu bir döngü arar.
- **Polinom:** Aynı metin birinci döngüde kalabiliyor, ikinci döngüde kalabiliyor ve birinciden ikinciye geçebiliyorsa. Bunun için üç kopya gerekir.
- **Sınırlı:** Diğer durumlarda.

Başı sabitlenmemiş bir arama her konumda yeniden dener. Bu, desenin önüne eklenen bir döngüyle modellenir. Stack Overflow'daki `\s+$` deseninin karesel olduğu böyle anlaşılır.

65.536 karakterli bir alfabeyle otomatın iki kopyası aranamayacak kadar büyür. Bu yüzden önce desenin ayırt edemediği karakterler sınıflarda birleştirilir. `/[a-z]+\d/` için üç sınıf yeter. İki kümeyi karşılaştırmak da tek bir bit düzeyinde VE işlemine iner.

### 3. Girdiyle kanıtlamak

Belirsizlik tek başına zararsızdır: `/a+/` belirsizdir ama hemen eşleşir. Bu yüzden araç gerçek girdiler kurar (bir başlangıç, tekrarlanacak bir parça ve eşleşmeyi bozan bir son) ve bunları kendi eşleştiricisinde çalıştırır. Adım sayısı beklendiği gibi artıyorsa sorunu bildirir.

Ayrı bir eşleştirici yazılmasının nedeni, tarayıcının motorunun duraklatılamaması, sınırlanamaması ve izlenememesidir. Eşleştirici deseni küçük bir komut kümesine derler ve kendi yığınını kullanır, böylece yoğun geri izleme çağrı yığınını taşırmaz. Milisaniye yerine adım saymak da sonuçları her bilgisayarda aynı yapar.

## Testler

`npm test` 80 test çalıştırır. En değerlileri, sabit bir tohumdan üretilen binlerce rastgele desende bağımsız gerçekleştirimleri karşılaştırır:

- **Ayrıştırıcı**, yerleşik `RegExp` hangi desenleri kabul ediyorsa tam olarak onları kabul eder.
- **Eşleştirici**, yedi farklı bayrak birleşiminde yerleşik `RegExp` ile aynı eşleşmeyi ve grupları döndürür.
- **Otomat**, eşleştiricinin gezdiği yol sayısını birebir bulur.
- Her **sonuç** eşleştiriciyle sınanır: saldırılar gerçekten yavaş olmalı, doğrusal denen desenler denenen her kısa girdide hızlı kalmalıdır.

Bu testler geliştirme sırasında gerçek hatalar buldu. Örneğin yalnızca `u` bayrağıyla eşleşen üç Unicode harf çifti böyle ortaya çıktı.

## Bilinen sınırlar

- "No attack found" (saldırı bulunamadı) güvenlik kanıtı değildir. Saldırının karakterleri sezgisel olarak seçilir. 500 rastgele desenlik bir denemede, var olan saldırı 3 desende bulunamadı.
- Geri başvuruları (backreference) ve geriye bakışları (lookbehind) eşleştirici çalıştırır, ama otomat modellemez. Bu desenlere hiçbir zaman "güvenliği kanıtlandı" denmez.
- 20'den büyük sayılı tekrarlar (çok büyük desenlerde daha azı) sonsuz kabul edilir.
- Polinom derecesi orta uzunlukta girdilerle ölçülür, yüksek dereceler olduğundan düşük çıkar.
- `v` bayrağı ve `(?i:...)` gibi satır içi değiştiriciler desteklenmez.
- "Doğrusal" sonucu geri izlemeyle ilgilidir. Çok büyük sayaçlar gibi başka nedenlerle yavaş olan desenleri kapsamaz.
- Sonuçlar JavaScript'in sözdizimine ve kurallarına göredir. Diğer geri izlemeli motorlar benzer davranır, ama birebir aynı değildir.

## İlgili çalışmalar

- Weideman, van der Merwe, Berglund ve Watson, [*Analyzing Matching Time Behavior of Backtracking Regular Expression Matchers by Using Ambiguity of NFA*](https://link.springer.com/10.1007/978-3-319-40946-7_27) (2016), kuramı regex motorlarına uygular.
- [recheck](https://makenowjust-labs.github.io/recheck/), ESLint eklentisi de olan olgun bir ReDoS denetleyicisidir. Bir kod tabanını taramak için onu kullanın. Bu projenin amacı sorunu görmek ve anlamaktır.

## Lisans

[MIT](LICENSE)
