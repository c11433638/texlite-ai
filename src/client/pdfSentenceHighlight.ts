import type { PDFDocumentProxy } from "pdfjs-dist";
import { normalizePdfText, type PdfSyncBox } from "../shared/pdfSync";

interface TextFragment {
  str: string;
  left: number;
  top: number;
  width: number;
  height: number;
  font: string;
  row: number;
}

/** SyncTeX supplies candidate lines; PDF text narrows them to sentence edges. */
export async function sentenceHighlightBoxes(
  document: PDFDocumentProxy, candidates: PdfSyncBox[], sentence?: string
): Promise<PdfSyncBox[]> {
  const rows = orderedRows(candidates);
  if (!sentence || !rows.length) return rows;
  const fragments: TextFragment[] = [];
  await Promise.all([...new Set(rows.map((box) => box.page))].map(async (number) => {
    const page = await document.getPage(number);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    for (const item of content.items) {
      if (!("str" in item) || !item.str || item.width <= 0) continue;
      const [left, baseline] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const height = item.height || Math.hypot(item.transform[2], item.transform[3]);
      const row = rows.findIndex((box) => box.page === number
        && baseline >= box.top - 2 && baseline <= box.top + box.height + 3
        && left + item.width > box.left - 1 && left < box.left + box.width + 1);
      if (row < 0) continue;
      fragments.push({ str: item.str, left, top: baseline - height * 0.85,
        width: item.width, height: height * 1.05,
        font: `${height}px ${content.styles[item.fontName]?.fontFamily || "serif"}`, row });
    }
  }));
  fragments.sort((a, b) => a.row - b.row || a.left - b.left);
  let raw = "";
  const owners: { fragment: number; offset: number }[] = [];
  fragments.forEach((fragment, index) => {
    for (let offset = 0; offset < fragment.str.length; offset++) {
      raw += fragment.str[offset];
      owners.push({ fragment: index, offset });
    }
    raw += " ";
    owners.push({ fragment: index, offset: fragment.str.length });
  });
  let normalized = "";
  const rawOffsets: number[] = [];
  for (let offset = 0; offset < raw.length;) {
    const character = String.fromCodePoint(raw.codePointAt(offset)!);
    const text = normalizePdfText(character);
    normalized += text;
    for (let index = 0; index < text.length; index++) rawOffsets.push(offset);
    offset += character.length;
  }
  const needle = normalizePdfText(sentence);
  if (!needle) return rows;
  let start = normalized.indexOf(needle);
  let end = start + needle.length;
  if (start < 0) {
    // Citations, references and formulae expand differently in TeX and PDF.
    // Match the prose at both edges, retaining the rendered content between.
    const length = Math.min(28, needle.length);
    start = normalized.indexOf(needle.slice(0, length));
    const suffix = start < 0 ? -1 : normalized.indexOf(needle.slice(-length), start);
    if (start < 0 || suffix < 0) return rows;
    end = suffix + length;
  }
  const rawStart = rawOffsets[start];
  let rawEnd = rawOffsets[end - 1] + String.fromCodePoint(raw.codePointAt(rawOffsets[end - 1])!).length;
  // Include punctuation and a trailing rendered citation (whose BibTeX keys
  // were removed from the source), stopping at this sentence's terminator.
  if (/[.!?。！？][\s"'”’)]*$/.test(sentence)) {
    let depth = 0;
    for (const character of raw.slice(rawStart, rawEnd)) {
      if (/[([{]/.test(character)) depth += 1;
      if (/[)\]}]/.test(character)) depth = Math.max(0, depth - 1);
    }
    for (let cursor = rawEnd; cursor < raw.length; cursor++) {
      const character = raw[cursor];
      if (/[([{]/.test(character)) depth += 1;
      if (/[)\]}]/.test(character)) depth = Math.max(0, depth - 1);
      rawEnd = cursor + 1;
      if (/[.!?。！？]/.test(character) && depth === 0) break;
    }
  }
  const ranges = new Map<number, { from: number; to: number }>();
  for (let index = rawStart; index < rawEnd; index++) {
    const owner = owners[index];
    if (!owner || owner.offset >= fragments[owner.fragment].str.length) continue;
    const range = ranges.get(owner.fragment);
    if (range) range.to = owner.offset + 1;
    else ranges.set(owner.fragment, { from: owner.offset, to: owner.offset + 1 });
  }
  const context = globalThis.document?.createElement("canvas").getContext("2d");
  const result = new Map<number, PdfSyncBox>();
  for (const [index, range] of ranges) {
    const fragment = fragments[index];
    if (!fragment.str.slice(range.from, range.to).trim()) continue;
    if (context) context.font = fragment.font;
    const measure = (text: string) => context?.measureText(text).width ?? text.length;
    const fullWidth = measure(fragment.str) || 1;
    const left = fragment.left + fragment.width * measure(fragment.str.slice(0, range.from)) / fullWidth;
    const right = fragment.left + fragment.width * measure(fragment.str.slice(0, range.to)) / fullWidth;
    const box = result.get(fragment.row);
    if (box) {
      const bottom = Math.max(box.top + box.height, fragment.top + fragment.height);
      const farRight = Math.max(box.left + box.width, right);
      box.left = Math.min(box.left, left);
      box.top = Math.min(box.top, fragment.top);
      box.width = farRight - box.left;
      box.height = bottom - box.top;
    } else result.set(fragment.row, { page: rows[fragment.row].page, left, top: fragment.top,
      width: right - left, height: fragment.height });
  }
  return result.size ? [...result.values()] : rows;
}

function orderedRows(candidates: PdfSyncBox[]): PdfSyncBox[] {
  const rows: PdfSyncBox[] = [];
  for (const candidate of candidates) {
    const row = rows.find((row) => row.page === candidate.page && Math.abs(row.top - candidate.top) < 3
      && Math.min(row.left + row.width, candidate.left + candidate.width) >= Math.max(row.left, candidate.left) - 2);
    if (row) {
      const right = Math.max(row.left + row.width, candidate.left + candidate.width);
      const bottom = Math.max(row.top + row.height, candidate.top + candidate.height);
      row.left = Math.min(row.left, candidate.left);
      row.top = Math.min(row.top, candidate.top);
      row.width = right - row.left;
      row.height = bottom - row.top;
    } else rows.push({ ...candidate });
  }
  // Reading order is page, column, line — not all left/right lines interleaved.
  const columns: PdfSyncBox[][] = [];
  for (const row of rows) {
    const column = columns.find((column) => column[0].page === row.page
      && Math.min(column[0].left + column[0].width, row.left + row.width)
        - Math.max(column[0].left, row.left) > Math.min(column[0].width, row.width) * 0.5);
    if (column) column.push(row);
    else columns.push([row]);
  }
  return columns.sort((a, b) => a[0].page - b[0].page || a[0].left - b[0].left)
    .flatMap((column) => column.sort((a, b) => a.top - b.top));
}
