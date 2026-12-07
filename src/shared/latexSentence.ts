import { maskLatexComments, maskLatexLiteralContent } from "./latexLiterals.js";
import { forEachLatexCommand, readLatexMandatoryArguments } from "./latexScanner.js";

export function latexSentenceAt(source: string, line: number, column: number): {
  text: string;
  firstLine: number;
  lastLine: number;
} | null {
  const lines = source.split("\n");
  if (line < 1 || line > lines.length || !maskLatexComments(lines[line - 1]).trim()) return null;
  const boundary = (text: string) => /^\s*(?:$|\\(?:begin|end|(?:sub)*section|chapter|item|par)\b)/.test(text);
  let first = line - 1;
  let last = first;
  while (first > 0 && line - first < 32 && !boundary(lines[first - 1])) first -= 1;
  while (last + 1 < lines.length && last - line < 32 && !boundary(lines[last + 1])) last += 1;
  const block = lines.slice(first, last + 1).join("\n");
  const masked = maskLatexLiteralContent(maskLatexComments(block));
  const characters = masked.split("");
  const hide = (from: number, to: number) => {
    for (let index = from; index < to; index++) if (characters[index] !== "\n") characters[index] = " ";
  };
  forEachLatexCommand(masked, (command) => {
    hide(command.from, command.to);
    // Retain prose inside formatting commands, but not color names, labels,
    // bibliography keys or other non-typeset command arguments.
    const skip = /^(?:label|cite\w*|\w*ref|includegraphics|begin|end|url)$/.test(command.name)
      ? 1 : /^(?:textcolor|colorbox|href)$/.test(command.name) ? 1 : 0;
    if (skip) for (const argument of readLatexMandatoryArguments(masked, command.to, skip)) hide(argument.from, argument.to);
  });
  const prose = characters.join("").replace(/[{}~]/g, " ");
  let offset = lines.slice(first, line - 1).reduce((total, text) => total + text.length + 1, 0)
    + Math.max(0, Math.min(lines[line - 1].length, column - 1));
  while (offset < prose.length && /\s/.test(prose[offset])) offset += 1;
  // Keep abbreviations such as “Fig. 2” inside the sentence. This masking
  // preserves source offsets; the returned prose still has its punctuation.
  const boundaries = prose.replace(/\n/g, " ").replace(/\b(?:Fig|Figs|Eq|Eqs|Sec|Secs|Dr|Prof|Mr|Mrs|vs|etc)\.|\be\.g\.|\bi\.e\./gi,
    (abbreviation) => abbreviation.replace(/\./g, "·"));
  for (const segment of new Intl.Segmenter("en", { granularity: "sentence" }).segment(boundaries)) {
    const end = segment.index + segment.segment.length;
    if (end <= offset || !segment.segment.trim()) continue;
    const start = segment.index + segment.segment.search(/\S/);
    const trimmedEnd = end - (segment.segment.match(/\s*$/)?.[0].length ?? 0);
    return {
      text: prose.slice(start, trimmedEnd).replace(/\s+/g, " ").trim(),
      firstLine: first + 1 + (block.slice(0, start).match(/\n/g)?.length ?? 0),
      lastLine: first + 1 + (block.slice(0, trimmedEnd).match(/\n/g)?.length ?? 0)
    };
  }
  return null;
}
