import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import type { DatabaseConnection, UserRow } from "../db.js";
import type { ProjectMutationCoordinator } from "../projectMutations.js";
import type { HistoryReason, HistoryRecordOptions } from "../history.js";
import { requireUser } from "../auth.js";
import { accessibleProject, canEdit } from "../projects.js";
import { resolveSourcePath, safeRelativePath, sourceRoot } from "../files.js";
import { apiError } from "../http.js";
import {
  chatAttachmentDataUrl,
  isChatImage,
  isChatText,
  runLatexAiCompletion,
  runLatexAi,
  runLatexAiChat,
  LatexAiNotConfiguredError,
  LatexAiResponseError
} from "../latexAi.js";
import { protectLatex, restoreLatex, type LatexAiAction } from "../../shared/latexAi.js";

interface LatexAiRouteContext {
  config: Config;
  db: DatabaseConnection;
  projectMutations: ProjectMutationCoordinator;
  recordHistory: (projectId: string, userId: string | null, reason: HistoryReason, paths?: readonly string[], options?: HistoryRecordOptions) => unknown;
}

const ACTIONS: readonly LatexAiAction[] = ["translate-en", "translate-zh", "polish", "rewrite", "explain", "custom"];
const MAX_CHAT_MESSAGE_LENGTH = 40_000;
const MAX_CHAT_CONTEXT_LENGTH = 40_000;
const MAX_CHAT_HISTORY_TURNS = 20;
const MAX_CHAT_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_COMPLETION_BEFORE_LENGTH = 12_000;
const MAX_COMPLETION_AFTER_LENGTH = 6_000;

type ChatRole = "user" | "assistant";

interface ChatMessageRow {
  id: string;
  conversation_id: string;
  role: ChatRole;
  content: string;
  metadata_json: string;
  created_at: string;
}

interface ConversationRow {
  id: string;
  project_id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

interface ChatAttachmentInput {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

interface ChatRequestInput {
  message: string;
  context: string;
  attachments: ChatAttachmentInput[];
  edit?: { filePath: string; source: string };
}

export function registerLatexAiRoutes(app: FastifyInstance, context: LatexAiRouteContext): void {
  const { config, db, projectMutations, recordHistory } = context;
  app.get("/api/latex-ai/status", async (request, reply) => {
    if (!requireUser(request, reply, db)) return;
    return {
      configured: config.latexAiProvider === "codex"
        ? Boolean(config.latexAiCodexCommand.trim())
        : Boolean(config.latexAiBaseUrl.trim() && config.latexAiModel.trim()),
      provider: config.latexAiProvider,
      model: config.latexAiProvider === "codex" ? "Codex CLI" : config.latexAiModel.trim() || null
    };
  });

  app.post("/api/projects/:id/translate", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const body = (request.body ?? {}) as Record<string, unknown>;
    const source = typeof body.source === "string" ? body.source : "";
    const target = body.target === "en" || body.target === "zh" ? body.target : null;
    const alternatives = body.alternatives === true;
    if (!target || !source.trim() || source.length > 12_000) return apiError(reply, 400, "REQUEST_INVALID");
    const alternativeInstruction = target === "en"
      ? "This is a multi-candidate translation task, not a single-translation task. Generate exactly 5 distinct English alternatives with the same or closely related meaning. For a word, use natural synonyms or near-synonyms; for a phrase or sentence, use complete phrase or sentence variants. Put exactly one candidate on each line. Do not merge candidates into one line, and do not add numbering, bullets, explanations, quotation marks, or Markdown."
      : "This is a multi-candidate translation task, not a single-translation task. Generate exactly 5 distinct Chinese alternatives with the same or closely related meaning. Put exactly one candidate on each line. Do not merge candidates into one line, and do not add numbering, bullets, explanations, quotation marks, or Markdown.";
    try {
      const text = await runLatexAi(config, {
        action: target === "en" ? "translate-en" : "translate-zh",
        source,
        instruction: alternatives ? alternativeInstruction : "",
        context: "",
        projectDirectory: sourceRoot(config, id)
      });
      return { text, target };
    } catch (error) {
      if (error instanceof LatexAiNotConfiguredError) return apiError(reply, 503, "LATEX_AI_NOT_CONFIGURED");
      if (error instanceof LatexAiResponseError) return apiError(reply, 502, "LATEX_AI_UNAVAILABLE");
      throw error;
    }
  });

