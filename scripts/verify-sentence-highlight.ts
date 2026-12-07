import { equal, ok } from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { latexSentenceAt } from "../src/shared/latexSentence.js";
import { sourceToPdf } from "../src/server/synctex.js";
import { sentenceHighlightBoxes } from "../src/client/pdfSentenceHighlight.js";

equal(latexSentenceAt("First sentence. Second sentence!", 1, 19)?.text, "Second sentence!");
equal(latexSentenceAt("See Fig.~\\ref{fig:test} for the result. Next sentence.", 1, 1)?.text, "See Fig. for the result.");
equal(latexSentenceAt("% Not typeset.", 1, 1), null);
const formatted = latexSentenceAt("A \\textcolor{blue}{complete sentence} with a citation \\citep{key}. Another sentence.", 1, 1);
equal(formatted?.text, "A complete sentence with a citation .");
const multiline = latexSentenceAt("Before.\nA sentence spanning\nthree source lines\nends here. After.", 3, 4);
equal(multiline?.text, "A sentence spanning three source lines ends here.");
equal(multiline?.firstLine, 2);
equal(multiline?.lastLine, 4);

const runFile = promisify(execFile);
const directory = await mkdtemp(path.join(os.tmpdir(), "texlite-sentence-check-"));
try {
  const sourceDirectory = path.join(directory, "paper with spaces");
  await mkdir(sourceDirectory);
  const before = "Previous sentence must stay unmarked.";
  const sentence = "A complete sentence can wrap across many typeset lines and even continue on another page while every part of the sentence remains highlighted, including the final words that belong to the sentence and not to its neighbours.";
  const after = "Following sentence must stay unmarked.";
  const source = ["\\documentclass{article}",
    "\\usepackage[paperwidth=300pt,paperheight=150pt,textwidth=220pt,textheight=65pt,top=25pt]{geometry}",
    "\\pagestyle{empty}", "\\setlength{\\parindent}{0pt}", "\\begin{document}",
    `${before} ${sentence} ${after}`, "\\end{document}"].join("\n");
  await writeFile(path.join(sourceDirectory, "main.tex"), source);
  await runFile("pdflatex", ["-interaction=nonstopmode", "-halt-on-error", "-synctex=1", "main.tex"],
    { cwd: sourceDirectory, timeout: 30_000, maxBuffer: 1024 * 1024 });
  const location = await sourceToPdf(sourceDirectory, path.join(sourceDirectory, "main.pdf"), "main.tex", 6, before.length + 2);
  ok(location?.boxes?.length);
  equal(location.sentence, sentence);
  const task = getDocument({ url: path.join(sourceDirectory, "main.pdf"), disableFontFace: true });
  try {
    const document = await task.promise;
    const boxes = await sentenceHighlightBoxes(document, location.boxes, location.sentence);
    ok(boxes.length >= 5, "All wrapped lines must be highlighted");
    ok(new Set(boxes.map((box) => box.page)).size >= 2, "The sentence must be highlighted across pages");
    const firstRow = location.boxes.find((box) => box.page === boxes[0].page && Math.abs(box.top - boxes[0].top) < 3)!;
    const last = boxes.at(-1)!;
    const lastRow = location.boxes.find((box) => box.page === last.page && Math.abs(box.top - last.top) < 3)!;
    ok(boxes[0].left > firstRow.left + 10, "Exclude the previous sentence from the first line");
    ok(last.left + last.width < lastRow.left + lastRow.width - 10, "Exclude the following sentence from the last line");
  } finally {
    await task.destroy();
  }
  console.log("Sentence highlight verification passed: click position, formatting, references, comments, multiline source, wrapped PDF lines, cross-page sentence and trimmed neighbouring sentences.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
