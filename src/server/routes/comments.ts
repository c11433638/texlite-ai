import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth.js";
import { createSourceAnchor, offsetToLine } from "../anchors.js";
import type { CollaborationService } from "../collaboration.js";
import type { Config } from "../config.js";
import type { DatabaseConnection } from "../db.js";
import { resolveSourcePath, safeRelativePath } from "../files.js";
import { apiError, httpError } from "../http.js";
import type { ProjectMutationCoordinator } from "../projectMutations.js";
import { accessibleProject, canEdit } from "../projects.js";
import { reanchorFileComments } from "../anchors.js";
import { locateSuggestion, MAX_SUGGESTION_CHARS } from "../../shared/suggestion.js";
import {
  commentMentionForUser,
  createCommentMentions,
  listCommentMentions,
  markAllCommentMentionsRead,
  markCommentMentionRead,
  markCommentMentionsResolved,
  mentionableUsersForProject
} from "../commentMentions.js";
import { commentsForFile, now, repliesForComment, text } from "./projectShared.js";

interface CommentRouteContext {
  config: Config;
  db: DatabaseConnection;
  collaboration: CollaborationService;
  projectMutations: ProjectMutationCoordinator;
}

/** Register source-anchored comments and reply routes. */
export function registerCommentRoutes(app: FastifyInstance, context: CommentRouteContext): void {
  const { config, db, collaboration, projectMutations } = context;
  /** Live collaborative text when a room is open, otherwise the file on disk. */
  const currentSource = (projectId: string, filePath: string): string => {
    const live = collaboration.fileContent(projectId, filePath);
    if (live !== null) return live;
    const absolute = resolveSourcePath(config, projectId, filePath);
    return fs.existsSync(absolute) ? fs.readFileSync(absolute, "utf8") : "";
  };

  app.get("/api/projects/:id/mention-candidates", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    // Mentions are intended to notify another participant. Excluding the
    // author avoids offering a no-op self notification in every composer.
    return { users: mentionableUsersForProject(db, id, user.id) };
  });

  app.get("/api/projects/:id/mentions", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const query = request.query as { unread?: string; limit?: string; path?: string };
    const requestedLimit = Number.parseInt(query.limit ?? "50", 10);
    return {
      mentions: listCommentMentions(db, id, user.id, {
        unreadOnly: query.unread === "1" || query.unread === "true",
        limit: Number.isFinite(requestedLimit) ? requestedLimit : 50,
        filePath: typeof query.path === "string" && query.path ? safeRelativePath(query.path) : undefined
      })
    };
  });

  app.get("/api/projects/:id/mentions/:mentionId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, mentionId } = request.params as { id: string; mentionId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const mention = commentMentionForUser(db, mentionId, id, user.id);
    if (!mention) return apiError(reply, 404, "MENTION_NOT_FOUND");
    return { mention };
  });

  app.post("/api/projects/:id/mentions/:mentionId/read", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, mentionId } = request.params as { id: string; mentionId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    if (!commentMentionForUser(db, mentionId, id, user.id)) return apiError(reply, 404, "MENTION_NOT_FOUND");
    return { ok: true, changed: markCommentMentionRead(db, mentionId, user.id, now(), "manual") };
  });

  app.post("/api/projects/:id/mentions/read-all", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    return { ok: true, changed: markAllCommentMentionsRead(db, id, user.id, now()) };
  });

  app.get("/api/projects/:id/comments", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    const { path: filePath } = request.query as { path?: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const relative = safeRelativePath(filePath ?? "");
    return {
      comments: await projectMutations.runConsistentRead(id, () => commentsForFile(db, config, id, relative), {
        preflight: () => {
          if (!accessibleProject(db, id, user)) throw httpError(404, "PROJECT_NOT_FOUND");
        }
      })
    };
  });

  app.post("/api/projects/:id/comments", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const body = request.body as Record<string, unknown>;
    const createdAt = now();
    const filePath = safeRelativePath(typeof body.path === "string" ? body.path : "");
    return await projectMutations.runWrite(id, () => {
      const absolute = resolveSourcePath(config, id, filePath);
      if (!fs.existsSync(absolute)) return apiError(reply, 404, "COMMENT_FILE_NOT_FOUND");
      const source = fs.readFileSync(absolute, "utf8");
      if (!Number.isInteger(body.startOffset) || !Number.isInteger(body.endOffset)) {
        return apiError(reply, 400, "COMMENT_RANGE_INVALID");
      }
      // The browser supplies the exact source revision the user selected.
      // Keep this optional for an already-open client during an upgrade;
      // current clients never bind an annotation to offsets from a different
      // revision.
      if (body.sourceHash !== undefined) {
        if (typeof body.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(body.sourceHash)) {
          return apiError(reply, 400, "REQUEST_INVALID");
        }
        const currentHash = createHash("sha256").update(source, "utf8").digest("hex");
        if (currentHash !== body.sourceHash) return apiError(reply, 409, "COMMENT_SOURCE_CHANGED");
      }
      const anchor = createSourceAnchor(source, Number(body.startOffset), Number(body.endOffset));
      const comment = {
        id: randomUUID(), filePath,
        content: text(body.content, 5000)
      };
      db.transaction(() => {
        db.prepare(`INSERT INTO comments
          (id, project_id, file_path, author_id, selected_text, start_offset, end_offset,
           context_before, context_after, orphaned, start_line, end_line, content, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
          .run(
            comment.id, id, comment.filePath, user.id, anchor.selectedText, anchor.startOffset, anchor.endOffset,
            anchor.contextBefore, anchor.contextAfter, offsetToLine(source, anchor.startOffset),
            offsetToLine(source, anchor.endOffset), comment.content, createdAt, createdAt
          );
        createCommentMentions(db, {
          projectId: id, commentId: comment.id, authorId: user.id,
          content: comment.content, createdAt
        });
      })();
      const created = commentsForFile(db, config, id, filePath).find((item) => item.id === comment.id);
      collaboration.signalComments(id);
      return reply.code(201).send({ comment: created });
    }, { preflight: () => {
      if (!accessibleProject(db, id, user)) throw httpError(404, "PROJECT_NOT_FOUND");
    } });
  });

  app.post("/api/projects/:id/comments/:commentId/replies", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId } = request.params as { id: string; commentId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    if (!db.prepare("SELECT 1 FROM comments WHERE id = ? AND project_id = ?").get(commentId, id)) {
      return apiError(reply, 404, "COMMENT_NOT_FOUND");
    }
    const body = request.body as { content?: unknown; suggestion?: unknown };
    const createdAt = now();
    const replyId = randomUUID();
    const content = text(body.content, 5000);
    let suggestion: { original: string; replacement: string } | null = null;
    if (body.suggestion !== undefined && body.suggestion !== null) {
      const candidate = body.suggestion as { original?: unknown; replacement?: unknown };
      if (typeof candidate !== "object" || typeof candidate.original !== "string" || typeof candidate.replacement !== "string"
        || !candidate.original || candidate.original === candidate.replacement
        || candidate.original.length > MAX_SUGGESTION_CHARS || candidate.replacement.length > MAX_SUGGESTION_CHARS) {
        return apiError(reply, 400, "SUGGESTION_INVALID");
      }
      const project = accessibleProject(db, id, user);
      if (!project || !canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
      const target = db.prepare("SELECT file_path FROM comments WHERE id = ?").get(commentId) as { file_path: string };
      if (!currentSource(id, target.file_path).includes(candidate.original)) return apiError(reply, 409, "SUGGESTION_CONFLICT");
      suggestion = { original: candidate.original, replacement: candidate.replacement };
    }
    db.transaction(() => {
      db.prepare(`INSERT INTO comment_replies (id, comment_id, author_id, content, created_at, updated_at,
          suggestion_original, suggestion_replacement, suggestion_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(replyId, commentId, user.id, content, createdAt, createdAt,
          suggestion?.original ?? null, suggestion?.replacement ?? null, suggestion ? "pending" : null);
      createCommentMentions(db, {
        projectId: id, commentId, replyId, authorId: user.id, content, createdAt
      });
    })();
    const created = repliesForComment(db, commentId).find((item) => item.id === replyId);
    collaboration.signalComments(id);
    return reply.code(201).send({ reply: created });
  });

  /** Accept (apply to the source) or reject the edit suggested in a reply. */
  app.post("/api/projects/:id/comments/:commentId/replies/:replyId/suggestion", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId, replyId } = request.params as { id: string; commentId: string; replyId: string };
    const project = accessibleProject(db, id, user);
    if (!project) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    if (!canEdit(project)) return apiError(reply, 403, "PROJECT_EDIT_FORBIDDEN");
    const decision = (request.body as { decision?: unknown } | null)?.decision;
    if (decision !== "accept" && decision !== "reject" && decision !== "undo") return apiError(reply, 400, "REQUEST_INVALID");
    return await projectMutations.runWrite(id, () => {
      const row = db.prepare(`SELECT c.file_path, c.start_offset, reply.suggestion_original, reply.suggestion_replacement,
          reply.suggestion_status
        FROM comment_replies reply JOIN comments c ON c.id = reply.comment_id
        WHERE reply.id = ? AND reply.comment_id = ? AND c.project_id = ?`)
        .get(replyId, commentId, id) as {
          file_path: string; start_offset: number; suggestion_original: string | null;
          suggestion_replacement: string | null; suggestion_status: string | null;
        } | undefined;
      if (!row) return apiError(reply, 404, "REPLY_NOT_FOUND");
      if (row.suggestion_original === null || row.suggestion_replacement === null) return apiError(reply, 400, "SUGGESTION_INVALID");
      if (decision === "undo" ? row.suggestion_status === "pending" : row.suggestion_status !== "pending") {
        return apiError(reply, 409, "SUGGESTION_DECIDED");
      }
      const decidedAt = now();
      // Accepting swaps original -> replacement; undoing an accepted
      // suggestion swaps it back. Both re-anchor the thread to the new text.
      const swap = decision === "accept" ? { from: row.suggestion_original, to: row.suggestion_replacement }
        : decision === "undo" && row.suggestion_status === "accepted" ? { from: row.suggestion_replacement, to: row.suggestion_original }
          : null;
      if (swap) {
        const source = currentSource(id, row.file_path);
        const from = locateSuggestion(source, swap.from, row.start_offset);
        if (from < 0) return apiError(reply, 409, "SUGGESTION_CONFLICT");
        const applied = collaboration.applySourceReplacement(id, row.file_path, from, swap.from, swap.to, user.id);
        if (applied === false) return apiError(reply, 409, "SUGGESTION_CONFLICT");
        const next = source.slice(0, from) + swap.to + source.slice(from + swap.from.length);
        if (applied === null) {
          // No live room: the file on disk is the source of truth.
          const absolute = resolveSourcePath(config, id, row.file_path);
          const temporary = `${absolute}.suggestion-${randomUUID()}.tmp`;
          fs.writeFileSync(temporary, next, { encoding: "utf8", mode: 0o600 });
          fs.renameSync(temporary, absolute);
          reanchorFileComments(db, id, row.file_path, source, next);
        }
        if (swap.to.length > 0) {
          const anchor = createSourceAnchor(next, from, from + swap.to.length);
          db.prepare(`UPDATE comments SET selected_text = ?, start_offset = ?, end_offset = ?, context_before = ?,
              context_after = ?, orphaned = 0, start_line = ?, end_line = ? WHERE id = ?`)
            .run(anchor.selectedText, anchor.startOffset, anchor.endOffset, anchor.contextBefore, anchor.contextAfter,
              offsetToLine(next, anchor.startOffset), offsetToLine(next, anchor.endOffset), commentId);
        }
      }
      db.transaction(() => {
        if (decision === "undo") {
          db.prepare(`UPDATE comment_replies SET suggestion_status = 'pending', suggestion_decided_by = NULL,
            suggestion_decided_at = NULL WHERE id = ?`).run(replyId);
          db.prepare("UPDATE comments SET resolved = 0, updated_at = ? WHERE id = ?").run(decidedAt, commentId);
          return;
        }
        db.prepare(`UPDATE comment_replies SET suggestion_status = ?, suggestion_decided_by = ?, suggestion_decided_at = ?
          WHERE id = ?`).run(decision === "accept" ? "accepted" : "rejected", user.id, decidedAt, replyId);
        // An accepted suggestion settles the thread once nothing else is pending.
        if (decision === "accept") {
          const pending = db.prepare(`SELECT COUNT(*) AS count FROM comment_replies
            WHERE comment_id = ? AND suggestion_status = 'pending'`).get(commentId) as { count: number };
          if (pending.count === 0) {
            db.prepare("UPDATE comments SET resolved = 1, updated_at = ? WHERE id = ?").run(decidedAt, commentId);
            markCommentMentionsResolved(db, commentId, decidedAt);
          }
        }
      })();
      collaboration.signalComments(id);
      return { ok: true, comments: commentsForFile(db, config, id, row.file_path) };
    }, { preflight: () => {
      const current = accessibleProject(db, id, user);
      if (!current || !canEdit(current)) throw httpError(403, "PROJECT_EDIT_FORBIDDEN");
    } });
  });

  app.patch("/api/projects/:id/comments/:commentId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId } = request.params as { id: string; commentId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const comment = db.prepare("SELECT author_id, resolved, content FROM comments WHERE id = ? AND project_id = ?")
      .get(commentId, id) as { author_id: string | null; resolved: number; content: string } | undefined;
    if (!comment) return apiError(reply, 404, "COMMENT_NOT_FOUND");
    const body = request.body as { resolved?: unknown; content?: unknown };
    const changedAt = now();
    let changed = false;
    const content = typeof body.content === "string" ? text(body.content, 5000) : null;
    if (typeof body.content === "string") {
      if (comment.author_id !== user.id) return apiError(reply, 403, "COMMENT_EDIT_FORBIDDEN");
      changed = true;
    }
    if (typeof body.resolved === "boolean") {
      changed = true;
    }
    if (!changed) return apiError(reply, 400, "COMMENT_UPDATE_EMPTY");
    db.transaction(() => {
      if (content !== null) {
        db.prepare("UPDATE comments SET content = ?, updated_at = ?, edited_at = ? WHERE id = ?")
          .run(content, changedAt, changedAt, commentId);
        createCommentMentions(db, {
          projectId: id, commentId, authorId: user.id, content, previousContent: comment.content, createdAt: changedAt
        });
      }
      if (typeof body.resolved === "boolean") {
        db.prepare("UPDATE comments SET resolved = ?, updated_at = ? WHERE id = ?")
          .run(body.resolved ? 1 : 0, changedAt, commentId);
        if (body.resolved && !comment.resolved) markCommentMentionsResolved(db, commentId, changedAt);
      }
    })();
    collaboration.signalComments(id);
    return { ok: true };
  });

  app.delete("/api/projects/:id/comments/:commentId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId } = request.params as { id: string; commentId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const comment = db.prepare("SELECT author_id FROM comments WHERE id = ? AND project_id = ?")
      .get(commentId, id) as { author_id: string | null } | undefined;
    if (!comment) return apiError(reply, 404, "COMMENT_NOT_FOUND");
    if (comment.author_id !== user.id) return apiError(reply, 403, "COMMENT_DELETE_FORBIDDEN");
    db.prepare("DELETE FROM comments WHERE id = ?").run(commentId);
    collaboration.signalComments(id);
    return { ok: true };
  });

  app.patch("/api/projects/:id/comments/:commentId/replies/:replyId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId, replyId } = request.params as { id: string; commentId: string; replyId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const commentReply = db.prepare(`SELECT reply.author_id, reply.content FROM comment_replies reply
      JOIN comments comment ON comment.id = reply.comment_id
      WHERE reply.id = ? AND reply.comment_id = ? AND comment.project_id = ?`)
      .get(replyId, commentId, id) as { author_id: string | null; content: string } | undefined;
    if (!commentReply) return apiError(reply, 404, "REPLY_NOT_FOUND");
    if (commentReply.author_id !== user.id) return apiError(reply, 403, "REPLY_EDIT_FORBIDDEN");
    const body = request.body as { content?: unknown };
    const changedAt = now();
    const content = text(body.content, 5000);
    db.transaction(() => {
      db.prepare("UPDATE comment_replies SET content = ?, updated_at = ?, edited_at = ? WHERE id = ?")
        .run(content, changedAt, changedAt, replyId);
      createCommentMentions(db, {
        projectId: id, commentId, replyId, authorId: user.id, content, previousContent: commentReply.content, createdAt: changedAt
      });
    })();
    const updated = repliesForComment(db, commentId).find((item) => item.id === replyId);
    collaboration.signalComments(id);
    return { reply: updated };
  });

  app.delete("/api/projects/:id/comments/:commentId/replies/:replyId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, commentId, replyId } = request.params as { id: string; commentId: string; replyId: string };
    if (!accessibleProject(db, id, user)) return apiError(reply, 404, "PROJECT_NOT_FOUND");
    const commentReply = db.prepare(`SELECT reply.author_id FROM comment_replies reply
      JOIN comments comment ON comment.id = reply.comment_id
      WHERE reply.id = ? AND reply.comment_id = ? AND comment.project_id = ?`)
      .get(replyId, commentId, id) as { author_id: string | null } | undefined;
    if (!commentReply) return apiError(reply, 404, "REPLY_NOT_FOUND");
    if (commentReply.author_id !== user.id) return apiError(reply, 403, "REPLY_DELETE_FORBIDDEN");
    db.prepare("DELETE FROM comment_replies WHERE id = ?").run(replyId);
    collaboration.signalComments(id);
    return { ok: true };
  });
}