  app.post("/api/projects/:id/latex-ai/completion", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = accessibleProject(db, id, user);
    if (!project) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    if (!canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
    const body = (request.body ?? {}) as Record<string, unknown>;
    const before = typeof body.before === "string" ? body.before : "";
    const after = typeof body.after === "string" ? body.after : "";
    if (typeof body.filePath !== "string" || before.length > MAX_COMPLETION_BEFORE_LENGTH || after.length > MAX_COMPLETION_AFTER_LENGTH) {
      return apiError(reply, 400, "REQUEST_INVALID");
    }
    let filePath: string;
    try { filePath = safeRelativePath(body.filePath); } catch { return apiError(reply, 400, "REQUEST_INVALID"); }
    if (!/\.tex$/i.test(filePath)) return apiError(reply, 400, "REQUEST_INVALID");
    const absolute = resolveSourcePath(config, id, filePath);
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) return apiError(reply, 404, "FILE_NOT_FOUND");
    try {
      const completion = await runLatexAiCompletion(config, {
        filePath,
        before,
        after,
        projectDirectory: sourceRoot(config, id)
      });
      return { completion, model: config.latexAiProvider === "codex" ? "Codex CLI" : config.latexAiModel.trim() };
    } catch (error) {
      if (error instanceof LatexAiNotConfiguredError) return apiError(reply, 503, "LATEX_AI_NOT_CONFIGURED");
      if (error instanceof LatexAiResponseError) return apiError(reply, 502, "LATEX_AI_UNAVAILABLE");
      throw error;
    }
  });

