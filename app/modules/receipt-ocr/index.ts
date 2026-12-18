import { requireNativeModule } from "expo-modules-core";

export type OcrScript = "latin" | "japanese" | "chinese" | "korean";

export interface OcrBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrLine {
  text: string;
  boundingBox: OcrBox;
}

export interface OcrBlock {
  text: string;
  boundingBox: OcrBox;
  lines: OcrLine[];
}

export interface OcrResult {
  text: string;
  blocks: OcrBlock[];
  /** iOS only: the Vision recognition languages that were actually used, e.g. ["ja-JP", "en-US"]. */
  languages?: string[];
}

interface ReceiptOcrNative {
  recognizeText(uri: string, script: OcrScript): Promise<OcrResult>;
}

const native = requireNativeModule<ReceiptOcrNative>("ReceiptOcr");

/**
 * Reads text from a local image on the device.
 * Boxes are in the original image's pixel coordinates, top-left origin.
 */
export function recognizeText(uri: string, script: OcrScript): Promise<OcrResult> {
  return native.recognizeText(uri, script);
}
