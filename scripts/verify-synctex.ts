import { ok, equal } from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { sourceToPdf, pdfToSource } from "../src/server/synctex.js";

const runFile = promisify(execFile);
const directory = await mkdtemp(path.join(os.tmpdir(), "texlite-synctex-check-"));

try {
  const source = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{First page}",
    "First page target: the quick brown fox jumps over the lazy dog.",
    "\\newpage",
    "\\section{Second page}",
    "Second page target: this text must be located on the second page.",
    "\\end{document}"
  ].join("\n");
  for (const folder of ["", "paper 3"]) {
    const sourceDirectory = path.join(directory, "source");
    const documentDirectory = path.join(sourceDirectory, folder);
    const outputDirectory = path.join(directory, folder ? "nested-output" : "root-output");
    await mkdir(documentDirectory, { recursive: true });
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(path.join(documentDirectory, "main.tex"), source);
    await runFile("pdflatex", [
      "-interaction=nonstopmode", "-halt-on-error", "-synctex=1", `-output-directory=${outputDirectory}`, "main.tex"
    ], { cwd: documentDirectory, timeout: 30_000, maxBuffer: 1024 * 1024 });

    const pdf = path.join(outputDirectory, "main.pdf");
    const sourcePath = path.join(folder, "main.tex");
    for (const [line, page] of [[4, 1], [7, 2]]) {
      const location = await sourceToPdf(sourceDirectory, pdf, sourcePath, line, 1);
      ok(location, `Source line ${line} must have a PDF location`);
      equal(location.page, page);
      ok(location.box, "The typeset line must have an enclosing highlight box");
      ok(location.box.width > 100 && location.box.height > 0);
      // The first paragraph is indented. Its point and enclosing line box have
      // different origins, so drawing a rectangle at (x, y) is a regression.
      ok(location.box.left < location.x);
      ok(location.box.top < location.y);
      ok(location.x <= location.box.left + location.box.width + 1);
      ok(location.y <= location.box.top + location.box.height + 1);

      const inverse = await pdfToSource(sourceDirectory, pdf, page, location.x, location.y);
      equal(path.resolve(inverse.input), path.join(documentDirectory, "main.tex"));
      equal(inverse.line, line);
    }
  }
  console.log("SyncTeX verification passed: root and nested documents, spaces in paths, duplicate basenames, separate PDF output directories, two-page forward/inverse search and highlight geometry.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
