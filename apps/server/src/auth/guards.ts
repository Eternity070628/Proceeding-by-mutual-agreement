import type { DatabaseSync } from 'node:sqlite';
import type { FastifyRequest } from 'fastify';
import type { Activity, ActivityMember } from '@agree-then-go/domain';
import { AppError } from '../errors';
import {
  mapRowToActivity,
  parseJsonWithSchema,
  type ActivityRow,
  type UserRow,
} from '../db/helpers';
import { verifyJwt } from './jwt';
import { z } from 'zod';

export interface AuthenticatedUser {
  id: string;
  nickname: string;
  avatarColor: string;
  phone: string | null;
  email: string | null;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) {
    return null;
  }
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match && match[1] ? match[1].trim() : null;
}

export function authenticateToken(
  db: DatabaseSync,
  jwtSecret: string,
  token: string | null,
): AuthenticatedUser {
  if (!token) {
    throw new AppError(401, 'AUTH_TOKEN_INVALID', '请先登录后再访问该功能');
  }
  const claims = verifyJwt(token, jwtSecret);
  if (!claims) {
    throw new AppError(401, 'AUTH_TOKEN_INVALID', '登录凭证已失效或格式不正确，请重新登录');
  }

  const row = db
    .prepare('SELECT id, nickname, avatar_color, phone, email FROM users WHERE id = ?')
    .get(claims.sub) as
    | Pick<UserRow, 'id' | 'nickname' | 'avatar_color' | 'phone' | 'email'>
    | undefined;

  if (!row) {
    throw new AppError(401, 'AUTH_TOKEN_INVALID', '账号不存在或登录凭证已失效');
  }

  return {
    id: row.id,
    nickname: row.nickname,
    avatarColor: row.avatar_color,
    phone: row.phone,
    email: row.email,
  };
}

export function requireAuth(
  db: DatabaseSync,
  jwtSecret: string,
  request: FastifyRequest,
): AuthenticatedUser {
  const token = extractBearerToken(request.headers.authorization);
  return authenticateToken(db, jwtSecret, token);
}

/**
 * Verifies that the target activity exists and the user belongs to activity_members.
 * Throws 404 RESOURCE_NOT_FOUND or 403 ACTIVITY_FORBIDDEN.
 */
export function requireActivityMember(
  db: DatabaseSync,
  activityId: string,
  userId: string,
): { activity: Activity; member: ActivityMember } {
  const activityRow = db
    .prepare('SELECT * FROM activities WHERE id = ?')
    .get(activityId) as ActivityRow | undefined;

  if (!activityRow) {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的活动');
  }

  const memberRow = db
    .prepare(
      `SELECT m.activity_id, m.user_id, m.role, m.confirmed, m.constraints_json, m.joined_at,
              u.nickname, u.avatar_color
       FROM activity_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.activity_id = ? AND m.user_id = ?`,
    )
    .get(activityId, userId) as
    | {
        activity_id: string;
        user_id: string;
        role: string;
        confirmed: number;
        constraints_json: string | null;
        joined_at: string;
        nickname: string;
        avatar_color: string;
      }
    | undefined;

  if (!memberRow) {
    throw new AppError(403, 'ACTIVITY_FORBIDDEN', '你尚未加入该活动，无权查看或操作');
  }

  return {
    activity: mapRowToActivity(activityRow),
    member: {
      activityId: memberRow.activity_id,
      userId: memberRow.user_id,
      nickname: memberRow.nickname,
      avatarColor: memberRow.avatar_color,
      role: memberRow.role === 'owner' ? 'owner' : 'member',
      confirmed: memberRow.confirmed === 1,
      constraints: parseJsonWithSchema(
        memberRow.constraints_json,
        z.record(z.unknown()).nullable(),
        null,
      ),
      joinedAt: memberRow.joined_at,
    },
  };
}

/**
 * Verifies that the current user is the owner of the specified activity.
 */
export function requireActivityOwner(
  db: DatabaseSync,
  activityId: string,
  userId: string,
): Activity {
  const activityRow = db
    .prepare('SELECT * FROM activities WHERE id = ?')
    .get(activityId) as ActivityRow | undefined;

  if (!activityRow) {
    throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的活动');
  }

  if (activityRow.owner_id !== userId) {
    throw new AppError(403, 'ACTIVITY_FORBIDDEN', '仅活动发起人可执行该敏感操作');
  }

  return mapRowToActivity(activityRow);
}
