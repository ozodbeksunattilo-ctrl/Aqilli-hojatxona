# Smart Restroom — kassa kompyuteri uchun desktop dastur

Dastur kassadagi Windows kompyuterga o'rnatiladi. Hamma ma'lumot shu kompyuterda saqlanadi
(SQLite), internet uzilsa ham sanash to'xtamaydi. Admin uzoqdan **Telegram bot** orqali
hamma narsani ko'radi va xabar oladi.

```
 3 oyoqli turniket ──"o'tdi" signali──► USB adapter (Arduino Nano) ──USB──► Kassa kompyuteri
                                                                             │  Smart Restroom dasturi
                                                                             │  • xodim smenani ochadi/yopadi
                                                                             │  • admin paneli (dashboard)
                                                                             └──► Telegram bot (admin)
```

## 1. O'rnatish

1. `release/SmartRestroom-Setup-1.0.0.exe` faylini kassa kompyuteriga ko'chiring va ishga tushiring.
2. Dastur o'zi 4 ta hisob yaratadi:
   * admin — login **admin**, parol **admin123**
   * 3 ta smena — login **smena1**, **smena2**, **smena3**, parol **smena123**

   Darhol **Xodimlar → … → Parolni tiklash** orqali hamma parollarni almashtiring.
3. Kerak bo'lsa **Xodimlar** bo'limida yana xodim qo'shasiz yoki ismini o'zgartirasiz.
4. Dastur Windows bilan birga o'zi ishga tushadi (Sozlamalar → Shu kompyuter).
   Oynani yopsangiz ham dastur soat yonida (tray) ishlab turadi, sanash va bot to'xtamaydi.
   To'liq chiqish uchun: tray ikonkasi → o'ng tugma → «Dasturdan chiqish».

Klavishlar: **F11** — to'liq ekran, **F5** — oynani yangilash.

Ma'lumotlar: `%APPDATA%\Smart Restroom\data\smart-restroom.db`.
Har kuni avtomatik zaxira nusxa: `%APPDATA%\Smart Restroom\backups\` (oxirgi 30 kun).

## 2. Telegram bot

1. **Sozlamalar → Telegram bot** bo'limiga @BotFather bergan tokenni qo'ying va «Tokenni saqlash»ni bosing.
2. Admin bo'ladigan odam Telegramda botni ochib **Start** bosadi.
3. U dasturdagi ro'yxatda paydo bo'ladi, shunda **«Admin qilish»** tugmasini bosasiz (odatda 1–2 kishi).
   Dasturda oldindan hech kim admin emas — adminlarni har bir xaridor o'zi qo'shadi.

Botda admin istalgan payt ko'ra oladi (pastdagi tugmalar):

| Tugma | Nima ko'rsatadi |
|---|---|
| 📊 Bugun | bugun jami nechta odam kirgani (🚹/🚺) va bugungi **hamma smenalar**: kim, qachondan qachongacha, qancha ishladi, nechta odam kirdi |
| 🟢 Hozirgi smena | kim smenada, qachondan beri, hozircha nechta odam kirgan; «Smenani yopish» tugmasi |
| 📅 Hisobot | bugun / kecha / shu hafta / shu oy / o'tgan oy: jami, kunlar bo'yicha, har bir xodim bo'yicha |
| 👥 Xodimlar | xodimlar ro'yxati; ismni bossangiz, o'sha xodimning (masalan Asqar) bugun/hafta/oy natijasi va oxirgi smenalari chiqadi |
| 🗂 Oxirgi smenalar | oxirgi 10 ta smena |
| ⚙️ Turniket | turniketlar ishlayaptimi, oxirgi o'tish qachon bo'lgan |

Bot o'zi yuboradigan xabarlar:
* 🟢 **Smena boshlandi**: kim va qachon ochdi.
* 🔴 **Smena yopildi**: kim yopdi, qachondan qachongacha, qancha ishladi, nechta erkak va ayol kirdi, jami.
* 🌙 **Kunlik hisobot**: belgilangan soatda (standart 23:00).
* ⚠️ **Smena ochilmagan**: smena yo'q paytda turniketdan odam o'tsa (15 daqiqada ko'pi bilan 1 marta).
* 🔌 **Turniket uzildi** / ✅ **qayta ulandi**: USB adapter 1 daqiqadan ko'p uzilib qolsa.

Internet bo'lmasa xabarlar navbatda turadi va internet qaytganda yuboriladi.

**Bot 24/7 ishlaydi (kompyuter o'chiq bo'lsa ham).** Dastur har 10 soniyada bot ma'lumotlarini
bulutga (Vercel, `https://aqilli-hojatxona.vercel.app/api/sync`) yuboradi va boshliqning savollariga
bulut javob beradi. Kassa kompyuteri o'chiq yoki internetsiz bo'lsa ham bot javob beradi — faqat
oxirgi holatni ko'rsatadi va «Kassa kompyuteri oflayn — ma'lumot HH:MM holatida» deb yozadi.
«Smenani yopish» tugmasi faqat kompyuter onlayn bo'lganda ishlaydi.
Bulut 2 daqiqadan ko'p ochilmasa, dastur botni o'zi qabul qila boshlaydi (long polling).

