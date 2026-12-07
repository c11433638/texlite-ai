import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, ChevronDown, ChevronRight, ImagePlus, LoaderCircle, MessageSquarePlus, Paperclip, Send, Sparkles, Trash2, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useTranslation } from "react-i18next";
import { api, ApiError, streamApi } from "../api";
import { errorMessage } from "../errors";
import { generateChangedLinesDiff } from "../diff";
import { sourceHash } from "../sourceHash";
import type { SourceSelection } from "./useProjectComments";
import type { LatexAiAction } from "../../shared/latexAi";

const ACTIONS: LatexAiAction[] = ["polish", "translate-en", "translate-zh", "rewrite", "explain", "custom"];

type Conversation = {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

type ChatMessage = {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  metadata?: {
    attachments?: Array<{ id: string; filename: string; mimeType: string; byteSize: number }>;
    edit?: { filePath: string; proposedSource: string; baseSourceHash: string; originalSource?: string };
  };
  createdAt: string;
};

type ChatResponse = {
  conversation: Conversation;
  messages: ChatMessage[];
  model?: string;
};

type ChatStreamEvent =
  | { type: "status"; message?: string }
  | { type: "complete"; result?: ChatResponse }
  | { type: "error"; code?: string; message?: string };

type ActionTarget = {
  from: number;
  to: number;
  original: string;
  filePath: string;
  baseSourceHash: string;
  wholeDocument: boolean;
};

export interface LatexAiPromptRequest {
  text: string;
  nonce: number;
}

async function readChatStream(response: Response, onEvent: (event: ChatStreamEvent) => void): Promise<void> {
  if (!response.body) throw new Error("AI stream is unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];
  const dispatch = (): void => {
    if (dataLines.length === 0) return;
    const data = dataLines.join("\n");
    dataLines = [];
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(data) as Record<string, unknown>;
    } catch {
      throw new Error("AI stream returned invalid data");
    }
    onEvent({ type: eventName, ...payload } as ChatStreamEvent);
    eventName = "message";
  };
  const consume = (chunk: string): void => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line) {
        dispatch();
      } else if (line.startsWith("event:")) {
        eventName = line.slice(6).trim() || "message";
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  };
  while (true) {
    const result = await reader.read();
    consume(decoder.decode(result.value ?? new Uint8Array(), { stream: !result.done }));
    if (result.done) break;
  }
  if (buffer) consume("\n");
  dispatch();
}

function ChangedLinesPreview({ before, after }: { before: string; after: string }) {
  const diff = generateChangedLinesDiff(before, after);
  if (!diff.hasChanges) return <div className="latex-ai-diff latex-ai-diff-empty">（无文本变化）</div>;
  return <div className="latex-ai-diff" role="region" aria-label="LaTeX changes">
    {diff.diffText.split("\n").map((line, index) => <span key={`${index}-${line}`} className={line.startsWith("+") ? "addition" : "deletion"}>{line}</span>)}
  </div>;
}

function AssistantMessageContent({ content }: { content: string }) {
  return <div className="latex-ai-markdown">
    <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
  </div>;
}

