# Receiptable

A mobile app that photographs receipts, reads them **on the phone**, stores what you spent
locally, and builds weekly and monthly spending reports.

No server, no API key and no cost per scan: text recognition runs on the phone through a small
local Expo module, [`app/modules/receipt-ocr`](app/modules/receipt-ocr):

- **Android:** Google ML Kit with the Latin, Japanese, Chinese and Korean models bundled in the app.
- **iOS:** Apple Vision with English, Japanese, Chinese and Korean.

Pick the receipt language in **Settings → Receipt language** (the default follows the phone's language).
The Japanese, Chinese and Korean models also read English letters and numbers. Photos and data never
leave the device.

```
camera / photo library
  → resize (≤2048px)
  → on-device OCR in the chosen language: text lines + their positions on the photo
  → receipt parser (src/lib/receiptParser.ts)
      rebuild printed rows from positions → find total, date, store, currency, tax, tip, items, category
  → review & edit screen → SQLite
  → weekly / monthly reports, CSV export
```

## Features

- **Scan**: take a photo or pick one. The app fills in store, date, currency, total, tax, tip,
  category and line items, and points out anything it couldn't read so you can check it.
- **Manual entry** when there's no photo or the scan misses something.
- **Storage**: SQLite and the app's document folder, on the device only. Amounts are stored as integer cents.
- **Reports**: weekly or monthly, stepping back through earlier periods. Each shows the total,
  average per day, % change from the previous period, a per-day chart, a category breakdown,
  top stores and the receipts in that period. Other currencies are listed separately, not added in.
- **Settings**: main currency, week start (Monday/Sunday), CSV export.

## How the receipt parser works

OCR returns lines of text with boxes (x, y, width, height). The parser normalizes the text
(full-width digits and ￥ become normal ones, half-width katakana becomes normal katakana, and spaced-out
labels like `合　計` are joined), then groups text printed at the same height into rows. That pairs labels
with their amounts (e.g. `TOTAL` … `12.40`, `合計` … `¥150`) even when the columns were read separately.

- **Total**: the amount on a row labelled grand total / total / amount due (also Summe, importe,
  合計, 総合計, お会計, 合计, 总计, 합계…). Subtotal (小計), taxable-amount lines (10%対象), cash tendered
  (お預り) and change (お釣り) are skipped. If there's no label, it uses subtotal + tax (tax not added
  when prices include it, e.g. 内税), and if that's missing too, the largest price (marked as a best guess).
- **Amounts**: two-decimal prices everywhere; for yen and won also whole amounts like `¥150`, `1,000円`,
  or a bare number at the end of a row. All amounts are stored ×100 (¥150 → 15000), like cents.
- **Date**: ISO, `MM/DD/YYYY` or `DD/MM/YYYY` (ambiguous ones follow the phone's locale),
  `Nov 5, 2026`, `26 Nov 2026`, `2026年11月26日`, `令和8年11月26日`. Future dates are rejected.
- **Currency**: a printed code, or the symbol: `円` → JPY, `元` → CNY, `₩/원` → KRW, and `¥` → JPY for
  Japanese receipts or CNY for Chinese ones.
- **Store**: the biggest text among the first few rows that isn't an address, phone number, greeting or
  "領収書"-style heading.
- **Category**: keyword rules on the store name first, then on the whole receipt.
- **Items**: rows with a name and a price above the subtotal/total line, with `2 x` quantities.

The tests in `src/lib/receiptParser.test.ts` use simulated OCR output for iOS and Android.
When a real receipt is read wrongly, the fix is usually a new keyword or regex there, plus a test.

Known limits: handwritten or faded receipts read poorly; line items are best-effort; only one
language model runs per scan, so pick the one matching your receipts.

To see exactly what the OCR returned, open **OCR output** on the review screen after a scan
(it can be shared), or look for `[OCR]` in the `npx expo start` terminal.

## Running it

The OCR module is native code, so **Expo Go won't work**. You need a development build of the app,
made once (and again whenever native packages change):

```bash
cd app
npm install
```

Then either build in the cloud with EAS (no Android Studio or Xcode needed):

```bash
npx eas-cli@latest build --profile development --platform android   # or ios
```

Or build locally (needs Android Studio, or Xcode on a Mac):

```bash
npx expo run:android   # or: npx expo run:ios
```

Install that build on your phone, then start the dev server and open the app:

```bash
npx expo start
```

## Development

```bash
cd app
npm run typecheck
npm test        # receipt parser + report tests
npm run lint
```

## Project layout

```
app/src/app/            screens (Expo Router): tabs (Spending, Reports, Settings), scan modal, receipt/[id]
app/modules/receipt-ocr/ local native module: ML Kit (android/), Apple Vision (ios/), JS API (index.ts)
app/src/lib/            receiptParser.ts (OCR → receipt fields), scan.ts (OCR + parser),
                        db.ts (SQLite + migrations), reports.ts, images.ts, money.ts, dates.ts, settings.ts
app/src/components/     form, bar chart, list row, UI primitives
```