  app.post("/api/projects/:id/latex-ai/snapshots", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = accessibleProject(db, id, user);
    if (!project) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    if (!canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
    const body = (request.body ?? {}) as Record<string, unknown>;
    const phase = body.phase === "before" || body.phase === "after" ? body.phase : null;
    if (!phase || typeof body.path !== "string" || typeof body.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(body.sourceHash)) {
      return apiError(reply, 400, "REQUEST_INVALID");
    }
    let filePath: string;
    try { filePath = safeRelativePath(body.path); } catch { return apiError(reply, 400, "REQUEST_INVALID"); }
    if (!/\.tex$/i.test(filePath)) return apiError(reply, 400, "REQUEST_INVALID");
    return await projectMutations.runConsistentRead(id, () => {
      const absolute = resolveSourcePath(config, id, filePath);
      if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) return apiError(reply, 404, "FILE_NOT_FOUND");
      const source = fs.readFileSync(absolute, "utf8");
      const actualHash = createHash("sha256").update(source, "utf8").digest("hex");
      if (actualHash !== body.sourceHash) return apiError(reply, 409, "LATEX_AI_SOURCE_CHANGED");
      const label = phase === "before" ? "AI 应用前" : "AI 应用后";
      const version = recordHistory(id, user.id, "checkpoint", [filePath], { force: true, label });
      return { ok: true, phase, path: filePath, snapshot: version };
    }, { preflight: () => {
      const current = accessibleProject(db, id, user);
      if (!current || !canEdit(current)) throw new Error("Project access changed");
    } });
  });

  app.post("/api/projects/:id/latex-ai", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = accessibleProject(db, id, user);
    if (!project || !canEdit(project)) return apiError(reply, 403, "COMPILE_FORBIDDEN");
    const body = (request.body ?? {}) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action as LatexAiAction : "polish";
    const source = typeof body.source === "string" ? body.source : "";
    const instruction = typeof body.instruction === "string" ? body.instruction : "";
    const context = typeof body.context === "string" ? body.context : "";
    if (!ACTIONS.includes(action) || !source.trim() || source.length > 120_000) {
      return apiError(reply, 400, "REQUEST_INVALID");
    }
    const protectedLatex = protectLatex(source);
    try {
      const maskedResult = await runLatexAi(config, {
        action,
        source: protectedLatex.masked,
        instruction,
        context,
        projectDirectory: sourceRoot(config, id)
      });
      const restored = restoreLatex(maskedResult, protectedLatex);
      if (restored.missing.length > 0) {
        throw new LatexAiResponseError("The model changed protected LaTeX tokens");
      }
      return { text: restored.text, model: config.latexAiProvider === "codex" ? "Codex CLI" : config.latexAiModel.trim() };
    } catch (error) {
      if (error instanceof LatexAiNotConfiguredError) {
        return apiError(reply, 503, "LATEX_AI_NOT_CONFIGURED");
      }
      if (error instanceof LatexAiResponseError) {
        return apiError(reply, 502, "LATEX_AI_UNAVAILABLE");
      }
      throw error;
    }
  });

  app.get("/api/projects/:id/latex-ai/conversations", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const rows = db.prepare(`SELECT id, project_id, user_id, title, created_at, updated_at
      FROM latex_ai_conversations WHERE project_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 100`)
      .all(id, user.id) as ConversationRow[];
    return { conversations: rows.map(publicConversation) };
  });

  app.post("/api/projects/:id/latex-ai/conversations", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const body = (request.body ?? {}) as { title?: unknown };
    const conversation = createConversation(db, id, user, typeof body.title === "string" ? body.title : "");
    return reply.code(201).send({ conversation: publicConversation(conversation), messages: [] });
  });

  app.get("/api/projects/:id/latex-ai/conversations/:conversationId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, conversationId } = request.params as { id: string; conversationId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const conversation = findConversation(db, id, conversationId, user.id);
    if (!conversation) return apiError(reply, 404, "LATEX_AI_CONVERSATION_NOT_FOUND");
    return {
      conversation: publicConversation(conversation),
      messages: messagesForConversation(db, conversationId)
    };
  });

  app.delete("/api/projects/:id/latex-ai/conversations/:conversationId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, conversationId } = request.params as { id: string; conversationId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const conversation = findConversation(db, id, conversationId, user.id);
    if (!conversation) return apiError(reply, 404, "LATEX_AI_CONVERSATION_NOT_FOUND");
    db.prepare("DELETE FROM latex_ai_conversations WHERE id = ? AND project_id = ? AND user_id = ?").run(conversationId, id, user.id);
    fs.rmSync(chatStorageDirectory(config, id, conversationId), { recursive: true, force: true });
    return { ok: true };
  });

  app.post("/api/projects/:id/latex-ai/conversations/:conversationId/messages", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, conversationId } = request.params as { id: string; conversationId: string };
    const project = accessibleProject(db, id, user);
    if (!project) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const conversation = findConversation(db, id, conversationId, user.id);
    if (!conversation) return apiError(reply, 404, "LATEX_AI_CONVERSATION_NOT_FOUND");
    let input: ChatRequestInput;
    try {
      input = await readChatRequest(request);
    } catch (error) {
      if (error instanceof ChatRequestError) return apiError(reply, error.status, error.code);
      throw error;
    }
    if (!input.message.trim() || input.message.length > MAX_CHAT_MESSAGE_LENGTH || input.context.length > MAX_CHAT_CONTEXT_LENGTH) {
      return apiError(reply, 400, "REQUEST_INVALID");
    }
    if (input.edit) {
      if (!canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
      if (!/\.tex$/i.test(input.edit.filePath) || input.edit.source.length > 120_000) return apiError(reply, 400, "REQUEST_INVALID");
    }
    try {
      return await executeChatMessage(config, db, id, conversationId, user, conversation, input);
    } catch (error) {
      if (error instanceof LatexAiNotConfiguredError) return apiError(reply, 503, "LATEX_AI_NOT_CONFIGURED");
      if (error instanceof LatexAiResponseError) return apiError(reply, 502, "LATEX_AI_UNAVAILABLE");
      throw error;
    }
  });

  app.post("/api/projects/:id/latex-ai/conversations/:conversationId/messages/stream", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, conversationId } = request.params as { id: string; conversationId: string };
    const project = accessibleProject(db, id, user);
    if (!project) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const conversation = findConversation(db, id, conversationId, user.id);
    if (!conversation) return apiError(reply, 404, "LATEX_AI_CONVERSATION_NOT_FOUND");
    let input: ChatRequestInput;
    try {
      input = await readChatRequest(request);
    } catch (error) {
      if (error instanceof ChatRequestError) return apiError(reply, error.status, error.code);
      throw error;
    }
    if (!input.message.trim() || input.message.length > MAX_CHAT_MESSAGE_LENGTH || input.context.length > MAX_CHAT_CONTEXT_LENGTH) {
      return apiError(reply, 400, "REQUEST_INVALID");
    }
    if (input.edit) {
      if (!canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
      if (!/\.tex$/i.test(input.edit.filePath) || input.edit.source.length > 120_000) return apiError(reply, 400, "REQUEST_INVALID");
    }

    const abortController = new AbortController();
    let clientClosed = false;
    const handleClientClose = (): void => {
      clientClosed = true;
      abortController.abort();
    };
    reply.hijack();
    // The request stream closes after its body has been consumed. Observe the
    // response socket instead so multipart uploads do not cancel the Codex run.
    reply.raw.once("close", handleClientClose);
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    const sendEvent = (event: string, data: unknown): void => {
      if (clientClosed || reply.raw.destroyed || reply.raw.writableEnded) return;
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const heartbeat = setInterval(() => {
      sendEvent("status", { message: "论文 AI 仍在处理中…" });
    }, 15_000);
    sendEvent("status", { message: config.latexAiProvider === "codex" ? "正在连接 Codex CLI…" : "正在连接论文 AI 服务…" });
    try {
      const result = await executeChatMessage(config, db, id, conversationId, user, conversation, input, (message) => {
        sendEvent("status", { message });
      }, abortController.signal);
      sendEvent("complete", result);
    } catch (error) {
      if (!clientClosed) {
        const code = error instanceof LatexAiNotConfiguredError
          ? "LATEX_AI_NOT_CONFIGURED"
          : error instanceof LatexAiResponseError
            ? "LATEX_AI_UNAVAILABLE"
            : "LATEX_AI_STREAM_FAILED";
        sendEvent("error", { code, message: error instanceof Error ? error.message : "论文 AI 请求失败" });
      }
    } finally {
      clearInterval(heartbeat);
      reply.raw.removeListener("close", handleClientClose);
      if (!reply.raw.writableEnded) reply.raw.end();
    }
  });
}