export function LatexAiPanel({
  projectId, activeFile, content, currentSource, readCurrentSource, selection, readOnly, onClose, onApply, aiPromptRequest, onAiPromptHandled
}: {
  projectId: string;
  activeFile: string;
  content: string;
  currentSource: string;
  readCurrentSource: () => { filePath: string; source: string };
  selection: SourceSelection;
  readOnly: boolean;
  onClose: () => void;
  onApply: (text: string, from: number, to: number, original: string, expectedHash?: string, filePath?: string, wholeDocument?: boolean) => Promise<void>;
  aiPromptRequest?: LatexAiPromptRequest | null;
  onAiPromptHandled?: (nonce: number) => void;
}) {
  const { t } = useTranslation();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [message, setMessage] = useState("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [useSelection, setUseSelection] = useState(true);
  const [editCurrentFile, setEditCurrentFile] = useState(false);
  const [action, setAction] = useState<LatexAiAction>("polish");
  const [actionInstruction, setActionInstruction] = useState("");
  const [actionResult, setActionResult] = useState("");
  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [quickActionsExpanded, setQuickActionsExpanded] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const messagesEnd = useRef<HTMLDivElement>(null);
  const progressLog = useRef<HTMLDivElement>(null);
  const followProgress = useRef(true);
  const handledAiPrompt = useRef<number | null>(null);

  const selectedText = selection.selectedText.trim();
  const contextText = useMemo(() => {
    if (!useSelection || !selectedText) return "";
    return `File: ${activeFile || "(untitled)"}\nSelected LaTeX source (offsets ${selection.startOffset}-${selection.endOffset}):\n${selection.selectedText}`;
  }, [activeFile, selectedText, selection.endOffset, selection.selectedText, selection.startOffset, useSelection]);
  const actionTargetValue = useMemo(() => selectedText
    ? { text: selection.selectedText, from: selection.startOffset, to: selection.endOffset }
    : { text: currentSource, from: 0, to: currentSource.length }, [currentSource, selectedText, selection]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setConversation(null);
    setMessages([]);
    setProgress([]);
    void (async () => {
      try {
        const result = await api<{ conversations: Conversation[] }>(`/api/projects/${projectId}/latex-ai/conversations`);
        if (cancelled) return;
        let nextConversations = result.conversations;
        if (nextConversations.length === 0) {
          const created = await api<{ conversation: Conversation }>(`/api/projects/${projectId}/latex-ai/conversations`, {
            method: "POST", body: JSON.stringify({})
          });
          nextConversations = [created.conversation];
        }
        setConversations(nextConversations);
        await loadConversation(nextConversations[0].id, cancelled);
      } catch (requestError) {
        if (!cancelled) setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ block: "end" });
  }, [messages, busy, progress.length]);

  useEffect(() => {
    const element = progressLog.current;
    if (!element || !busy || !followProgress.current) return;
    element.scrollTop = element.scrollHeight;
  }, [busy, progress.length]);

  async function loadConversation(conversationId: string, cancelled = false) {
    const result = await api<{ conversation: Conversation; messages: ChatMessage[] }>(`/api/projects/${projectId}/latex-ai/conversations/${conversationId}`);
    if (cancelled) return;
    setConversation(result.conversation);
    setMessages(result.messages);
    setProgress([]);
    setActionResult("");
    setActionTarget(null);
  }

  const selectConversation = async (conversationId: string) => {
    if (busy || conversationId === conversation?.id) return;
    setError("");
    try {
      await loadConversation(conversationId);
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    }
  };

  const createConversation = async () => {
    if (busy) return;
    try {
      const result = await api<{ conversation: Conversation }>(`/api/projects/${projectId}/latex-ai/conversations`, {
        method: "POST", body: JSON.stringify({})
      });
      setConversations((current) => [result.conversation, ...current]);
      setConversation(result.conversation);
      setMessages([]);
      setProgress([]);
      setActionResult("");
      setActionTarget(null);
      setError("");
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    }
  };

  const deleteConversation = async () => {
    if (!conversation || busy) return;
    if (!window.confirm(t("latexAi.deleteConversationDescription"))) return;
    try {
      await api(`/api/projects/${projectId}/latex-ai/conversations/${conversation.id}`, { method: "DELETE" });
      const remaining = conversations.filter((item) => item.id !== conversation.id);
      if (remaining.length === 0) {
        const created = await api<{ conversation: Conversation }>(`/api/projects/${projectId}/latex-ai/conversations`, {
          method: "POST", body: JSON.stringify({})
        });
        setConversations([created.conversation]);
        setConversation(created.conversation);
        setMessages([]);
      } else {
        setConversations(remaining);
        await loadConversation(remaining[0].id);
      }
      setError("");
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    }
  };

  const sendMessage = async (messageOverride?: string, contextOverride?: string) => {
    const nextMessage = messageOverride ?? message;
    if (!conversation || busy || (!nextMessage.trim() && pendingFiles.length === 0)) return;
    setBusy(true);
    setError("");
    followProgress.current = true;
    setProgress([t("latexAi.codexStarting")]);
    try {
      const live = readCurrentSource();
      const form = new FormData();
      form.set("message", nextMessage.trim() || t("latexAi.attachmentQuestion"));
      form.set("context", contextOverride ?? contextText);
      if (editCurrentFile && live.filePath.endsWith(".tex") && !readOnly) {
        form.set("editFilePath", live.filePath);
        form.set("editSource", live.source);
      }
      pendingFiles.forEach((file) => form.append("file", file, file.name));
      const response = await streamApi(`/api/projects/${projectId}/latex-ai/conversations/${conversation.id}/messages/stream`, {
        method: "POST", body: form
      });
      const completedRef: { value: ChatResponse | null } = { value: null };
      await readChatStream(response, (event) => {
        if (event.type === "status" && event.message?.trim()) {
          setProgress((current) => current[current.length - 1] === event.message ? current : [...current, event.message!].slice(-80));
        } else if (event.type === "complete" && event.result) {
          completedRef.value = event.result;
        } else if (event.type === "error") {
          throw new ApiError(event.message || t("latexAi.streamFailed"), 502, event.code ?? null);
        }
      });
      if (!completedRef.value) {
        // If the response socket drops after the server has committed the
        // assistant message, resync once before reporting a false failure.
        const latest = await api<{ conversation: Conversation; messages: ChatMessage[] }>(`/api/projects/${projectId}/latex-ai/conversations/${conversation.id}`);
        const latestMessage = latest.messages[latest.messages.length - 1];
        if (latest.messages.length > messages.length && latestMessage?.role === "assistant") {
          setConversation(latest.conversation);
          setConversations((current) => [latest.conversation, ...current.filter((item) => item.id !== latest.conversation.id)]);
          setMessages(latest.messages);
          setMessage("");
          setPendingFiles([]);
          if (fileInput.current) fileInput.current.value = "";
          return;
        }
        throw new Error(t("latexAi.streamEndedEarly"));
      }
      const result = completedRef.value;
      setConversation(result.conversation);
      setConversations((current) => [result.conversation, ...current.filter((item) => item.id !== result.conversation.id)]);
      setMessages((current) => [...current, ...result.messages]);
      setMessage("");
      setPendingFiles([]);
      if (fileInput.current) fileInput.current.value = "";
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    } finally {
      setBusy(false);
      setProgress([]);
      messageInput.current?.focus();
    }
  };

  useEffect(() => {
    if (!aiPromptRequest || loading || !conversation || busy || handledAiPrompt.current === aiPromptRequest.nonce) return;
    handledAiPrompt.current = aiPromptRequest.nonce;
    setUseSelection(true);
    onAiPromptHandled?.(aiPromptRequest.nonce);
    const promptContext = `File: ${activeFile || "(untitled)"}\nSelected LaTeX source:\n${aiPromptRequest.text}`;
    void sendMessage(t("latexAi.selectionConversationPrompt"), promptContext);
  }, [activeFile, aiPromptRequest, busy, conversation, loading, onAiPromptHandled, t]);

  const runAction = async () => {
    if (actionBusy || readOnly || !actionTargetValue.text.trim()) return;
    setActionBusy(true);
    setError("");
    try {
      // Always bind the request to the same live Yjs revision used by the
      // editor. The React `content` prop can be one render behind during the
      // initial sync, which used to make an untouched selection fail when the
      // result was applied.
      const live = readCurrentSource();
      if (!live.filePath || live.filePath !== activeFile) {
        setError(t("latexAi.sourceChanged"));
        return;
      }
      const wholeDocument = !selectedText;
      const from = wholeDocument
        ? 0
        : Math.max(0, Math.min(selection.startOffset, live.source.length));
      const to = wholeDocument
        ? live.source.length
        : Math.max(from, Math.min(selection.endOffset, live.source.length));
      // Read the selected range from the same live Yjs revision used for the
      // request. CodeMirror can report its selection one render behind while
      // Yjs is completing the initial sync; comparing against the old callback
      // text here caused false "source changed" errors without user edits.
      const targetSource = live.source.slice(from, to);
      if (!targetSource.trim()) {
        setError(t("latexAi.sourceChanged"));
        return;
      }
      const baseSourceHash = sourceHash(live.source);
      const result = await api<{ text: string }>(`/api/projects/${projectId}/latex-ai`, {
        method: "POST",
        body: JSON.stringify({
          action,
          source: targetSource,
          instruction: actionInstruction,
          context: selectedText ? live.source : ""
        })
      });
      setActionResult(result.text);
      setActionTarget({ from, to, original: targetSource, filePath: live.filePath, baseSourceHash, wholeDocument });
    } catch (requestError) {
      setError(requestError instanceof ApiError ? requestError.message : errorMessage(requestError));
    } finally {
      setActionBusy(false);
    }
  };

  return <aside className="latex-ai-panel">
    <div className="drawer-title latex-ai-panel-title">
      <span className="latex-ai-heading"><Sparkles size={15} /><strong>{t("latexAi.title")}</strong></span>
      <span className="drawer-title-actions"><button type="button" title={t("latexAi.newConversation")} aria-label={t("latexAi.newConversation")} onClick={() => void createConversation()}><MessageSquarePlus size={15} /></button><button type="button" aria-label={t("common.close")} onClick={onClose}><X size={17} /></button></span>
    </div>
    <div className="latex-ai-conversation-bar">
      <select aria-label={t("latexAi.conversationHistory")} value={conversation?.id ?? ""} onChange={(event) => void selectConversation(event.target.value)} disabled={loading || busy}>
        {conversations.map((item) => <option key={item.id} value={item.id}>{item.title || t("latexAi.untitledConversation")}</option>)}
      </select>
      <button type="button" title={t("latexAi.deleteConversation")} aria-label={t("latexAi.deleteConversation")} disabled={!conversation || busy} onClick={() => void deleteConversation()}><Trash2 size={14} /></button>
    </div>
    <div className="latex-ai-panel-body">
      {loading && <div className="latex-ai-empty"><LoaderCircle className="spin" size={22} /><span>{t("common.loading")}</span></div>}
      {!loading && messages.length === 0 && <div className="latex-ai-empty"><Bot size={30} /><strong>{t("latexAi.emptyTitle")}</strong><span>{t("latexAi.emptyDescription")}</span>{selectedText && <span className="latex-ai-selection-hint">{t("latexAi.selectionAttached")}</span>}</div>}
      <div className="latex-ai-messages">
        {messages.map((item) => <article className={`latex-ai-message ${item.role}`} key={item.id}>
          <div className="latex-ai-message-role">{item.role === "user" ? t("latexAi.you") : t("latexAi.assistant")}</div>
          <div className="latex-ai-message-content">{item.role === "assistant" ? <AssistantMessageContent content={item.content} /> : item.content}</div>
          {item.metadata?.attachments?.length ? <div className="latex-ai-message-attachments">{item.metadata.attachments.map((attachment) => <span key={attachment.id}><Paperclip size={11} />{attachment.filename}</span>)}</div> : null}
          {item.role === "assistant" && item.metadata?.edit && <div className="latex-ai-edit-proposal"><div className="latex-ai-edit-proposal-label"><Sparkles size={11} />{t("latexAi.editProposal", { file: item.metadata.edit.filePath })}</div><ChangedLinesPreview before={item.metadata.edit.originalSource ?? currentSource} after={item.metadata.edit.proposedSource} /><button type="button" className="primary" disabled={readOnly || item.metadata.edit.filePath !== activeFile} onClick={() => { const edit = item.metadata!.edit!; const originalSource = edit.originalSource ?? ""; void onApply(edit.proposedSource, 0, originalSource.length, originalSource, edit.baseSourceHash, edit.filePath, true); }}>{t("latexAi.applyEdit")}</button></div>}
        </article>)}
        {busy && <div className="latex-ai-progress" role="status" aria-live="polite">
          <div className="latex-ai-progress-heading"><LoaderCircle className="spin" size={14} /><strong>{t("latexAi.codexProgress")}</strong></div>
          <div ref={progressLog} className="latex-ai-progress-log" onScroll={() => {
            const element = progressLog.current;
            if (!element) return;
            followProgress.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 8;
          }}>
            {(progress.length > 0 ? progress : [t("latexAi.working")]).map((item, index) => <div key={`${index}-${item}`}>{item}</div>)}
          </div>
        </div>}
        <div ref={messagesEnd} />
      </div>
      {error && <p className="error latex-ai-panel-error">{error}</p>}
      <section className="latex-ai-quick-actions">
        <button type="button" className="latex-ai-section-toggle" aria-expanded={quickActionsExpanded} aria-controls="latex-ai-quick-actions-content" title={t(quickActionsExpanded ? "latexAi.hideQuickActions" : "latexAi.showQuickActions")} onClick={() => setQuickActionsExpanded((current) => !current)}>
          <span className="latex-ai-section-label"><Sparkles size={13} />{t("latexAi.quickActions")}</span>
          {quickActionsExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {quickActionsExpanded && <div id="latex-ai-quick-actions-content" className="latex-ai-quick-actions-content">
          <div className="latex-ai-action-row"><select value={action} onChange={(event) => setAction(event.target.value as LatexAiAction)} disabled={actionBusy || busy}><option value="polish">{t("latexAi.actions.polish")}</option><option value="translate-en">{t("latexAi.actions.translate-en")}</option><option value="translate-zh">{t("latexAi.actions.translate-zh")}</option><option value="rewrite">{t("latexAi.actions.rewrite")}</option><option value="explain">{t("latexAi.actions.explain")}</option><option value="custom">{t("latexAi.actions.custom")}</option></select><button type="button" className="primary" disabled={actionBusy || busy || readOnly || !actionTargetValue.text.trim()} onClick={() => void runAction()}>{actionBusy && <LoaderCircle className="spin" size={13} />}{t("latexAi.run")}</button></div>
          {action === "custom" && <textarea className="latex-ai-action-instruction" rows={2} value={actionInstruction} onChange={(event) => setActionInstruction(event.target.value)} placeholder={t("latexAi.instructionPlaceholder")} disabled={actionBusy || busy} />}
          {actionResult && <div className="latex-ai-action-result"><ChangedLinesPreview before={actionTarget?.original ?? currentSource} after={actionResult} /><button type="button" className="primary" disabled={readOnly || !actionTarget} onClick={() => { if (actionTarget) void onApply(actionResult, actionTarget.from, actionTarget.to, actionTarget.original, actionTarget.baseSourceHash, actionTarget.filePath, actionTarget.wholeDocument); }}>{t("latexAi.apply")}</button></div>}
        </div>}
      </section>
    </div>
    <div className="latex-ai-composer">
      {useSelection && selectedText && <button type="button" className="latex-ai-context-chip" onClick={() => setUseSelection(false)} title={t("latexAi.removeSelectionContext")}><span>{activeFile || t("latexAi.selection")}: {selectedText.replace(/\s+/g, " ").slice(0, 90)}</span><X size={12} /></button>}
      {pendingFiles.length > 0 && <div className="latex-ai-pending-files">{pendingFiles.map((file) => <span key={`${file.name}-${file.size}`}><Paperclip size={11} />{file.name}<button type="button" onClick={() => setPendingFiles((current) => current.filter((item) => item !== file))}><X size={11} /></button></span>)}</div>}
      <textarea ref={messageInput} rows={3} value={message} onChange={(event) => setMessage(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void sendMessage(); } }} placeholder={selectedText ? t("latexAi.selectionQuestionPlaceholder") : t("latexAi.questionPlaceholder")} disabled={busy || loading} />
      <div className="latex-ai-composer-actions"><label className="latex-ai-upload" title={t("latexAi.uploadHint")}><input ref={fileInput} type="file" multiple accept="image/*,.tex,.sty,.cls,.bib,.txt,.md,.markdown,.csv,.json,.yaml,.yml,.xml,.log,.rst" onChange={(event) => { setPendingFiles(Array.from(event.target.files ?? [])); }} disabled={busy} /><ImagePlus size={15} /><span>{t("latexAi.attach")}</span></label><label className="latex-ai-selection-toggle"><input type="checkbox" checked={useSelection && Boolean(selectedText)} disabled={!selectedText || busy} onChange={(event) => setUseSelection(event.target.checked)} />{t("latexAi.useSelection")}</label><label className="latex-ai-selection-toggle"><input type="checkbox" checked={editCurrentFile} disabled={busy || readOnly || !/\.tex$/i.test(activeFile)} onChange={(event) => setEditCurrentFile(event.target.checked)} />{t("latexAi.editCurrentFile")}</label><button type="button" className="primary latex-ai-send" disabled={busy || loading || (!message.trim() && pendingFiles.length === 0)} onClick={() => void sendMessage()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Send size={14} />}{t("latexAi.send")}</button></div>
    </div>
  </aside>;
}

export default LatexAiPanel;
