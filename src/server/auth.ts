import type { FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseConnection, UserRow } from "./db.js";
import { apiError } from "./http.js";
import { digestToken } from "./security.js";

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "user";
  disabled: boolean;
  mustChangePassword: boolean;
  canCreateProjects: boolean;
  isAnonymous: boolean;
  createdAt: string;
}

export function publicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    disabled: Boolean(user.disabled),
    mustChangePassword: Boolean(user.must_change_password),
    canCreateProjects: Boolean(user.can_create_projects) || user.role === "admin",
    isAnonymous: Boolean(user.is_guest),
    createdAt: user.created_at
  };
}

const requestUserCache = new WeakMap<FastifyRequest, UserRow | null>();

export function clearCurrentUserCache(request: FastifyRequest): void {
  requestUserCache.delete(request);
}

export function userForSessionToken(db: DatabaseConnection, token: string | undefined): UserRow | null {
  if (!token) return null;
  const row = db.prepare(`
    SELECT u.* FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > ? AND u.disabled = 0
  `).get(digestToken(token), new Date().toISOString()) as UserRow | undefined;
  return row ?? null;
}

export function currentUser(request: FastifyRequest, db: DatabaseConnection): UserRow | null {
  if (requestUserCache.has(request)) {
    return requestUserCache.get(request) ?? null;
  }
  // A share session is isolated from the normal account session so opening a
  // public link never logs an already signed-in user out of their account.
  const user = userForSessionToken(db, request.cookies.texlite_share_session)
    ?? userForSessionToken(db, request.cookies.texlite_session);
  if (!user) {
    requestUserCache.set(request, null);
    return null;
  }
  requestUserCache.set(request, user);
  return user;
}

export function requireUser(
  request: FastifyRequest,
  reply: FastifyReply,
  db: DatabaseConnection
): UserRow | null {
  const user = currentUser(request, db);
  if (!user) {
    void apiError(reply, 401, "AUTH_REQUIRED");
    return null;
  }
  return user;
}

export function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  db: DatabaseConnection
): UserRow | null {
  const user = requireUser(request, reply, db);
  if (!user) return null;
  if (user.role !== "admin") {
    void apiError(reply, 403, "ADMIN_REQUIRED");
    return null;
  }
  return user;
}
