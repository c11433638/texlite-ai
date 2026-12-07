export interface PdfSyncBox {
  page: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PdfSyncLocation {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  box: Omit<PdfSyncBox, "page"> | null;
  boxes?: PdfSyncBox[];
  sentence?: string;
}

/** Ignore layout whitespace, discretionary hyphens, accents and ligatures. */
export function normalizePdfText(text: string): string {
  return text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
