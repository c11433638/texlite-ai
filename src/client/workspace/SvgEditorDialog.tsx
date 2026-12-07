import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Maximize2, Minimize2, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { Modal } from "../Dialog";
import { errorMessage } from "../errors";
import { appPath } from "../basePath";

interface SvgEditorDialogProps {
  projectId: string;
  path: string;
  content?: string;
  loading: boolean;
  readOnly: boolean;
  onClose: () => void;
}

interface SuikaMessage {
  type?: unknown;
  requestId?: unknown;
  content?: unknown;
  message?: unknown;
}

export function SvgEditorDialog({ projectId, path, content, loading, readOnly, onClose }: SvgEditorDialogProps) {
  const { t } = useTranslation();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const requestSequence = useRef(0);
  const pendingSave = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fullscreen, setFullscreen] = useState(false);

  const postToSuika = useCallback((message: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(message, window.location.origin);
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent<SuikaMessage>) => {
      if (event.origin !== window.location.origin || event.source !== iframeRef.current?.contentWindow) return;
      const message = event.data;
      if (message.type === "texlite-suika-ready") {
        setReady(true);
        return;
      }
      if (message.type === "texlite-suika-error") {
        setError(typeof message.message === "string" ? message.message : t("editor.svgEditorError"));
        setSaving(false);
        pendingSave.current = null;
        return;
      }
      if (message.type !== "texlite-suika-saved" || typeof message.content !== "string") return;
      const requestId = typeof message.requestId === "string" ? message.requestId : "";
      if (!requestId || pendingSave.current !== requestId) return;
      void api(`/api/projects/${projectId}/file`, {
        method: "PUT",
        body: JSON.stringify({ path, content: message.content })
      }).then(() => {
        pendingSave.current = null;
        setSaving(false);
        onClose();
      }).catch((saveError) => {
        pendingSave.current = null;
        setSaving(false);
        setError(errorMessage(saveError));
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onClose, path, projectId, t]);

  useEffect(() => {
    if (!ready || loading || typeof content !== "string") return;
    const requestId = `load-${++requestSequence.current}`;
    setError("");
    postToSuika({ type: "texlite-load-svg", requestId, fileName: path, content });
  }, [content, loading, path, postToSuika, ready]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const save = () => {
    if (readOnly || !ready || loading || typeof content !== "string" || saving) return;
    const requestId = `save-${++requestSequence.current}`;
    pendingSave.current = requestId;
    setError("");
    setSaving(true);
    postToSuika({ type: "texlite-request-save", requestId });
  };

  return <Modal
    open
    title={path}
    description={t("editor.resourcePreview.svg")}
    extraWide
    className={`svg-editor-dialog${fullscreen ? " svg-editor-dialog-fullscreen" : ""}`}
    headerActions={<button
      type="button"
      className="dialog-header-action"
      title={fullscreen ? t("editor.svgEditorExitFullscreen") : t("editor.svgEditorFullscreen")}
      aria-label={fullscreen ? t("editor.svgEditorExitFullscreen") : t("editor.svgEditorFullscreen")}
      onClick={() => setFullscreen((current) => !current)}
    >{fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>}
    onOpenChange={(open) => { if (!open && !saving) onClose(); }}
    footer={<>
      <button type="button" disabled={saving} onClick={onClose}>{t("common.cancel")}</button>
      <button type="button" className="primary" disabled={readOnly || !ready || loading || typeof content !== "string" || saving} onClick={save}>
        {saving ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}
        {t("common.save")}
      </button>
    </>}
  >
    {loading || typeof content !== "string"
      ? <div className="resource-preview-message"><LoaderCircle className="spin" size={24} /><span>{t("common.loading")}</span></div>
      : <div className="svg-editor-shell">
        <iframe
          ref={iframeRef}
          className="svg-editor-frame"
          src={appPath("/suika/index.html")}
          title={path}
          onLoad={() => postToSuika({ type: "texlite-ping" })}
        />
        {error && <p className="error dialog-error">{error}</p>}
        {!ready && !error && <p className="field-hint">{t("editor.svgEditorLoading")}</p>}
        {readOnly && <p className="field-hint">{t("editor.svgEditorReadOnly")}</p>}
      </div>}
  </Modal>;
}
