import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireUser, userForSessionToken } from "../auth.js";
import type { CollaborationService } from "../collaboration.js";
import type { Config } from "../config.js";
import type { DatabaseConnection, UserRow } from "../db.js";
import { apiError, httpError } from "../http.js";
import { accessibleProject } from "../projects.js";
import { createSessionToken, digestToken, hashPassword } from "../security.js";
import { basePathHref, withBasePath } from "../../shared/basePath.js";

interface ProjectShareRouteContext {
  config: Config;
  db: DatabaseConnection;
  collaboration: CollaborationService;
}

interface ShareLinkRow {
  id: string;
  project_id: string;
  token_hash: string;
  token_ciphertext: string;
  permission: "read" | "edit";
  created_by: string;
  guest_user_id: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface GuestRow extends UserRow {}

const now = (): string => new Date().toISOString();

function shareTokenKey(config: Config): Buffer {
  const target = path.join(config.dataDir, "share-link.key");
  if (!fs.existsSync(target)) {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(target, randomBytes(32), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!fs.existsSync(target)) throw error;
    }
  }
  const key = fs.readFileSync(target);
  if (key.length !== 32) throw httpError(500, "SHARE_LINK_SECRET_ERROR");
  return key;
}

function encryptShareToken(config: Config, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", shareTokenKey(config), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decryptShareToken(config: Config, encoded: string): string {
  const [version, ivText, tagText, encryptedText] = encoded.split(".");
  if (version !== "v1" || !ivText || !tagText || !encryptedText) throw httpError(500, "SHARE_LINK_SECRET_ERROR");
  try {
    const decipher = createDecipheriv("aes-256-gcm", shareTokenKey(config), Buffer.from(ivText, "base64url"));
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedText, "base64url")),
      decipher.final()
    ]).toString("utf8");
  } catch {
    throw httpError(500, "SHARE_LINK_SECRET_ERROR");
  }
}

function shareLinkJson(config: Config, row: ShareLinkRow) {
  return {
    id: row.id,
    permission: row.permission,
    token: decryptShareToken(config, row.token_ciphertext),
    createdAt: row.created_at,
    revokedAt: row.revoked_at
  };
}

function ownerProject(db: DatabaseConnection, projectId: string, user: UserRow) {
  const project = accessibleProject(db, projectId, user);
  return project?.permission === "owner" ? project : null;
}

async function createGuestUser(
  db: DatabaseConnection,
  linkId: string,
  projectId: string,
  permission: "read" | "edit"
): Promise<string> {
  const guestId = randomUUID();
  const passwordHash = await hashPassword(randomBytes(48).toString("base64url"));
  const username = `share-${linkId}`;
  const createdAt = now();
  db.prepare(`INSERT INTO users
    (id, username, display_name, password_hash, role, disabled, must_change_password, can_create_projects, is_guest, created_at)
    VALUES (?, ?, ?, ?, 'user', 0, 0, 0, 1, ?)`)
    .run(guestId, username, "公开分享访客", passwordHash, createdAt);
  db.prepare(`INSERT INTO project_members (project_id, user_id, permission, created_at)
    VALUES (?, ?, ?, ?)`)
    .run(projectId, guestId, permission, createdAt);
  return guestId;
}

function linkGuest(db: DatabaseConnection, row: ShareLinkRow): GuestRow | null {
  if (!row.guest_user_id) return null;
  return (db.prepare("SELECT * FROM users WHERE id = ? AND is_guest = 1 AND disabled = 0")
    .get(row.guest_user_id) as GuestRow | undefined) ?? null;
}

function sessionCookie(reply: FastifyReply, config: Config, request: FastifyRequest, token: string, expires: Date): void {
  const isSecure = request.protocol === "https" || request.headers["x-forwarded-proto"] === "https";
  reply.setCookie("texlite_share_session", token, {
    path: basePathHref(config.basePath),
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure,
    expires
  });
}