async function executeChatMessage(
  config: Config,
  db: DatabaseConnection,
  projectId: string,
  conversationId: string,
  user: UserRow,
  conversation: ConversationRow,
  input: ChatRequestInput,
  onProgress?: (message: string) => void,
  signal?: AbortSignal
) {
  const attachments = input.attachments.map((attachment) => storeAttachment(config, db, projectId, conversationId, user, attachment));
  const previous = messagesForConversation(db, conversationId);
  const history = previous.slice(-MAX_CHAT_HISTORY_TURNS).map((message) => ({ role: message.role, content: message.content }));
  const aiAttachments = attachments.map((attachment) => ({
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    filePath: attachment.storagePath,
    ...(attachment.text !== null ? { text: attachment.text } : {}),
    ...(attachment.dataUrl ? { dataUrl: attachment.dataUrl } : {})
  }));
  const metadata = {
    context: input.context ? "editor-context" : null,
    attachments: attachments.map(({ id: attachmentId, filename, mimeType, byteSize }) => ({ id: attachmentId, filename, mimeType, byteSize }))
  };
  const createdAt = new Date().toISOString();
  const userMessageId = randomUUID();
  db.prepare(`INSERT INTO latex_ai_messages (id, conversation_id, role, content, metadata_json, created_at)
    VALUES (?, ?, 'user', ?, ?, ?)`)
    .run(userMessageId, conversationId, input.message, JSON.stringify(metadata), createdAt);
  const title = conversation.title || input.message.trim().replace(/\s+/g, " ").slice(0, 80);
  db.prepare("UPDATE latex_ai_conversations SET title = ?, updated_at = ? WHERE id = ?")
    .run(title, createdAt, conversationId);

  const aiResult = await runLatexAiChat(config, {
    history,
    message: input.message,
    context: input.context,
    attachments: aiAttachments,
    edit: input.edit,
    projectDirectory: sourceRoot(config, projectId)
  }, onProgress, signal);
  const assistantId = randomUUID();
  const assistantCreatedAt = new Date().toISOString();
  const assistantMetadata = aiResult.proposedSource && aiResult.editFilePath && aiResult.baseSourceHash
    ? JSON.stringify({ edit: { filePath: aiResult.editFilePath, proposedSource: aiResult.proposedSource, baseSourceHash: aiResult.baseSourceHash, originalSource: aiResult.originalSource } })
    : "{}";
  db.prepare(`INSERT INTO latex_ai_messages (id, conversation_id, role, content, metadata_json, created_at)
    VALUES (?, ?, 'assistant', ?, ?, ?)`)
    .run(assistantId, conversationId, aiResult.answer, assistantMetadata, assistantCreatedAt);
  db.prepare("UPDATE latex_ai_conversations SET updated_at = ? WHERE id = ?").run(assistantCreatedAt, conversationId);
  const current = findConversation(db, projectId, conversationId, user.id)!;
  return {
    conversation: publicConversation(current),
    messages: [messageById(db, userMessageId)!, messageById(db, assistantId)!],
    model: config.latexAiProvider === "codex" ? "Codex CLI" : config.latexAiModel.trim()
  };
}

class ChatRequestError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}

