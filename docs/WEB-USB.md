# Sayt orqali USB turniket (desktop dasturisiz)

Kassa kompyuterida sayt (Vercel) **Chrome yoki Edge**'da doim ochiq turadi. Arduino USB adapter
(`hardware/usb-adapter`) shu kompyuterga ulanadi. Sayt adapterdan kelgan har bir o'tishni
to'g'ridan-to'g'ri serverga (`/api/turnstile-events`) yuboradi. Smena telefondan ham ochilishi mumkin.

```
 Turniket ──PASS──► Arduino Nano ──USB──► Kassa kompyuteri: Chrome'da sayt ──HTTPS──► Vercel ──► Supabase ──► Telegram bot
```

## Bir martalik sozlash (kassa kompyuterida)

1. Arduino'ni yig'ing va dasturini yozing: [DESKTOP.md → 3-bo'lim](DESKTOP.md#3-turniketni-kompyuterga-ulash)
   (sxema va Arduino dasturi bir xil).
2. Kassa kompyuterida Chrome'da saytni oching va **admin** bilan kiring.
3. **Sozlamalar → USB turniket (shu kompyuter) → «Shu kompyuterni sozlash»** tugmasini bosing.
   Ikkala turniket uchun yangi token yaratilib, faqat shu brauzerda saqlanadi.
4. Adapterni USB'ga ulang → **«Ulash»** → ro'yxatdan adapterni (USB-SERIAL CH340 / Arduino) tanlang.
5. Turniketdan bir marta o'ting: «Oxirgi o'tish — hozirgina» va botda +1 chiqishi kerak.
   Erkaklar ayol bo'lib sanalsa, **«Kirishlarni almashtirish»**.
6. Endi admin hisobidan chiqib, kassir hisobi bilan kirsangiz ham sanash davom etadi.

## Har kuni ishlashi uchun

* Chrome'dagi sayt oynasi **yopilmasin**. Boshqa sahifaga o'tish mumkin; oyna yopilsa, sanash to'xtaydi.
* Kompyuter uyquga ketmasin: Windows → Quvvat → «Uyqu: hech qachon».
* Chrome → Sozlamalar → **Ishga tushganda** → «Ma'lum sahifani ochish» → sayt manzili.
  Chrome'ni Windows bilan birga ochish: `Win + R` → `shell:startup` → shu papkaga Chrome yorlig'ini qo'ying.
* Chrome → Sozlamalar → Unumdorlik → **«Bu saytlarni doim faol saqlash»** ro'yxatiga saytni qo'shing.
* Adapter uzilsa yoki ulanmagan bo'lsa, har bir sahifada qizil ogohlantirish chiqadi: «Ulash» tugmasini bosing.
  Kompyuter qayta yonganda adapter odatda o'zi ulanadi. Arzon (CH340) Nano'larda ba'zan bir marta «Ulash»ni bosish kerak bo'ladi.

## Ishonchlilik

* Sayt o'tishni avval shu kompyuterda saqlaydi, keyin adapterga «saqladim» (ACK) deydi. Internet uzilsa,
  o'tishlar navbatda turadi va internet qaytganda o'zi yuboriladi (sahifa yangilansa ham yo'qolmaydi).
* Bir o'tish ikki marta sanalmaydi: server har bir o'tishni `(qurilma, event_id)` bo'yicha tekshiradi.
* Sayt adapter ulangan paytda har 30 soniyada ikkala turniketni «Onlayn» deb belgilaydi.
* Bitta adapterni bir vaqtda faqat bitta oyna ishlatadi. Sayt ikkinchi oynada ochilsa, u yerda «Adapter band» chiqadi.
* Desktop dastur (.exe) bilan bir vaqtda ishlatmang: bitta kompyuterda yo sayt, yo dastur.