/** Register public bearer links and owner-only link management endpoints. */
export function registerProjectShareRoutes(app: FastifyInstance, context: ProjectShareRouteContext): void {
  const { config, db, collaboration } = context;

  app.get("/share/:token", async (request, reply) => {
    const { token } = request.params as { token?: string };
    if (!token || token.length < 32 || token.length > 256) {
      return reply.code(404).type("text/plain; charset=utf-8").send("Share link not found");
    }
    const row = db.prepare(`SELECT * FROM project_share_links
      WHERE token_hash = ? AND revoked_at IS NULL`)
      .get(digestToken(token)) as ShareLinkRow | undefined;
    if (!row || !linkGuest(db, row)) {
      return reply.code(404).type("text/plain; charset=utf-8").send("Share link not found or revoked");
    }

    const guest = linkGuest(db, row)!;
    // Keep an existing account session when that account already has access;
    // otherwise opening a link in the same browser would hide the owner's UI
    // behind the guest session until logout.
    const normalUser = userForSessionToken(db, request.cookies.texlite_session);
    if (normalUser && accessibleProject(db, row.project_id, normalUser)) {
      const previousShareToken = request.cookies.texlite_share_session;
      if (previousShareToken) db.prepare("DELETE FROM sessions WHERE id = ?").run(digestToken(previousShareToken));
      reply.clearCookie("texlite_share_session", { path: basePathHref(config.basePath) });
      reply.header("Cache-Control", "no-store");
      return reply.redirect(withBasePath(config.basePath, `/project/${encodeURIComponent(row.project_id)}`), 302);
    }
    // Repair the membership if an administrator removed the synthetic member
    // directly while leaving the active link in place.
    db.prepare(`INSERT INTO project_members (project_id, user_id, permission, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id, user_id) DO UPDATE SET permission = excluded.permission`)
      .run(row.project_id, guest.id, row.permission, now());

    const session = createSessionToken();
    const expires = new Date(Date.now() + config.sessionDays * 86_400_000);
    db.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .run(session.digest, guest.id, expires.toISOString(), now());
    sessionCookie(reply, config, request, session.token, expires);
    reply.header("Cache-Control", "no-store");
    return reply.redirect(withBasePath(config.basePath, `/project/${encodeURIComponent(row.project_id)}`), 302);
  });

  app.get("/api/projects/:id/share-links", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!ownerProject(db, id, user)) return apiError(reply, 403, "PROJECT_OWNER_ONLY");
    const rows = db.prepare(`SELECT * FROM project_share_links
      WHERE project_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`)
      .all(id) as ShareLinkRow[];
    return { links: rows.map((row) => shareLinkJson(config, row)) };
  });

  app.post("/api/projects/:id/share-links", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (!ownerProject(db, id, user)) return apiError(reply, 403, "PROJECT_OWNER_ONLY");
    const body = (request.body ?? {}) as { permission?: unknown };
    if (body.permission !== "read" && body.permission !== "edit") {
      return apiError(reply, 400, "SHARE_PERMISSION_INVALID");
    }

    const linkId = randomUUID();
    const shareToken = createSessionToken();
    const tokenCiphertext = encryptShareToken(config, shareToken.token);
    const guestId = await createGuestUser(db, linkId, id, body.permission);
    const createdAt = now();
    db.transaction(() => {
      db.prepare(`INSERT INTO project_share_links
        (id, project_id, token_hash, token_ciphertext, permission, created_by, guest_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(linkId, id, shareToken.digest, tokenCiphertext, body.permission, user.id, guestId, createdAt);
    })();
    const link = db.prepare("SELECT * FROM project_share_links WHERE id = ?")
      .get(linkId) as ShareLinkRow;
    return reply.code(201).send({ link: shareLinkJson(config, link) });
  });

  app.delete("/api/projects/:id/share-links/:linkId", async (request, reply) => {
    const user = requireUser(request, reply, db);
    if (!user) return;
    const { id, linkId } = request.params as { id: string; linkId: string };
    if (!ownerProject(db, id, user)) return apiError(reply, 403, "PROJECT_OWNER_ONLY");
    const link = db.prepare(`SELECT * FROM project_share_links
      WHERE id = ? AND project_id = ? AND revoked_at IS NULL`)
      .get(linkId, id) as ShareLinkRow | undefined;
    if (!link) return apiError(reply, 404, "SHARE_LINK_NOT_FOUND");

    db.transaction(() => {
      db.prepare("UPDATE project_share_links SET revoked_at = ? WHERE id = ?").run(now(), linkId);
      if (link.guest_user_id) db.prepare("DELETE FROM users WHERE id = ? AND is_guest = 1").run(link.guest_user_id);
    })();
    if (link.guest_user_id) collaboration.disconnectUser(link.guest_user_id, "Share link revoked");
    return { ok: true };
  });
}
