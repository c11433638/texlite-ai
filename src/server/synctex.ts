import path from "node:path";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { latexSentenceAt } from "../shared/latexSentence.js";
import type { PdfSyncBox, PdfSyncLocation } from "../shared/pdfSync.js";
export type { PdfSyncLocation } from "../shared/pdfSync.js";

const runFile = promisify(execFile);

export interface SourceSyncLocation {
  input: string;
  line: number;
  column: number;
}

/** A user-correctable SyncTeX failure, rather than an opaque server error. */
export class SyncTeXError extends Error {
  readonly statusCode = 422;
  readonly code = "SYNCTEX_FAILED";

  constructor() {
    super("SYNCTEX_FAILED");
    this.name = "SyncTeXError";
  }
}

async function runSynctex(args: string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await runFile("synctex", args, {
      cwd, timeout: 10_000, maxBuffer: 1024 * 1024, encoding: "utf8"
    });
    return stdout;
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error
      ? String(error.stderr) : "";
    // The raw SyncTeX stderr is retained in neither API responses nor logs:
    // it can contain absolute project paths and is not actionable to writers.
    void stderr;
    throw new SyncTeXError();
  }
}

export async function sourceToPdf(
  sourceDirectory: string,
  pdfPath: string,
  sourcePath: string,
  line: number,
  column: number
): Promise<PdfSyncLocation | null> {
  // Compile snapshots can contain nested documents (including directory
  // names with spaces). SyncTeX records their snapshot-absolute input paths;
  // a project-relative path can exit successfully with "No tag" and no
  // result. Resolve against this PDF's source snapshot, not the live source
  // tree or the PDF output directory, and never fall back to a basename.
  const inputPath = path.resolve(sourceDirectory, sourcePath);
  const output = await runSynctex([
    "view", "-i", `${line}:${column}:${inputPath}`, "-o", pdfPath
  ], sourceDirectory);
  const sentence = await readFile(inputPath, "utf8").then((source) => latexSentenceAt(source, line, column)).catch(() => null);
  const outputs = [output];
  if (sentence && sentence.lastLine - sentence.firstLine < 20) {
    const extraLines = Array.from({ length: sentence.lastLine - sentence.firstLine + 1 }, (_, index) => sentence.firstLine + index)
      .filter((number) => number !== line);
    outputs.push(...await Promise.all(extraLines.map((number) => runSynctex([
      "view", "-i", `${number}:1:${inputPath}`, "-o", pdfPath
    ], sourceDirectory))));
  }
  const page = numericField(output, "Page");
  const x = numericField(output, "x");
  const y = numericField(output, "y");
  // Comments, blank lines, and parts of the preamble may not have a
  // typeset position. SyncTeX exits successfully but returns no result for
  // those locations; that is a normal "nothing to jump to" outcome, not a
  // malformed request.
  if (!page || x === null || y === null) return null;
  const width = numericField(output, "W") ?? 0;
  const height = numericField(output, "H") ?? 0;
  const h = numericField(output, "h");
  const v = numericField(output, "v");
  const boxes: PdfSyncBox[] = [];
  const seen = new Set<string>();
  for (const result of outputs.flatMap((text) => text.split(/^Output:/m).slice(1))) {
    const page = numericField(result, "Page");
    const left = numericField(result, "h");
    const bottom = numericField(result, "v");
    const width = numericField(result, "W");
    const height = numericField(result, "H");
    if (!page || left === null || bottom === null || !width || !height) continue;
    const box = { page, left, top: bottom - height, width, height };
    const key = [page, left.toFixed(2), box.top.toFixed(2), width.toFixed(2), height.toFixed(2)].join(":");
    if (seen.has(key)) continue;
    seen.add(key);
    boxes.push(box);
  }
  return {
    page,
    x,
    y,
    width,
    height,
    // The enclosing box uses (h, v), not the point (x, y). SyncTeX's
    // height grows upwards from v; the viewer needs a top-left origin.
    box: h !== null && v !== null && width > 0 && height > 0
      ? { left: h, top: v - height, width, height }
      : null,
    boxes,
    sentence: sentence?.text
  };
}

export async function pdfToSource(
  sourceDirectory: string,
  pdfPath: string,
  page: number,
  x: number,
  y: number
): Promise<SourceSyncLocation> {
  const output = await runSynctex([
    "edit", "-o", `${page}:${x}:${y}:${pdfPath}`
  ], sourceDirectory);
  const input = textField(output, "Input");
  const line = numericField(output, "Line");
  const column = numericField(output, "Column");
  if (!input || !line) throw new SyncTeXError();
  const absoluteInput = path.isAbsolute(input) ? input : path.resolve(sourceDirectory, input);
  return { input: absoluteInput, line, column: column && column > 0 ? column : 1 };
}

function numericField(output: string, name: string): number | null {
  const match = output.match(new RegExp(`^${name}:([-+]?\\d+(?:\\.\\d+)?)$`, "m"));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function textField(output: string, name: string): string | null {
  return output.match(new RegExp(`^${name}:(.+)$`, "m"))?.[1]?.trim() || null;
}
