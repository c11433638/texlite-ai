import { useMemo, useState } from "react";
import { LoaderCircle, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api, ApiError } from "../api";
import { Modal } from "../Dialog";
import { errorMessage } from "../errors";
import type { SourceSelection } from "./useProjectComments";
import type { LatexAiAction } from "../../shared/latexAi";

const ACTIONS: LatexAiAction[] = ["polish", "translate-en", "translate-zh", "rewrite", "explain", "custom"];

export function LatexAiDialog({
  open, onOpenChange, projectId, activeFile, content, selection, readOnly, onApply
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  activeFile: string;
  content: string;
  selection: SourceSelection;
  readOnly: boolean;
  onApply: (text: string, from: number, to: number, original: string) => void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<LatexAiAction>("polish");
  const [instruction, setInstruction] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = useMemo(() => selection.selectedText.trim()
    ? { text: selection.selectedText, from: selection.startOffset, to: selection.endOffset }
    : { text: content, from: 0, to: content.length }, [content, selection]);

  const run = async () => {
    if (!target.text.trim() || busy) return;
    setBusy(true);
    setError("");
    setResult("");
    try {
      const response = await api<{ text: string }>(`/api/projects/${projectId}/latex-ai`, {
        method: "POST",
        body: JSON.stringify({
          action,
          source: target.text,
          instruction,
          context: target.text === content ? "" : content
        })
      });
      setResult(response.text);
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (busy) return;
    setResult("");
    setError("");
    onOpenChange(false);
  };

  return <Modal open={open} title={t("latexAi.title")} description={activeFile ? `${activeFile} · ${target.from === 0 && target.to === content.length ? t("latexAi.wholeFile") : t("latexAi.selection")}` : t("latexAi.noFile")} extraWide onOpenChange={(next) => { if (!next) close(); }} footer={<>
    <button type="button" onClick={close} disabled={busy}>{t("common.close")}</button>
    {result && action !== "explain" && <button type="button" className="primary" disabled={readOnly} onClick={() => { onApply(result, target.from, target.to, target.text); close(); }}><Sparkles size={14} />{t("latexAi.apply")}</button>}
    <button type="button" className="primary" disabled={busy || readOnly || !target.text.trim()} onClick={() => void run()}>{busy && <LoaderCircle className="spin" size={14} />}{busy ? t("latexAi.working") : t("latexAi.run")}</button>
  </>}>
    <div className="latex-ai-dialog">
      <label className="form-field">{t("latexAi.action")}
        <select value={action} onChange={(event) => setAction(event.target.value as LatexAiAction)} disabled={busy}>
          {ACTIONS.map((item) => <option key={item} value={item}>{t(`latexAi.actions.${item}`)}</option>)}
        </select>
      </label>
      {action === "custom" && <label className="form-field">{t("latexAi.instruction")}<textarea rows={3} value={instruction} onChange={(event) => setInstruction(event.target.value)} disabled={busy} placeholder={t("latexAi.instructionPlaceholder")} /></label>}
      <div className="latex-ai-source-label">{t("latexAi.input")}</div>
      <pre className="latex-ai-source">{target.text}</pre>
      {error && <p className="error dialog-error">{error}</p>}
      {result && <><div className="latex-ai-source-label">{t("latexAi.result")}</div><pre className="latex-ai-result">{result}</pre></>}
    </div>
  </Modal>;
}
