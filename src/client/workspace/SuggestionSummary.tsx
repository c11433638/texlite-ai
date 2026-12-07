import { useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Check, GitCompareArrows, Undo2, X } from "lucide-react";
import i18n from "../i18n";
import type { CommentSuggestion } from "../types";
import { suggestionCounts } from "../suggestionDiff";

/**
 * Compact view of a suggested edit in the comments panel. The full change is
 * shown inline in the editor when the thread is selected.
 */
export function SuggestionSummary({ suggestion, canDecide, onDecide, onShow }: {
  suggestion: CommentSuggestion;
  canDecide: boolean;
  onDecide: (decision: "accept" | "reject" | "undo") => Promise<boolean>;
  onShow: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const counts = useMemo(() => suggestionCounts(suggestion.original, suggestion.replacement), [suggestion.original, suggestion.replacement]);
  const decide = async (decision: "accept" | "reject" | "undo", event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    try { await onDecide(decision); } finally { setBusy(false); }
  };
  const decidedAt = suggestion.decidedAt ? new Date(suggestion.decidedAt).toLocaleString(i18n.resolvedLanguage) : "";
  return <div className={`comment-suggestion ${suggestion.status}`} onClick={(event) => { event.stopPropagation(); onShow(); }}>
    <div className="comment-suggestion-head">
      <GitCompareArrows size={13} aria-hidden />
      <strong>{t("editor.suggestion")}</strong>
      <span className="comment-suggestion-counts"><span className="del">−{counts.deleted}</span><span className="ins">+{counts.inserted}</span></span>
    </div>
    {suggestion.status === "pending" ? <div className="comment-suggestion-actions">
      <small>{t("editor.suggestionShowHint")}</small>
      {canDecide && <span>
        <button type="button" className="reject" disabled={busy} onClick={(event) => void decide("reject", event)}><X size={12} />{t("editor.suggestionReject")}</button>
        <button type="button" className="accept" disabled={busy} onClick={(event) => void decide("accept", event)}><Check size={12} />{t("editor.suggestionAccept")}</button>
      </span>}
    </div> : <div className="comment-suggestion-status">
      {suggestion.status === "accepted" ? t("editor.suggestionAccepted") : t("editor.suggestionRejected")}
      <span>{suggestion.decidedByName ? ` · ${suggestion.decidedByName}` : ""}{decidedAt ? ` · ${decidedAt}` : ""}</span>
      {canDecide && <button type="button" className="undo" disabled={busy} title={suggestion.status === "accepted" ? t("editor.suggestionUndoAcceptedHint") : t("editor.suggestionUndoRejectedHint")} onClick={(event) => void decide("undo", event)}><Undo2 size={12} />{t("editor.suggestionUndo")}</button>}
    </div>}
  </div>;
}
