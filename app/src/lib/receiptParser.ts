/**
 * Turns on-device OCR output (text pieces + positions) into receipt fields.
 *
 * Pipeline: blocks → lines → rows (text at the same height, left to right) → field detection.
 * Pure TypeScript so it can be unit tested without a device.
 */
import { isValidISODate } from "./dates";
import { parseAmountToCents } from "./money";
import type { Category, LineItem } from "./types";

export interface OcrBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrLineInput {
  text: string;
  boundingBox: OcrBox;
}

export interface OcrBlockInput {
  text: string;
  boundingBox: OcrBox;
  /** Per-line positions, when the OCR engine provides them. */
  lines?: OcrLineInput[];
}

/** Which writing system the receipt is in — decides the OCR model and some parsing defaults. */
export type ReceiptScript = "latin" | "japanese" | "chinese" | "korean";

interface Line {
  text: string;
  x: number;
  y: number;
  h: number;
}

export interface Row {
  text: string;
  /** Vertical center, image pixels. */
  y: number;
  /** Average text height in the row — a proxy for font size. */
  h: number;
  parts: Line[];
}

export interface ParseOptions {
  /** Currency to use when the receipt doesn't show one. */
  defaultCurrency: string;
  /** How to read ambiguous dates like 03/04/2026: true = 3 April, false = March 4. */
  dayFirst: boolean;
  /** Writing system of the receipt; helps tell ¥ (yen) from ¥ (yuan). */
  script?: ReceiptScript;
  /** For rejecting implausible dates. Defaults to now. */
  today?: Date;
}

export interface ParsedReceipt {
  merchant: string;
  /** YYYY-MM-DD, or null if no date was found. */
  date: string | null;
  currency: string;
  /** null if no total could be found. */
  totalCents: number | null;
  taxCents: number | null;
  tipCents: number | null;
  category: Category;
  items: LineItem[];
  /** True when the total came from a "TOTAL"-style label rather than a best guess. */
  totalFromLabel: boolean;
}

// ---------------------------------------------------------------- text normalization

// Han, Hiragana, Katakana (incl. ー), Hangul — explicit ranges so the regex works on every JS engine.
const CJK = "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u1100-\\u11ff\\u3130-\\u318f\\uac00-\\ud7af";
/** Letters in the scripts receipts use (Latin incl. accents, Greek, Cyrillic, CJK). */
const LETTER = new RegExp(`[A-Za-z\\u00c0-\\u024f\\u0370-\\u03ff\\u0400-\\u04ff${CJK}]`, "g");
const CJK_GAP = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, "g");

/**
 * NFKC turns full-width digits/letters/￥ into ASCII and half-width katakana into normal katakana.
 * Receipts often space out CJK labels ("合　計"), so spaces between CJK characters are removed.
 */
export function normalizeText(s: string): string {
  return s.normalize("NFKC").replace(CJK_GAP, "").trim();
}

// ---------------------------------------------------------------- layout

/** Flattens OCR blocks into lines with positions. Uses per-line boxes when available. */
export function blocksToLines(blocks: OcrBlockInput[]): Line[] {
  const lines: Line[] = [];
  for (const b of blocks) {
    if (b.lines?.length) {
      for (const l of b.lines) {
        const text = normalizeText(l.text);
        if (text) lines.push({ text, x: l.boundingBox.x, y: l.boundingBox.y + l.boundingBox.height / 2, h: l.boundingBox.height });
      }
      continue;
    }
    // No per-line boxes: split the paragraph and estimate each line's position.
    const texts = b.text.split(/\r?\n/);
    const lh = b.boundingBox.height / texts.length;
    texts.forEach((raw, i) => {
      const text = normalizeText(raw);
      if (text) lines.push({ text, x: b.boundingBox.x, y: b.boundingBox.y + lh * i + lh / 2, h: lh });
    });
  }
  return lines;
}

