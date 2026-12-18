import { useState } from "react";
import { Pressable, Share, StyleSheet, Text, View } from "react-native";
import type { ScanResult } from "../lib/scan";
import { colors } from "./theme";

const box = (b: { x: number; y: number; width: number; height: number }) =>
  `@${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}×${Math.round(b.height)}`;

const SCRIPT_LABEL: Record<ScanResult["debug"]["script"], string> = {
  latin: "English",
  japanese: "日本語",
  chinese: "中文",
  korean: "한국어",
};

/** Collapsible view of what the OCR returned, to diagnose receipts that parse badly. */
export function OcrDebug({ debug }: { debug: ScanResult["debug"] }) {
  const [open, setOpen] = useState(false);
  const { ocr, rows, script } = debug;
  const report = [
    `SCRIPT: ${script}${ocr.languages ? `  (Vision languages: ${ocr.languages.join(", ") || "default"})` : ""}`,
    "",
    `BLOCKS (${ocr.blocks.length}) → LINES — text @ x,y w×h`,
    ...ocr.blocks.map((b, i) =>
      [`#${i} ${box(b.boundingBox)}`, ...b.lines.map((l) => `   ${box(l.boundingBox)}  ${l.text}`)].join("\n"),
    ),
    "",
    `ROWS AS PARSED (${rows.length}) — y: text`,
    ...rows.map((r) => `${r.y}: ${r.text}`),
  ].join("\n");

  return (
    <View style={styles.box}>
      <Pressable onPress={() => setOpen(!open)} style={styles.header}>
        <Text style={styles.title}>
          {open ? "▾" : "▸"} OCR output · {SCRIPT_LABEL[script]} ({ocr.blocks.length} blocks, {rows.length} rows)
        </Text>
        {open && (
          <Pressable onPress={() => Share.share({ message: report })} hitSlop={8}>
            <Text style={styles.share}>Share</Text>
          </Pressable>
        )}
      </Pressable>
      {open && (
        <Text selectable style={styles.mono}>
          {report}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 12, marginBottom: 16, backgroundColor: colors.card },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { fontSize: 14, fontWeight: "600", color: colors.muted },
  share: { fontSize: 14, fontWeight: "600", color: colors.primary },
  mono: { fontFamily: "monospace", fontSize: 11, color: colors.text, marginTop: 8 },
});
