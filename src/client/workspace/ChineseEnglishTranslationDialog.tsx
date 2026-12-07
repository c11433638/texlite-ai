import { useEffect, useState } from "react";
import { Check, Copy, Languages, LoaderCircle, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Modal } from "../Dialog";
import { errorMessage } from "../errors";
import type { TranslationMode } from "../editorPreferences";
import { translateText } from "../translationClient";

export function ChineseEnglishTranslationDialog({
  open, onOpenChange, projectId, initialSource, mode, endpoint, model, apiKey
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  initialSource: string;
  mode: TranslationMode;
  endpoint: string;
  model: string;
  apiKey: string;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState("");
  const [alternatives, setAlternatives] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!open) {
      setSource("");
      setAlternatives([]);
      setError("");
      setCopiedIndex(null);
      return;
    }
    setSource(initialSource.trim());
    setAlternatives([]);
    setError("");
    setCopiedIndex(null);
  }, [open]);

  const translate = async () => {
    const text = source.trim();
    if (busy) return;
    if (!text) {
      setError(t("translation.emptySource"));
      return;
    }
    setBusy(true);
    setError("");
    setCopiedIndex(null);
    try {
      const translated = await translateText({
        projectId,
        mode,
        target: "en",
        endpoint,
        model,
        apiKey,
        source: text,
        signal: new AbortController().signal,
        alternatives: true
      });
      const parsed = parseTranslationAlternatives(translated);
      if (!parsed.length) {
        setAlternatives([]);
        setError(t("translation.noAlternatives"));
      } else {
        setAlternatives(parsed);
      }
    } catch (requestError) {
      setError(errorMessage(requestError));
    } finally {
      setBusy(false);
    }
  };

  const clear = () => {
    if (busy) return;
    setSource("");
    setAlternatives([]);
    setError("");
    setCopiedIndex(null);
  };

  const copyAlternative = async (alternative: string, index: number) => {
    if (!alternative.trim()) return;
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(alternative);
      setCopiedIndex(index);
      window.setTimeout(() => setCopiedIndex((current) => current === index ? null : current), 1_800);
    } catch (copyError) {
      setError(errorMessage(copyError));
    }
  };

  return <Modal
    open={open}
    title={t("translation.dialogTitle")}
    description={t("translation.dialogDescription")}
    extraWide
    onOpenChange={(next) => { if (!busy) onOpenChange(next); }}
    footer={<>
      <button type="button" onClick={() => onOpenChange(false)} disabled={busy}>{t("common.close")}</button>
      <button type="button" onClick={clear} disabled={busy || (!source && !alternatives.length)}><Trash2 size={14} />{t("translation.clear")}</button>
      <button type="button" className="primary" onClick={() => void translate()} disabled={busy || !source.trim()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Languages size={14} />}{busy ? t("translation.translating") : t("translation.translateToEnglish")}</button>
    </>}
  >
    <div className="translation-dialog">
      <div className="translation-dialog-grid">
        <label className="form-field translation-dialog-field">
          <span>{t("translation.sourceChinese")}</span>
          <textarea autoFocus rows={10} value={source} onChange={(event) => { setSource(event.target.value); setAlternatives([]); setError(""); setCopiedIndex(null); }} disabled={busy} placeholder={t("translation.sourcePlaceholder")} />
        </label>
        <div className="form-field translation-dialog-field">
          <span>{t("translation.resultEnglish")}</span>
          <div className="translation-alternatives" aria-live="polite">
            {alternatives.length === 0
              ? <div className="translation-dialog-result-placeholder">{t("translation.resultPlaceholder")}</div>
              : alternatives.map((alternative, index) => <div className="translation-alternative" key={`${alternative}-${index}`}>
                <span className="translation-alternative-text">{alternative}</span>
                <button type="button" className="translation-alternative-copy" title={copiedIndex === index ? t("translation.copied") : t("translation.copyLine")} aria-label={copiedIndex === index ? t("translation.copied") : t("translation.copyLine")} onClick={() => void copyAlternative(alternative, index)} disabled={busy}>
                  {copiedIndex === index ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>)}
          </div>
        </div>
      </div>
      {error && <p className="error dialog-error">{error}</p>}
    </div>
  </Modal>;
}

function parseTranslationAlternatives(value: string): string[] {
  const rawLines = value.replace(/\r/g, "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const lines = rawLines.length === 1 && /[;；]/.test(rawLines[0] ?? "")
    ? rawLines[0].split(/[;；]+/).map((line) => line.trim()).filter(Boolean)
    : rawLines;
  const seen = new Set<string>();
  return lines
    .map((line) => line
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/^["“](.*)["”]$/, "$1")
      .trim())
    .filter((line) => {
      const key = line.toLocaleLowerCase();
      if (!line || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}