/** Groups lines printed at the same height into rows, ordered top to bottom, parts left to right. */
export function groupRows(lines: Line[]): Row[] {
  const sorted = [...lines].sort((a, b) => a.y - b.y);
  const rows: Row[] = [];
  for (const line of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(line.y - row.y) < Math.min(row.h, line.h) * 0.6) {
      row.parts.push(line);
      const n = row.parts.length;
      row.y = (row.y * (n - 1) + line.y) / n;
      row.h = (row.h * (n - 1) + line.h) / n;
    } else {
      rows.push({ text: "", y: line.y, h: line.h, parts: [line] });
    }
  }
  for (const row of rows) {
    row.parts.sort((a, b) => a.x - b.x);
    row.text = row.parts.map((p) => p.text).join("  ").replace(CJK_GAP, "");
  }
  return rows;
}

// ---------------------------------------------------------------- amounts

/** Currencies whose amounts are written without decimals. */
const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);

// 12.40  1,234.56  1.234,56  -3.00  3.00- : exactly two decimals, so phone numbers and times
// aren't mistaken for prices; lookarounds reject dates like 26.11.2026.
const DECIMAL_RE = /(?<![\d.,])(-?)((?:\d{1,3}(?:[.,]\d{3})+|\d+)[.,]\d{2})(?!\d|[.,]\d)(-?)/g;
// Whole amounts for yen/won: ¥150  ¥1,234  150円  1,000원  — or a bare number ending the row.
const INTEGER_RE = /(?<![\d.,:/\-])(-?)([¥₩]\s?)?(\d{1,3}(?:,\d{3})+|\d{1,7})(?![\d.,:/%\-])(\s?[円원])?/g;
// Marks printed after prices on Japanese receipts (reduced tax rate, tax-exempt, etc.).
const TRAILING_MARKS = /^[\s※*＊軽外内非税A-Za-z)）]*$/;

/** All amounts in a row, in minor units ×100 (¥150 → 15000, $12.40 → 1240). */
export function findAmounts(text: string, zeroDecimal = false): number[] {
  const found: { index: number; cents: number }[] = [];
  for (const m of text.matchAll(DECIMAL_RE)) {
    const cents = parseAmountToCents(m[2]);
    if (cents != null) found.push({ index: m.index ?? 0, cents: m[1] || m[3] ? -cents : cents });
  }
  if (zeroDecimal) {
    for (const m of text.matchAll(INTEGER_RE)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const marked = Boolean(m[2] || m[4]);
      const endsRow = TRAILING_MARKS.test(text.slice(end));
      if (!marked && !endsRow) continue;
      if (found.some((f) => Math.abs(f.index - start) < m[0].length)) continue;
      const value = Number(m[3].replace(/,/g, ""));
      found.push({ index: start, cents: (m[1] ? -value : value) * 100 });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.cents);
}

// Labels, strongest first. Matched case-insensitively against the whole row.
const TOTAL_LABELS: RegExp[] = [
  /grand\s*total|total\s*(?:due|to\s*pay|payable|amount)|amount\s*(?:due|payable|paid)|balance\s*due|total\s*a\s*pagar|montant\s*total|gesamtbetrag|総合計|お会計|ご請求|お支払金額|お支払合計|実付|实付|应付|합계금액|결제금액/i,
  /\btotal\b|\btotale\b|\bsumme\b|\bgesamt\b|\bimporte\b|\btot\b|合計|合计|總計|总计|総額|합계/i,
];
const NOT_TOTAL =
  /sub\s*-?\s*total|subtot|total\s*(?:items?|qty|quantity|savings?|discount|tax|vat)|items?\s*total|you\s*saved|savings|before\s*tax|excl|小計|小计|対象|点数|件数/i;
const NOT_PRICE =
  /change|cash\s*tend|tendered|cash\b|\bpaid\s*cash|points|balance\s*(?:remaining|left)|rounding|お預り|お預かり|預り|お釣り|お釣|おつり|釣銭|找零|找赎|收款|实收|거스름|받은금액|ポイント/i;
const TAX_LABEL = /\b(?:sales\s*)?tax\b|\bvat\b|\bgst\b|\bhst\b|\bpst\b|\bqst\b|\btva\b|\bmwst\b|\biva\b|消費税|税額|税等|税金|税额|부가세|세액/i;
const TIP_LABEL = /\btip\b|gratuity|service\s*charge|小费|サービス料|봉사료/i;
const SUBTOTAL_LABEL = /sub\s*-?\s*total|subtot|小計|小计|소계/i;

interface Ctx {
  rows: Row[];
  zd: boolean;
}

function lastAmount(ctx: Ctx, row: Row | undefined): number | null {
  if (!row) return null;
  const a = findAmounts(row.text, ctx.zd);
  return a.length ? a[a.length - 1] : null;
}

function findLabeled(ctx: Ctx, label: RegExp, exclude?: RegExp): number | null {
  const { rows } = ctx;
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i].text;
    if (!label.test(t) || (exclude && exclude.test(t))) continue;
    const a = lastAmount(ctx, rows[i]) ?? lastAmount(ctx, rows[i + 1]);
    if (a != null) return a;
  }
  return null;
}