> Bot faqat **bitta kassa kompyuterida** ishlashi kerak. Bir xil tokenni ikkita kompyuterga
> qo'ysangiz, ikkalasi ham bulutga yozib, bir-birining ma'lumotini almashtiradi.

## 3. Turniketni kompyuterga ulash

### LAN orqali (Dahua kontrolleri bor turniket)
Turniketda Dahua kontrolleri bo'lsa (masalan **DHI-ASI2212J**: ko'k chiroqli qora karta o'quvchi),
Arduino kerak emas: kontroller LAN kabel bilan kassa kompyuteriga ulanadi.

1. Kontroller IP manzilini bilib oling (bizda erkaklar turniketi: `192.168.1.210`).
2. Kompyuterning Ethernet ulanishiga shu tarmoqdan manzil bering. Administrator PowerShell'da:
   `New-NetIPAddress -InterfaceAlias Ethernet -IPAddress 192.168.1.250 -PrefixLength 24`
   (Wi-Fi internetga ta'sir qilmaydi).
3. Dasturda **Sozlamalar → Turniket ulanishi → LAN (Dahua)**: turniket IP manzili, login (`admin`) va
   kontroller parolini yozib, **«Saqlash va ulash»** ni bosing. Bir necha soniyada «Ulangan» chiqadi.

Nima sanaladi: kontroller **qabul qilgan har bir karta** = 1 tashrif. Rad etilgan karta va pult/tugma
bilan ochish sanalmaydi, faqat jurnalga yoziladi. Kontroller har bir kartani o'z xotirasida saqlaydi,
shuning uchun kompyuter o'chiq yoki kabel uzilgan paytdagi kartalar ham keyin (ulanganda) sanaladi.
Birinchi ulanishda kontrollerdagi eski yozuvlar sanalmaydi.

> Parol noto'g'ri bo'lsa, dastur qayta urinmaydi (Dahua bir necha xato urinishdan keyin akkauntni
> bloklaydi). To'g'ri parolni yozib, yana «Saqlash va ulash» ni bosing.

### USB adapter orqali: qanday ishlaydi
Kassir pul olgach pultdagi tugmani bosadi, turniketda yashil strelka yonadi, odam o'tganda
planka 120° aylanadi. Turniket platasi har bir **to'liq aylanish** uchun «o'tdi» (PASS) signalini beradi.
Dastur faqat shu signalni sanaydi. **Pultdagi tugmani bosish sanalmaydi**: tugma bosilib, odam
o'tmasa, hech narsa qo'shilmaydi.

