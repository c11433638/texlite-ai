import { useCallback, useEffect, useRef, useState } from "react";
import { Languages, LoaderCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "../errors";
import { sourceHash } from "../sourceHash";
import type { TranslationMode, TranslationTarget } from "../editorPreferences";
import type { SourceSelection } from "./useProjectComments";
import { translateText } from "../translationClient";

const TRANSLATION_DEBOUNCE_MS = 350;
const MAX_TRANSLATION_LENGTH = 12_000;

type TranslationState = {
  source: string;
  baseHash: string;
  result: string;
  loading: boolean;
  error: string;
  translationRequested: boolean;
};

export function AutoTranslationPopover({
  projectId, activeFile, selection, readCurrentSource, enabled, allowActions = true, mode, target, endpoint, model, apiKey, onAddComment
}: {
  projectId: string;
  activeFile: string;
  selection: SourceSelection;
  readCurrentSource: () => { filePath: string; source: string };
  enabled: boolean;
  allowActions?: boolean;
  mode: TranslationMode;
  target: TranslationTarget;
  endpoint: string;
  model: string;
  apiKey: string;
  onAddComment: () => void;
}) {
  const { t } = useTranslation();
  const popover = useRef<HTMLDivElement>(null);
  const requestId = useRef(0);
  const requestController = useRef<AbortController | null>(null);
  const [anchor, setAnchor] = useState({ left: 20, top: 74 });
  const [state, setState] = useState<TranslationState | null>(null);
  const dismiss = useCallback(() => {
    requestId.current += 1;
    requestController.current?.abort();
    requestController.current = null;
    setState(null);
  }, []);

  const startTranslation = useCallback((source: string, baseHash: string, id: number) => {
    if (requestId.current !== id) return;
    if (source.length > MAX_TRANSLATION_LENGTH) {
      setState((current) => current && current.source === source
        ? { ...current, loading: false, error: t("translation.tooLong"), translationRequested: true }
        : current);
      return;
    }
    const controller = new AbortController();
    requestController.current = controller;
    setState((current) => current && current.source === source
      ? { ...current, loading: true, error: "", translationRequested: true }
      : current);
    void translateText({ projectId, mode, target, endpoint, model, apiKey, source, signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || requestId.current !== id) return;
      const current = readCurrentSource();
      if (current.filePath !== activeFile || sourceHash(current.source) !== baseHash) {
        setState(null);
        return;
      }
      setState((state) => state && state.source === source
        ? { ...state, result, loading: false, error: "", translationRequested: true }
        : state);
    }).catch((error) => {
      if (controller.signal.aborted || requestId.current !== id) return;
      setState((state) => state && state.source === source
        ? { ...state, result: "", loading: false, error: errorMessage(error), translationRequested: true }
        : state);
    });
  }, [activeFile, apiKey, endpoint, mode, model, projectId, readCurrentSource, t, target]);

  const selectedText = selection.selectedText;
  const selectionKey = `${activeFile}:${selection.startOffset}:${selection.endOffset}:${selectedText}`;

  useEffect(() => {
    requestController.current?.abort();
    requestController.current = null;
    const id = ++requestId.current;
    const trimmed = selectedText.trim();
    if (!allowActions || !/\.tex$/i.test(activeFile) || !trimmed) {
      setState(null);
      return;
    }

    const live = readCurrentSource();
    const from = Math.max(0, Math.min(selection.startOffset, live.source.length));
    const to = Math.max(from, Math.min(selection.endOffset, live.source.length));
    const source = live.source.slice(from, to);
    // Selection state can briefly lag behind Yjs while a document is opening.
    // Wait for the next selection event instead of translating the wrong range.
    if (live.filePath !== activeFile || source !== selectedText || !source.trim()) {
      setState(null);
      return;
    }
    const baseHash = sourceHash(live.source);
    const nativeSelection = window.getSelection();
    const nativeRect = nativeSelection?.rangeCount ? nativeSelection.getRangeAt(0).getBoundingClientRect() : null;
    const editorRect = document.querySelector<HTMLElement>(".editor-host")?.getBoundingClientRect();
    const left = nativeRect?.width || nativeRect?.height
      ? nativeRect.left + nativeRect.width / 2
      : editorRect ? editorRect.left + Math.min(editorRect.width / 2, 260) : window.innerWidth / 2;
    const top = nativeRect?.width || nativeRect?.height
      ? nativeRect.bottom + 10
      : editorRect ? editorRect.top + 18 : 74;
    setAnchor({
      left: Math.max(12, Math.min(left, window.innerWidth - 12)),
      top: Math.max(58, Math.min(top, window.innerHeight - 70))
    });
    if (!enabled) {
      setState({ source, baseHash, result: "", loading: false, error: "", translationRequested: false });
      return () => controllerAbort(requestController, id, requestId);
    }

    setState({ source, baseHash, result: "", loading: true, error: "", translationRequested: true });

    const timer = window.setTimeout(() => {
      startTranslation(source, baseHash, id);
    }, TRANSLATION_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controllerAbort(requestController, id, requestId);
    };
  }, [activeFile, allowActions, apiKey, enabled, endpoint, mode, model, projectId, readCurrentSource, selectionKey, selectedText, selection.startOffset, selection.endOffset, startTranslation]);

  useEffect(() => {
    if (!state) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!popover.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [dismiss, state]);

  if (!state) return null;
  const actionMenu = !enabled && !state.translationRequested;
  const translateSelection = () => {
    if (state.translationRequested) return;
    startTranslation(state.source, state.baseHash, requestId.current);
  };
  const openComment = () => {
    // Open the composer while the editor selection is still active so its
    // existing draft logic can freeze the selected range before the popover closes.
    onAddComment();
    dismiss();
  };
  return <div
    ref={popover}
    className="translation-popover"
    style={{ left: `${anchor.left}px`, top: `${anchor.top}px` }}
    role={actionMenu ? "dialog" : "status"}
    aria-live="polite"
  >
    {actionMenu ? <>
      <div className="translation-popover-toggle translation-popover-heading">
        <Languages size={14} />
        <span>{t("translation.selectionActions")}</span>
        <span className="translation-popover-target">{target === "zh" ? t("translation.chinese") : t("translation.english")}</span>
      </div>
      <div className="translation-popover-actions">
        <button type="button" className="translation-popover-action" onMouseDown={(event) => event.preventDefault()} onClick={openComment}>{t("translation.comment")}</button>
        <button type="button" className="translation-popover-action primary" onMouseDown={(event) => event.preventDefault()} onClick={translateSelection}>{t("translation.translate")}</button>
        <button type="button" className="translation-popover-close" aria-label={t("common.close")} onMouseDown={(event) => event.preventDefault()} onClick={dismiss}><X size={13} /></button>
      </div>
    </> : <>
      <button type="button" className="translation-popover-toggle" onMouseDown={(event) => event.preventDefault()} onClick={dismiss}>
        <Languages size={14} />
        <span>{t("translation.title")}</span>
        {state.loading && <LoaderCircle className="spin" size={13} />}
        <span className="translation-popover-target">{target === "zh" ? t("translation.chinese") : t("translation.english")}</span>
      </button>
      <div className="translation-popover-body">
        {state.loading && <div className="translation-popover-loading"><LoaderCircle className="spin" size={15} />{t("translation.loading")}</div>}
        {!state.loading && state.error && <p className="translation-popover-error">{state.error}</p>}
        {!state.loading && !state.error && <p className="translation-popover-result">{state.result}</p>}
        <button type="button" className="translation-popover-close" aria-label={t("common.close")} onMouseDown={(event) => event.preventDefault()} onClick={dismiss}><X size={13} /></button>
      </div>
    </>}
  </div>;
}


function controllerAbort(
  controller: { current: AbortController | null },
  id: number,
  requestId: { current: number }
): void {
  if (requestId.current !== id) return;
  controller.current?.abort();
  controller.current = null;
}

export default AutoTranslationPopover;