function findTotal(ctx: Ctx): { cents: number | null; fromLabel: boolean } {
  const { rows } = ctx;
  for (const label of TOTAL_LABELS) {
    // The bottom-most labeled total wins (e.g. after discounts), but only if it's positive.
    for (let i = rows.length - 1; i >= 0; i--) {
      const t = rows[i].text;
      if (!label.test(t) || NOT_TOTAL.test(t) || NOT_PRICE.test(t)) continue;
      // Amount on the same row, or right below the label when the amount wraps.
      const a = lastAmount(ctx, rows[i]) ?? lastAmount(ctx, rows[i + 1]);
      if (a != null && a > 0) return { cents: a, fromLabel: true };
    }
  }
  const sub = findLabeled(ctx, SUBTOTAL_LABEL);
  if (sub != null) {
    // Many receipts (e.g. in Japan) print prices including tax, so the tax is not added on top.
    const taxIncluded = rows.some((r) => /内税|税込|うち消費税|内消費税|含税/.test(r.text));
    const tax = taxIncluded ? 0 : findLabeled(ctx, TAX_LABEL, NOT_TOTAL);
    return { cents: sub + (tax ?? 0), fromLabel: true };
  }

  // Fallback: the largest price on the receipt, ignoring cash tendered / change lines.
  let best: number | null = null;
  for (const r of rows) {
    if (NOT_PRICE.test(r.text)) continue;
    for (const a of findAmounts(r.text, ctx.zd)) if (a > 0 && (best == null || a > best)) best = a;
  }
  return { cents: best, fromLabel: false };
}

// ---------------------------------------------------------------- dates

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const s = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isValidISODate(s) ? s : null;
}

export function findDate(text: string, dayFirst: boolean, today = new Date()): string | null {
  const candidates: string[] = [];
  const push = (s: string | null) => s && candidates.push(s);

  for (const m of text.matchAll(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) push(iso(+m[1], +m[2], +m[3]));
  for (const m of text.matchAll(/(20\d{2})\s*[年년]\s*(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]/g)) push(iso(+m[1], +m[2], +m[3]));
  // Japanese era: 令和8年 = 2026 (Reiwa 1 = 2019).
  for (const m of text.matchAll(/(?:令和|R)\s*(\d{1,2})\s*[年.\/]\s*(\d{1,2})\s*[月.\/]\s*(\d{1,2})/g)) push(iso(2018 + +m[1], +m[2], +m[3]));
  for (const m of text.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g)) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12) push(iso(y, b, a));
    else if (b > 12) push(iso(y, a, b));
    else push(dayFirst ? iso(y, b, a) : iso(y, a, b));
  }
  const mon = "(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?";
  for (const m of text.matchAll(new RegExp(`\\b${mon}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi")))
    push(iso(+m[3], MONTHS[m[1].toLowerCase()], +m[2]));
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+${mon}[\\s-,]+(\\d{4}|\\d{2})\\b`, "gi")))
    push(iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]));

  const max = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const maxIso = `${max.getFullYear()}-${String(max.getMonth() + 1).padStart(2, "0")}-${String(max.getDate()).padStart(2, "0")}`;
  return candidates.find((c) => c >= "2000-01-01" && c <= maxIso) ?? null;
}

// ---------------------------------------------------------------- currency

const DOLLAR_CURRENCIES = new Set(["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN", "TWD"]);
const CODE_RE = /\b(USD|EUR|GBP|CNY|RMB|JPY|CAD|AUD|NZD|CHF|SGD|HKD|INR|KRW|MXN|TWD|SEK|NOK|DKK|PLN|BRL)\b/;