### Kerakli narsalar (bir to'plam ikkala turniket uchun)
| Nima | Soni | Taxminiy narxi |
|---|---|---|
| Arduino Nano (CH340) + USB kabel | 1 | 50–70 ming so'm |
| PC817 optojuftlik (optocoupler) moduli | 2 | 10 ming so'm |
| 2,2 kΩ rezistor (agar modulda bo'lmasa) | 2 | — |
| Ikki tomirli kabel (turniketdan adaptergacha) | kerakli uzunlik | — |

### 1-qadam: turniket platasidan signal topish (usta bilan)
Turniket qopqog'ini ochib, boshqaruv platasidan quyidagi klemmalardan birini toping:
`PASS`, `COUNT`, `OUT`, `PASS-A / PASS-B`, `Feedback`, `Counter`. Bu «o'tish tugadi» chiqishi.
Multimetr bilan tekshiring: tinch holatda kuchlanish bitta, odam o'tganda qisqa muddat o'zgaradi.

Bilib olish kerak:
1. Signal kuchlanishi (5 / 12 / 24 V) yoki «quruq kontakt» (rele).
2. Bir marta o'tishda nechta impuls keladi (odatda 1): 10 marta o'tib sanang.
3. Teskari aylantirganda ham signal keladimi? Kelsa, faqat bitta yo'nalish chiqishini (`PASS-A`) oling.

> Signal **hech qachon** to'g'ridan-to'g'ri Arduino'ga ulanmaydi, faqat optojuftlik orqali.

### 2-qadam: ulash sxemasi
```
Turniket (erkaklar)  PASS ──[2,2 kΩ]──► PC817 (+)        PC817 kollektor ──► Arduino D2
                     GND  ────────────► PC817 (−)        PC817 emitter   ──► Arduino GND

Turniket (ayollar)   PASS ──[2,2 kΩ]──► PC817 (+)        PC817 kollektor ──► Arduino D3
                     GND  ────────────► PC817 (−)        PC817 emitter   ──► Arduino GND

Rele turidagi (quruq kontakt) chiqish bo'lsa: kontaktning bir uchi → D2 (yoki D3), ikkinchisi → GND.
Arduino ──USB──► kassa kompyuteri (quvvat ham USB'dan oladi)
```

### 3-qadam: Arduino'ga dastur yozish
1. Arduino IDE'ni o'rnating (arduino.cc).
2. `hardware/usb-adapter/usb-adapter.ino` faylini oching.
3. Fayl boshidagi sozlamalarni 1-qadam natijasiga moslang:
   `PULSES_PER_PASSAGE` (impulslar soni), `PASSAGE_ACTIVE_LOW`.
4. Tools → Board → **Arduino Nano**, Processor → **ATmega328P (Old Bootloader)** (xitoy Nano uchun), Port → COM…
5. **Upload** tugmasini bosing.

### 4-qadam: dasturda yoqish
**Qurilmalar → Turniket ulanishi → USB adapter**, port **Avtomatik**. Bir necha soniyada «Ulangan» chiqadi.
Turniketdan bir marta o'ting: «Oxirgi o'tish — hozirgina» bo'lishi kerak.
Erkaklar ayol bo'lib sanalsa, **«Kirishlarni almashtirish»** tugmasini bosing.

Turniket hali ulanmagan bo'lsa, **Simulyator (sinov)** rejimini tanlang. Unda tugmalar orqali sinab ko'rish mumkin
(bunday o'tishlar «sinov» deb belgilanadi). Haqiqiy ishga o'tishdan oldin **USB adapter** rejimiga qaytaring.

### Ishonchlilik
* Adapter har bir o'tishni kompyuter «saqladim» (ACK) demaguncha har soniyada qayta yuboradi.
  Takroriy xabar ikki marta sanalmaydi.
* USB kabel uzilsa, dastur 5 soniyada qayta ulanadi, adminga Telegramda xabar boradi.
* Kompyuter o'chiq paytda turniket pult bilan ochilsa, o'sha o'tishlar sanalmaydi. Shuning uchun kompyuter
  doim yoniq bo'lishi va dastur Windows bilan birga ishga tushishi kerak.

## 4. Dasturchilar uchun

```bash
pnpm install
pnpm desktop:dev     # Vite + Electron (hot reload UI). Token .env dagi TELEGRAM_BOT_TOKEN dan olinadi
pnpm desktop         # yig'ib, ishga tushirish
pnpm dist:win        # release/SmartRestroom-Setup-<versiya>.exe
pnpm test:unit       # tests/unit/desktop-core.test.ts — smenalar, sanash, bot matnlari
```

| Fayl | Vazifasi |
|---|---|
| `electron/main.ts` | oyna, tray, avtomatik ishga tushish, zaxira, IPC |
| `electron/core.ts` | smenalar, sanash, statistika, xodimlar (SQLite) |
| `electron/turnstile.ts` | USB adapter bilan aloqa (serial, avtomatik qayta ulanish) |
| `electron/telegram.ts` | Telegram bot (long polling) va xabarlar navbati |
| `electron/cloud.ts` | botni bulutga (Vercel `api/sync.ts` → `api/telegram-bot.ts`) ulash |
| `src/services/desktopBackend.ts` | React UI → IPC |
| `hardware/usb-adapter/` | Arduino dasturi |
