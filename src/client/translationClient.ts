import { api } from "./api";
import type { TranslationMode, TranslationTarget } from "./editorPreferences";

export interface TranslationRequest {
  projectId: string;
  mode: TranslationMode;
  target: TranslationTarget;
  endpoint: string;
  model: string;
  apiKey: string;
  source: string;
  signal: AbortSignal;
  alternatives?: boolean;
}

/** Use the configured translation provider without tying callers to the popover UI. */
export async function translateText(request: TranslationRequest): Promise<string> {
  if (request.mode === "ai") {
    return requestAiTranslation(request.projectId, request.source, request.target, request.signal, request.alternatives);
  }
  if (request.mode === "openai") {
    return requestOpenAiTranslation(request.endpoint, request.model, request.apiKey, request.source, request.target, request.signal, request.alternatives);
  }
  return requestCustomTranslation(request.endpoint, request.apiKey, request.source, request.target, request.signal, request.alternatives);
}

async function requestAiTranslation(projectId: string, source: string, target: TranslationTarget, signal: AbortSignal, alternatives = false): Promise<string> {
  const result = await api<{ text: string }>(`/api/projects/${projectId}/translate`, {
    method: "POST",
    body: JSON.stringify({ source, target, alternatives }),
    signal
  });
  return result.text;
}

async function requestCustomTranslation(endpoint: string, apiKey: string, source: string, target: TranslationTarget, signal: AbortSignal, alternatives = false): Promise<string> {
  const url = endpoint.trim();
  if (!url) throw new Error("请先在编辑器设置中填写翻译接口地址。");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json, text/plain",
      "Content-Type": "application/json",
      ...(apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {})
    },
    body: JSON.stringify({ text: source, targetLanguage: target, alternatives }),
    signal
  });
  const raw = await response.text();
  let payload: unknown = raw;
  try { payload = JSON.parse(raw) as unknown; } catch { /* Accept plain-text translation responses. */ }
  if (!response.ok) throw new Error(`翻译接口返回 HTTP ${response.status}`);
  if (typeof payload === "string" && payload.trim()) return payload.trim();
  if (payload && typeof payload === "object") {
    const text = extractTranslationText(payload as Record<string, unknown>);
    if (text) return text;
  }
  throw new Error("翻译接口未返回可识别的文本。");
}

async function requestOpenAiTranslation(
  endpoint: string,
  model: string,
  apiKey: string,
  source: string,
  target: TranslationTarget,
  signal: AbortSignal,
  alternatives = false
): Promise<string> {
  const url = openAiChatCompletionsEndpoint(endpoint);
  const selectedModel = model.trim();
  if (!url) throw new Error("请先在编辑器设置中填写 OpenAI 兼容接口地址。");
  if (!selectedModel) throw new Error("请先在编辑器设置中填写 AI 模型名称。");
  const targetLanguage = target === "zh" ? "简体中文" : "English";
  const instruction = alternatives
    ? `This is a multi-candidate translation task, not a single-translation task. Generate exactly 5 distinct English alternatives with the same or closely related meaning. For a word, use natural synonyms or near-synonyms; for a phrase or sentence, use complete phrase or sentence variants. Put exactly one candidate on each line, ordered from the most direct expression to natural or academic expressions. Do not merge candidates into one line, and do not add numbering, bullets, explanations, quotation marks, or Markdown.`
    : "Translate the source precisely.";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {})
    },
    body: JSON.stringify({
      model: selectedModel,
      messages: [
        {
          role: "system",
          content: `You are a precise academic LaTeX translator. ${instruction} The target language is ${targetLanguage}. Preserve LaTeX commands, environments, math, citation keys, labels, references, file paths, and placeholders exactly. Return only the translated text without explanations or Markdown fences.`
        },
        { role: "user", content: source }
      ],
      stream: false
    }),
    signal
  });
  const raw = await response.text();
  let payload: unknown = raw;
  try { payload = JSON.parse(raw) as unknown; } catch { /* Let the error below explain an invalid provider response. */ }
  if (!response.ok) {
    const detail = payload && typeof payload === "object" && typeof (payload as Record<string, unknown>).error === "object"
      ? (payload as Record<string, unknown>).error as Record<string, unknown>
      : null;
    const message = detail && typeof detail.message === "string" ? `：${detail.message}` : "";
    throw new Error(`AI 翻译接口返回 HTTP ${response.status}${message}`);
  }
  if (typeof payload === "string" && payload.trim()) return payload.trim();
  if (payload && typeof payload === "object") {
    const text = extractTranslationText(payload as Record<string, unknown>);
    if (text) return text;
  }
  throw new Error("AI 翻译接口未返回 choices[0].message.content。");
}

function openAiChatCompletionsEndpoint(endpoint: string): string {
  const value = endpoint.trim().replace(/\/+$/, "");
  if (!value) return "";
  if (/\/chat\/completions$/i.test(value)) return value;
  if (/\/v\d+$/i.test(value)) return `${value}/chat/completions`;
  return `${value}/v1/chat/completions`;
}

function extractTranslationText(payload: Record<string, unknown>): string {
  for (const key of ["translation", "translatedText", "text", "result"]) {
    if (typeof payload[key] === "string" && payload[key].trim()) return payload[key].trim();
  }
  const choices = payload.choices;
  if (!Array.isArray(choices) || !choices[0] || typeof choices[0] !== "object") return "";
  const choice = choices[0] as Record<string, unknown>;
  if (typeof choice.text === "string" && choice.text.trim()) return choice.text.trim();
  const message = choice.message;
  if (!message || typeof message !== "object") return "";
  const content = (message as Record<string, unknown>).content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === "object")
    .map((part) => typeof part.text === "string" ? part.text : "")
    .join("")
    .trim();
}