export function findCurrency(text: string, fallback: string, script?: ReceiptScript): string {
  const code = text.match(CODE_RE)?.[1];
  if (code) return code === "RMB" ? "CNY" : code;
  if (/円/.test(text)) return "JPY";
  if (/원|₩/.test(text)) return "KRW";
  if (/元/.test(text)) return "CNY";
  if (/€/.test(text)) return "EUR";
  if (/£/.test(text)) return "GBP";
  if (/₹/.test(text)) return "INR";
  if (/¥/.test(text)) {
    if (script === "japanese" || fallback === "JPY") return "JPY";
    if (script === "chinese" || fallback === "CNY") return "CNY";
    return "JPY";
  }
  if (/\$/.test(text)) return DOLLAR_CURRENCIES.has(fallback) ? fallback : "USD";
  if (script === "japanese") return "JPY";
  if (script === "korean") return "KRW";
  return fallback;
}

// ---------------------------------------------------------------- merchant

const NOT_MERCHANT =
  /receipt|invoice|welcome|thank|\btel\b|phone|fax|www\.|\.com|\.co\.|https?:|@|store\s*#|\bstore\s*\d|cashier|register|order\s*#|table|guest|領収|レシート|ありがと|いらっしゃいませ|電話|登録番号|責任者|担当|发票|收据|欢迎|谢谢|영수증|감사/i;
const ADDRESS =
  /\b\d+\s+\w+.*\b(st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|hwy|suite|ste)\b|\b[A-Z]{2}\s+\d{5}\b|〒|\d+-\d+-\d+|[都道府県].*[区市町村]|[省市].*[区路街号]/i;

function findMerchant(ctx: Ctx): string {
  const candidates: Row[] = [];
  for (const r of ctx.rows.slice(0, 8)) {
    const t = r.text.trim();
    const letters = (t.match(LETTER) ?? []).length;
    if (letters < 2 || letters < t.replace(/\s/g, "").length * 0.5) continue;
    if (NOT_MERCHANT.test(t) || ADDRESS.test(t) || findAmounts(t, ctx.zd).length) continue;
    candidates.push(r);
    if (candidates.length === 3) break;
  }
  if (!candidates.length) return "";
  // The store name is usually the biggest text near the top.
  const best = candidates.reduce((a, b) => (b.h > a.h * 1.25 ? b : a));
  return tidyName(best.text);
}

function tidyName(s: string): string {
  const t = s.replace(/\s{2,}/g, " ").trim();
  if (t === t.toUpperCase() && /[A-Z]/.test(t)) {
    return t.toLowerCase().replace(/(^|[\s&-])([a-z\u00e0-\u024f])/g, (_, p, c) => p + c.toUpperCase());
  }
  return t;
}

// ---------------------------------------------------------------- items

const NOT_ITEM = new RegExp(
  [TOTAL_LABELS[0].source, TOTAL_LABELS[1].source, SUBTOTAL_LABEL.source, TAX_LABEL.source, TIP_LABEL.source, NOT_PRICE.source,
    "visa|mastercard|amex|debit|credit|card|auth|approval|ref\\s*#|対象|点数|件数|クレジット|電子マネー|割引|値引"].join("|"),
  "i",
);

