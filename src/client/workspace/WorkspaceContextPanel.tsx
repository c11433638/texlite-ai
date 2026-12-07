import { lazy } from "react";
import { Panel, PanelResizeHandle } from "react-resizable-panels";
import { AtSign, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Comment, CommentMention, FileEntry, Project, SiteConfig, User } from "../types";
import type { EditorPreferences } from "../editorPreferences";
import { CommentThread } from "./Comments";
import { LazyPanel } from "../LazyLoadBoundary";
import { LatexAiPanel, type LatexAiPromptRequest } from "./LatexAiPanel";
import type { SourceSelection } from "./useProjectComments";

const ProjectSettings = lazy(() => import("./ProjectSettings").then((module) => ({ default: module.ProjectSettings })));

export interface WorkspaceContextPanelProps {
  sidePanel: "comments" | "settings" | "latexAi" | null;
  onClose: () => void;
  project: Project;
  projectId: string;
  site: SiteConfig;
  files: FileEntry[];
  currentUserId: string;
  currentUserRole: User["role"];
  comments: Comment[];
  unreadMentions: CommentMention[];
  onMarkMentionRead: (mentionId: string) => Promise<boolean>;
  onMarkAllMentionsRead: () => Promise<boolean>;
  targetCommentId?: string | null;
  targetReplyId?: string | null;
  onFocusComment: (comment: Comment) => void;
  onToggleComment: (comment: Comment) => Promise<void>;
  onReplyComment: (comment: Comment, content: string) => Promise<boolean>;
  onEditComment: (comment: Comment, content: string) => Promise<boolean>;
  onDeleteComment: (comment: Comment) => Promise<boolean>;
  onEditCommentReply: (comment: Comment, replyId: string, content: string) => Promise<boolean>;
  onDeleteCommentReply: (comment: Comment, replyId: string) => Promise<boolean>;
  onDecideSuggestion: (comment: Comment, replyId: string, decision: "accept" | "reject" | "undo") => Promise<boolean>;
  dictionaryWords: string[];
  onDictionaryChange: (words: string[]) => void;
  editorPreferences: EditorPreferences;
  onEditorPreferences: (preferences: EditorPreferences) => void;
  spellCheckCount: number | null;
  spellCheckUniqueCount: number | null;
  spellCheckIndex: number;
  onSpellCheckNavigate: (index: number) => void;
  onProject: (project: Project) => void;
  activeFile: string;
  content: string;
  currentSource: string;
  readCurrentSource: () => { filePath: string; source: string };
  selection: SourceSelection;
  readOnly: boolean;
  onLatexAiApply: (text: string, from: number, to: number, original: string, expectedHash?: string, filePath?: string, wholeDocument?: boolean) => Promise<void>;
  latexAiPromptRequest?: LatexAiPromptRequest | null;
  onLatexAiPromptHandled?: (nonce: number) => void;
}

export function WorkspaceContextPanel({
  sidePanel, onClose, project, projectId, site, files, currentUserId, currentUserRole, comments, unreadMentions,
  onMarkMentionRead, onMarkAllMentionsRead, targetCommentId, targetReplyId, onFocusComment,
  onToggleComment, onReplyComment, onEditComment, onDeleteComment, onEditCommentReply,
  onDeleteCommentReply, onDecideSuggestion, dictionaryWords, onDictionaryChange, editorPreferences,
  onEditorPreferences, spellCheckCount, spellCheckUniqueCount, spellCheckIndex,
  onSpellCheckNavigate, onProject, activeFile, content, currentSource, readCurrentSource, selection, readOnly, onLatexAiApply,
  latexAiPromptRequest, onLatexAiPromptHandled
}: WorkspaceContextPanelProps) {
  const { t } = useTranslation();
  if (!sidePanel) return null;
  return <><PanelResizeHandle className="resize-handle" /><Panel id="context" order={4} defaultSize={20} minSize={15} maxSize={38}><aside className="context-panel">
    {sidePanel === "comments" && <><div className="drawer-title"><strong>{t("editor.sourceComments")}</strong><span className="drawer-title-actions">{unreadMentions.length > 0 && <button className="drawer-mention-read-all" type="button" onClick={() => void onMarkAllMentionsRead()} title={t("editor.markAllMentionsRead")}><AtSign aria-hidden size={13} /><span>{t("editor.markAllMentionsRead")}</span></button>}<button aria-label={t("common.close")} onClick={onClose}><X size={17} /></button></span></div><div className="comments">{comments.map((comment) => {
      const unreadCommentMentionId = unreadMentions.find((mention) => mention.commentId === comment.id && !mention.replyId)?.id;
      const unreadReplyMentionIds = new Map(unreadMentions.filter((mention) => mention.commentId === comment.id && mention.replyId).map((mention) => [mention.replyId!, mention.id]));
      return <CommentThread key={comment.id} projectId={projectId} comment={comment} currentUserId={currentUserId}
        unreadCommentMentionId={unreadCommentMentionId} unreadReplyMentionIds={unreadReplyMentionIds}
        highlightedComment={targetCommentId === comment.id && !targetReplyId} highlightedReplyId={targetCommentId === comment.id ? targetReplyId : null}
        onMarkMentionRead={onMarkMentionRead} onFocus={() => onFocusComment(comment)} onToggle={() => void onToggleComment(comment)} onReply={(content) => onReplyComment(comment, content)} onEdit={(content) => onEditComment(comment, content)} onDelete={() => onDeleteComment(comment)} onEditReply={(replyId, content) => onEditCommentReply(comment, replyId, content)} onDeleteReply={(replyId) => onDeleteCommentReply(comment, replyId)}
        canDecideSuggestions={!readOnly} onDecideSuggestion={(replyId, decision) => onDecideSuggestion(comment, replyId, decision)} />;
    })}{comments.length === 0 && <p className="muted padded">{t("editor.noComments")}</p>}</div></>}
    {sidePanel === "settings" && <LazyPanel onClose={onClose}><ProjectSettings onClose={onClose} project={project} projectId={projectId} site={site} files={files} dictionaryWords={dictionaryWords} onDictionaryChange={onDictionaryChange} editorPreferences={editorPreferences} onEditorPreferences={onEditorPreferences} canManageLatexAi={currentUserRole === "admin"} spellCheckCount={spellCheckCount} spellCheckUniqueCount={spellCheckUniqueCount} spellCheckIndex={spellCheckIndex} onSpellCheckNavigate={onSpellCheckNavigate} onProject={onProject} /></LazyPanel>}
    {sidePanel === "latexAi" && <LatexAiPanel projectId={projectId} activeFile={activeFile} content={content} currentSource={currentSource} readCurrentSource={readCurrentSource} selection={selection} readOnly={readOnly} onClose={onClose} onApply={onLatexAiApply} aiPromptRequest={latexAiPromptRequest} onAiPromptHandled={onLatexAiPromptHandled} />}
  </aside></Panel></>;
}
