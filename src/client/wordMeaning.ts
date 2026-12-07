import type { TFunction } from "i18next";
import type { Completion, CompletionInfo } from "@codemirror/autocomplete";
import type { TranslationMode } from "./editorPreferences";
import { translateText } from "./translationClient";

const MEANING_DEBOUNCE_MS = 450;
const MAX_MEANING_CACHE_SIZE = 256;

export interface WordMeaningConfig {
  projectId: string;
  mode: TranslationMode;
  endpoint: string;
  model: string;
  apiKey: string;
}

type MeaningConfigReader = () => WordMeaningConfig;

const meaningCache = new Map<string, string>();
const meaningRequests = new Map<string, Promise<string | null>>();

/** Attach lazy, cached Chinese meanings to completion info panels. */
export function createWordMeaningInfoProvider(getConfig: MeaningConfigReader, t: TFunction): (word: string) => Completion["info"] | undefined {
  return (word) => {
    const normalized = normalizeEnglishWord(word);
    if (!normalized) return undefined;
    return () => createMeaningInfo(normalized, getConfig, t);
  };
}

function createMeaningInfo(word: string, getConfig: MeaningConfigReader, t: TFunction): CompletionInfo {
  const dom = document.createElement("div");
  dom.className = "cm-completionInfo-word-meaning";
  const config = getConfig();
  const key = meaningCacheKey(config, word);
  const cached = meaningCache.get(key);
  if (cached) {
    dom.textContent = cached;
    return dom;
  }

  dom.textContent = t("completions.meaningLoading");
  let cancelled = false;
  const timer = window.setTimeout(() => {
    void requestMeaning(config, word, key).then((meaning) => {
      if (cancelled) return;
      dom.textContent = meaning ?? t("completions.meaningUnavailable");
    });
  }, MEANING_DEBOUNCE_MS);
  return {
    dom,
    destroy() {
      cancelled = true;
      window.clearTimeout(timer);
    }
  };
}

async function requestMeaning(config: WordMeaningConfig, word: string, key: string): Promise<string | null> {
  const cached = meaningCache.get(key);
  if (cached) return cached;
  const existing = meaningRequests.get(key);
  if (existing) return existing;
  const request = translateText({
    projectId: config.projectId,
    mode: config.mode,
    target: "zh",
    endpoint: config.endpoint,
    model: config.model,
    apiKey: config.apiKey,
    source: word,
    signal: new AbortController().signal
  }).then((result) => {
    const meaning = result.trim();
    if (!meaning) return null;
    meaningCache.set(key, meaning);
    while (meaningCache.size > MAX_MEANING_CACHE_SIZE) {
      const oldest = meaningCache.keys().next().value;
      if (oldest === undefined) break;
      meaningCache.delete(oldest);
    }
    return meaning;
  }).catch(() => null).finally(() => {
    meaningRequests.delete(key);
  });
  meaningRequests.set(key, request);
  return request;
}

function normalizeEnglishWord(value: string): string | null {
  const word = value.trim();
  return /^[A-Za-z][A-Za-z'-]{2,63}$/.test(word) ? word : null;
}

function meaningCacheKey(config: WordMeaningConfig, word: string): string {
  return [config.projectId, config.mode, config.endpoint.trim(), config.model.trim(), word.toLowerCase()].join("\u0000");
}
