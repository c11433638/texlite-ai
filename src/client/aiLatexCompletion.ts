import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { api } from "./api";

const COMPLETION_DELAY_MS = 420;
const BEFORE_CONTEXT_LENGTH = 6_000;
const AFTER_CONTEXT_LENGTH = 3_000;

interface AiLatexCompletionOptions {
  projectId: string;
  filePath: string;
  enabled: () => boolean;
  detail: string;
}

interface CompletionRequest {
  key: string;
  controller: AbortController;
  promise: Promise<CompletionResult | null>;
}

interface CompletionContextWindow {
  before: string;
  after: string;
}

/** Create an opt-in source that asks the configured project AI for a short continuation. */
export function createAiLatexCompletionSource(options: AiLatexCompletionOptions): CompletionSource {
  let activeRequest: CompletionRequest | null = null;
  return (context) => {
    if (!options.enabled() || context.aborted) return null;
    const window = completionContextWindow(context);
    if (!window) return null;
    const key = `${options.filePath}:${context.pos}:${window.before}:${window.after}`;
    if (activeRequest?.key === key) return activeRequest.promise;
    activeRequest?.controller.abort();
    const controller = new AbortController();
    context.addEventListener("abort", () => controller.abort(), { onDocChange: true });
    const promise = requestCompletion(options, context.pos, window, controller.signal);
    activeRequest = { key, controller, promise };
    return promise;
  };
}

function completionContextWindow(context: CompletionContext): CompletionContextWindow | null {
  if (context.state.selection.ranges.some((range) => !range.empty)) return null;
  const line = context.state.doc.lineAt(context.pos);
  const linePrefix = context.state.sliceDoc(line.from, context.pos);
  if (lastUnescapedPercent(linePrefix) >= 0) return null;

  // LaTeX command completion already handles this case more accurately.
  const command = context.matchBefore(/\\[A-Za-z@0-9:_]*\*?$/);
  if (command && command.to === context.pos) return null;

  const word = context.matchBefore(/[A-Za-z0-9_\u00c0-\uffff-]+$/);
  // Word prefixes are completed from the local document vocabulary. Only ask
  // the AI for sentence/code continuation after a boundary or on explicit use.
  if (!context.explicit && word) return null;
  const before = context.state.sliceDoc(Math.max(0, context.pos - BEFORE_CONTEXT_LENGTH), context.pos);
  const trimmedBefore = before.trimEnd();
  const hasSentenceContext = trimmedBefore.length >= 8 && !/[\\{}]$/.test(trimmedBefore);
  if (!context.explicit && !hasSentenceContext && (!word || word.text.length < 2)) return null;
  if (!before.trim()) return null;

  return {
    before,
    after: context.state.sliceDoc(context.pos, Math.min(context.state.doc.length, context.pos + AFTER_CONTEXT_LENGTH))
  };
}

async function requestCompletion(
  options: AiLatexCompletionOptions,
  position: number,
  window: CompletionContextWindow,
  signal: AbortSignal
): Promise<CompletionResult | null> {
  if (!await waitBeforeRequest(signal)) return null;
  if (signal.aborted || !options.enabled()) return null;
  try {
    const result = await api<{ completion?: unknown }>(`/api/projects/${encodeURIComponent(options.projectId)}/latex-ai/completion`, {
      method: "POST",
      body: JSON.stringify({ filePath: options.filePath, before: window.before, after: window.after }),
      signal
    });
    if (signal.aborted || !options.enabled() || typeof result.completion !== "string") return null;
    const text = result.completion;
    if (!text.trim()) return null;
    const completion: Completion = {
      label: displayLabel(text),
      type: "text",
      detail: options.detail,
      apply: text
    };
    return { from: position, to: position, options: [completion], validFor: /^$/ };
  } catch {
    // Completion is intentionally best-effort. A missing AI configuration or a
    // transient request failure must not interrupt ordinary editor input.
    return null;
  }
}

function waitBeforeRequest(signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => finish(true), COMPLETION_DELAY_MS);
    const finish = (completed: boolean) => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      signal.removeEventListener("abort", onAbort);
      resolve(completed);
    };
    const onAbort = () => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function lastUnescapedPercent(value: string): number {
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (value[index] !== "%") continue;
    let slashes = 0;
    for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
    if (slashes % 2 === 0) return index;
  }
  return -1;
}

function displayLabel(value: string): string {
  const label = value.replace(/\r?\n/g, " <newline> ").replace(/\t/g, " <tab> ").trim();
  return label.slice(0, 160) || "AI completion";
}