async function readChatRequest(request: import("fastify").FastifyRequest): Promise<ChatRequestInput> {
  const contentType = String(request.headers["content-type"] ?? "");
  if (!contentType.includes("multipart/form-data")) {
    const body = (request.body ?? {}) as Record<string, unknown>;
    return {
      message: typeof body.message === "string" ? body.message : "",
      context: typeof body.context === "string" ? body.context : "",
      attachments: [],
      edit: typeof body.editFilePath === "string" && typeof body.editSource === "string"
        ? { filePath: body.editFilePath, source: body.editSource }
        : undefined
    };
  }
  const fields: Record<string, string> = {};
  const attachments: ChatAttachmentInput[] = [];
  for await (const part of request.parts()) {
    if (part.type === "file") {
      const bytes = await part.toBuffer();
      if (bytes.byteLength > MAX_CHAT_ATTACHMENT_BYTES) throw new ChatRequestError(413, "LATEX_AI_ATTACHMENT_TOO_LARGE");
      const filename = part.filename.trim().slice(0, 160) || "attachment";
      const mimeType = (part.mimetype || "application/octet-stream").toLowerCase();
      if (!isChatImage(mimeType) && !isChatText(filename, mimeType)) throw new ChatRequestError(400, "LATEX_AI_ATTACHMENT_UNSUPPORTED");
      attachments.push({ filename, mimeType, bytes });
    } else {
      fields[part.fieldname] = String(part.value ?? "");
    }
  }
  return {
    message: fields.message ?? "",
    context: fields.context ?? "",
    attachments,
    edit: fields.editFilePath && fields.editSource
      ? { filePath: fields.editFilePath, source: fields.editSource }
      : undefined
  };
}

function createConversation(db: DatabaseConnection, projectId: string, user: UserRow, title: string): ConversationRow {
  const now = new Date().toISOString();
  const row: ConversationRow = { id: randomUUID(), project_id: projectId, user_id: user.id, title: title.trim().slice(0, 120), created_at: now, updated_at: now };
  db.prepare(`INSERT INTO latex_ai_conversations (id, project_id, user_id, title, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(row.id, row.project_id, row.user_id, row.title, row.created_at, row.updated_at);
  return row;
}

function findConversation(db: DatabaseConnection, projectId: string, conversationId: string, userId: string): ConversationRow | null {
  return (db.prepare(`SELECT id, project_id, user_id, title, created_at, updated_at
    FROM latex_ai_conversations WHERE id = ? AND project_id = ? AND user_id = ?`).get(conversationId, projectId, userId) as ConversationRow | undefined) ?? null;
}

function publicConversation(row: ConversationRow) {
  return { id: row.id, projectId: row.project_id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at };
}

function messagesForConversation(db: DatabaseConnection, conversationId: string) {
  return (db.prepare(`SELECT id, conversation_id, role, content, metadata_json, created_at
    FROM latex_ai_messages WHERE conversation_id = ? ORDER BY created_at ASC`).all(conversationId) as ChatMessageRow[]).map(publicMessage);
}

function messageById(db: DatabaseConnection, messageId: string) {
  const row = db.prepare(`SELECT id, conversation_id, role, content, metadata_json, created_at
    FROM latex_ai_messages WHERE id = ?`).get(messageId) as ChatMessageRow | undefined;
  return row ? publicMessage(row) : null;
}

function publicMessage(row: ChatMessageRow) {
  let metadata: unknown = {};
  try { metadata = JSON.parse(row.metadata_json); } catch { /* keep empty metadata */ }
  return { id: row.id, conversationId: row.conversation_id, role: row.role, content: row.content, metadata, createdAt: row.created_at };
}

function chatStorageDirectory(config: Config, projectId: string, conversationId: string): string {
  return path.join(config.dataDir, "latex-ai", projectId, conversationId);
}

function storeAttachment(config: Config, db: DatabaseConnection, projectId: string, conversationId: string, user: UserRow, input: ChatAttachmentInput) {
  const id = randomUUID();
  const directory = chatStorageDirectory(config, projectId, conversationId);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const extension = path.extname(input.filename).slice(0, 16).replace(/[^a-zA-Z0-9.]/g, "");
  const storagePath = path.join(directory, `${id}${extension}`);
  fs.writeFileSync(storagePath, input.bytes, { mode: 0o600 });
  const createdAt = new Date().toISOString();
  db.prepare(`INSERT INTO latex_ai_attachments (id, project_id, conversation_id, user_id, filename, mime_type, byte_size, storage_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, conversationId, user.id, input.filename, input.mimeType, input.bytes.byteLength, storagePath, createdAt);
  const text = isChatText(input.filename, input.mimeType) ? input.bytes.toString("utf8").slice(0, 120_000) : null;
  const dataUrl = isChatImage(input.mimeType) ? chatAttachmentDataUrl(input.mimeType, input.bytes) : null;
  return { id, filename: input.filename, mimeType: input.mimeType, byteSize: input.bytes.byteLength, storagePath, text, dataUrl };
}
