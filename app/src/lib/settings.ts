import type { SQLiteDatabase } from "expo-sqlite";
import { getSetting, setSetting } from "./db";
import type { ReceiptScript } from "./receiptParser";
import type { WeekStart } from "./reports";

export interface Settings {
  currency: string;
  weekStartsOn: WeekStart;
  /** Writing system of most receipts; picks the OCR model. Japanese/Chinese/Korean also read English. */
  receiptScript: ReceiptScript;
}

const SCRIPTS: ReceiptScript[] = ["latin", "japanese", "chinese", "korean"];

/** Guess from the phone's language: ja → Japanese, zh → Chinese, ko → Korean, otherwise Latin. */
export function defaultScript(): ReceiptScript {
  const lang = new Intl.DateTimeFormat().resolvedOptions().locale.slice(0, 2).toLowerCase();
  return lang === "ja" ? "japanese" : lang === "zh" ? "chinese" : lang === "ko" ? "korean" : "latin";
}

export const DEFAULT_SETTINGS: Settings = {
  currency: "USD",
  weekStartsOn: 1,
  receiptScript: "latin",
};

export async function loadSettings(db: SQLiteDatabase): Promise<Settings> {
  const [currency, weekStartsOn, receiptScript] = await Promise.all([
    getSetting(db, "currency"),
    getSetting(db, "weekStartsOn"),
    getSetting(db, "receiptScript"),
  ]);
  return {
    currency: currency ?? DEFAULT_SETTINGS.currency,
    weekStartsOn: weekStartsOn === "0" ? 0 : 1,
    receiptScript: SCRIPTS.includes(receiptScript as ReceiptScript) ? (receiptScript as ReceiptScript) : defaultScript(),
  };
}

export async function saveSettings(db: SQLiteDatabase, s: Settings): Promise<void> {
  await setSetting(db, "currency", s.currency.trim().toUpperCase());
  await setSetting(db, "weekStartsOn", String(s.weekStartsOn));
  await setSetting(db, "receiptScript", s.receiptScript);
}
