export type LatexAiAction = "translate-en" | "translate-zh" | "polish" | "rewrite" | "explain" | "custom";

export interface ProtectedLatex {
  masked: string;
  placeholders: Map<string, string>;
}

const STRUCTURAL_COMMANDS = /\\(?:cite|citep|citet|citeauthor|citeyear|parencite|textcite|autocite|footcite|ref|eqref|pageref|label|url|href|includegraphics|includesvg|input|include|bibliography|bibliographystyle|usepackage|documentclass|graphicspath|newcommand|renewcommand|providecommand|DeclareMathOperator|begin|end)(?:\s*\[[^\]]*\])?(?:\s*\{(?:[^{}]|\{[^{}]*\})*\})+/g;
const MATH_ENVIRONMENT = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|math\*?|displaymath)\}[\s\S]*?\\end\{\1\}/g;
const DISPLAY_MATH = /\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[\s\S]*?\$\$/g;
const INLINE_MATH = /(?<!\\)\$(?:\\.|[^$\\\n])+(?<!\\)\$/g;
const CONTROL_SEQUENCE = /\\[A-Za-z@]+\*?|\\[^\sA-Za-z]/g;
const PLACEHOLDER = /__TEX_(?:MATH|STRUCT|CMD)_\d{4}__/g;

export function protectLatex(source: string): ProtectedLatex {
  const placeholders = new Map<string, string>();
  let index = 0;
  const mask = (input: string, pattern: RegExp, kind: string): string => input.replace(pattern, (value) => {
    const token = `__TEX_${kind}_${String(index++).padStart(4, "0")}__`;
    placeholders.set(token, value);
    return token;
  });

  let masked = source;
  masked = mask(masked, MATH_ENVIRONMENT, "MATH");
  masked = mask(masked, DISPLAY_MATH, "MATH");
  masked = mask(masked, INLINE_MATH, "MATH");
  masked = mask(masked, STRUCTURAL_COMMANDS, "STRUCT");
  masked = mask(masked, CONTROL_SEQUENCE, "CMD");
  return { masked, placeholders };
}

export function restoreLatex(value: string, protectedLatex: ProtectedLatex): { text: string; missing: string[] } {
  let text = value;
  const missing: string[] = [];
  for (const [token, original] of protectedLatex.placeholders) {
    const count = text.split(token).length - 1;
    if (count !== 1) missing.push(token);
    text = text.split(token).join(original);
  }
  return { text, missing };
}

export function latexAiSystemPrompt(action: LatexAiAction): string {
  const actionRule = action === "translate-en"
    ? "Translate the prose into polished academic English."
    : action === "translate-zh"
      ? "Translate the prose into natural academic Chinese."
      : action === "polish"
        ? "Polish the academic writing for clarity, precision, grammar, and concision without changing the scientific claims."
        : action === "rewrite"
          ? "Rewrite the prose in a stronger academic style while preserving its meaning and all technical details."
          : action === "explain"
            ? "Explain the selected passage and point out unclear claims, grammar issues, or LaTeX-related risks."
            : "Follow the user's custom academic-writing instruction.";
  return [
    "You are a careful academic writing assistant working inside a LaTeX editor.",
    actionRule,
    "Return only the requested result, without Markdown fences, preambles, greetings, or commentary unless the action is explain.",
    "Do not invent data, citations, references, results, or claims. Keep technical terminology and numerical values faithful to the input.",
    "The input contains protected tokens such as __TEX_MATH_0000__, __TEX_STRUCT_0001__, and __TEX_CMD_0002__. Copy every protected token exactly once and do not translate, delete, reorder, or add any protected token.",
    "The protected tokens will be restored by the editor. Never output the original LaTeX command or formula in place of a protected token.",
    "Preserve paragraph breaks and list structure when possible."
  ].join("\n");
}

export function buildLatexAiUserPrompt(action: LatexAiAction, maskedSource: string, instruction: string, context: string): string {
  const additionalInstruction = instruction.trim() ? `\nAdditional instruction (follow this output format exactly):\n${instruction.trim()}\n` : "";
  const contextBlock = context.trim() ? `\nContext (do not rewrite this block):\n${context.trim().slice(0, 8_000)}\n` : "";
  return `${additionalInstruction}${contextBlock}\nText to process:\n---\n${maskedSource}\n---`;
}

export function cleanModelText(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
    return trimmed.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "").trim();
  }
  return trimmed;
}