function findItems(ctx: Ctx): LineItem[] {
  const { rows } = ctx;
  const end = rows.findIndex((r) => SUBTOTAL_LABEL.test(r.text) || TOTAL_LABELS.some((l) => l.test(r.text)));
  const body = end === -1 ? rows : rows.slice(0, end);
  const items: LineItem[] = [];
  for (const r of body) {
    if (NOT_ITEM.test(r.text) || ADDRESS.test(r.text)) continue;
    const price = lastAmount(ctx, r);
    if (price == null) continue;
    let name = r.text.replace(DECIMAL_RE, " ");
    if (ctx.zd) name = name.replace(/[¥₩]\s?[\d,]+|[\d,]+\s?[円원]/g, " ").replace(/\s[\d,]+\s*[※*軽外内非]*\s*$/, " ");
    name = name.replace(/[$€£¥]/g, " ");
    let quantity = 1;
    const q = name.match(/^\s*(\d{1,3})\s*(?:x|@|×|個|点)\s*/i) ?? name.match(/\s(\d{1,3})\s*(?:x|@|×|個|点)\s*$/i);
    if (q) {
      quantity = +q[1];
      name = name.replace(q[0], " ");
    }
    name = name
      .replace(/^\s*\d{1,3}\s*[:：.]\s*/, "") // department codes like "5:"
      .replace(/[※*軽外内非]+\s*$/, "")
      .replace(/\s+[A-Z]$/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    if ((name.match(LETTER) ?? []).length < 2) continue;
    items.push({ name, quantity, priceCents: price });
  }
  return items;
}

// ---------------------------------------------------------------- category

const CATEGORY_KEYWORDS: [Category, RegExp][] = [
  ["Dining", /restaurant|cafe|café|coffee|starbucks|mcdonald|burger|pizza|sushi|ramen|grill|bistro|diner|kitchen|bakery|tea\b|bar\b|pub\b|kfc|subway|chipotle|taco|noodle|server:|table\s*\d|gratuity|レストラン|カフェ|珈琲|コーヒー|食堂|居酒屋|ラーメン|寿司|すし|そば|うどん|焼肉|ベーカリー|パン|餐|饭|咖啡|茶|식당|카페/i],
  ["Groceries", /grocery|supermarket|market|foods?\b|mart\b|costco|aldi|lidl|kroger|safeway|trader\s*joe|whole\s*foods|tesco|sainsbury|carrefour|publix|albertsons|wegmans|h-?e-?b|produce|スーパー|マート|ストア|セブン|ローソン|ファミリーマート|イオン|業務|食品|超市|生鲜|마트|편의점/i],
  ["Transport", /fuel|petrol|gasoline|gas\s*station|diesel|shell|chevron|exxon|mobil|\bbp\b|texaco|parking|uber|lyft|taxi|metro|transit|toll|ガソリン|駐車|タクシー|鉄道|JR|加油|停车|주유|주차|택시/i],
  ["Health", /pharmacy|drug|cvs|walgreens|rite\s*aid|boots|clinic|dental|medical|hospital|optical|rx\b|薬局|薬|ドラッグ|病院|クリニック|歯科|药|약국|병원/i],
  ["Utilities", /electric|utility|water\s*bill|internet|broadband|telecom|mobile\s*plan|verizon|at&t|t-mobile|comcast|電気料金|水道|ガス料金|电费|水费/i],
  ["Entertainment", /cinema|movie|theat(?:er|re)|ticket|concert|museum|bowling|arcade|steam|netflix|spotify|映画|劇場|カラオケ|美術館|电影|영화/i],
  ["Travel", /hotel|motel|\binn\b|resort|airline|airport|airways|hostel|booking|expedia|airbnb|ホテル|旅館|空港|酒店|호텔/i],
  ["Shopping", /store|shop|boutique|outlet|mall|target|walmart|ikea|amazon|best\s*buy|apparel|clothing|electronics|home\s*depot|百貨店|ユニクロ|無印|ダイソー|電機|電器|家電|電商|パーツ|商店|商场|백화점/i],
];

export function guessCategory(merchant: string, fullText: string): Category {
  for (const [cat, re] of CATEGORY_KEYWORDS) if (re.test(merchant)) return cat;
  let best: Category = "Other";
  let bestScore = 0;
  for (const [cat, re] of CATEGORY_KEYWORDS) {
    const score = (fullText.match(new RegExp(re.source, "gi")) ?? []).length;
    if (score > bestScore) {
      best = cat;
      bestScore = score;
    }
  }
  return best;
}

// ---------------------------------------------------------------- entry point

export function parseReceipt(blocks: OcrBlockInput[], opts: ParseOptions): ParsedReceipt {
  const rows = groupRows(blocksToLines(blocks));
  const fullText = rows.map((r) => r.text).join("\n");
  const currency = findCurrency(fullText, opts.defaultCurrency, opts.script);
  const ctx: Ctx = { rows, zd: ZERO_DECIMAL.has(currency) };
  const merchant = findMerchant(ctx);
  const total = findTotal(ctx);
  return {
    merchant,
    date: findDate(fullText, opts.dayFirst, opts.today),
    currency,
    totalCents: total.cents,
    taxCents: findLabeled(ctx, TAX_LABEL, NOT_TOTAL),
    tipCents: findLabeled(ctx, TIP_LABEL),
    category: guessCategory(merchant, fullText),
    items: findItems(ctx),
    totalFromLabel: total.fromLabel,
  };
}
