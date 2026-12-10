import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  FriendRequest,
  Friendship,
  FriendsOverview,
  PublicUserSummary,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireAuth } from '../auth/guards';
import { queryAll, queryOne, runInTransaction } from '../db/database';
import { generateId, mapRowToPublicUser, type UserRow } from '../db/helpers';
import { AppError, sendOk } from '../errors';

const createFriendRequestSchema = z.object({
  targetUserId: z.string().trim().min(1, '请选择要添加的好友'),
  greeting: z.string().trim().max(120).optional(),
});

const respondFriendRequestSchema = z.object({
  action: z.enum(['accept', 'decline']),
});

function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

function loadPublicUserMap(
  ctx: ServerContext,
  userIds: readonly string[],
): Map<string, PublicUserSummary> {
  const unique = [...new Set(userIds)];
  const map = new Map<string, PublicUserSummary>();
  if (unique.length === 0) {
    return map;
  }
  const placeholders = unique.map(() => '?').join(', ');
  const rows = ctx.db
    .prepare(`SELECT id, nickname, avatar_color, bio FROM users WHERE id IN (${placeholders})`)
    .all(...unique) as Array<Pick<UserRow, 'id' | 'nickname' | 'avatar_color' | 'bio'>>;

  for (const row of rows) {
    map.set(row.id, mapRowToPublicUser(row));
  }
  return map;
}

interface FriendRequestRow {
  id: string;
  from_user_id: string;
  to_user_id: string;
  greeting: string;
  status: string;
  created_at: string;
  updated_at: string;
}

function hydrateFriendRequests(
  ctx: ServerContext,
  rows: readonly FriendRequestRow[],
): FriendRequest[] {
  const ids: string[] = [];
  for (const r of rows) {
    ids.push(r.from_user_id, r.to_user_id);
  }
  const userMap = loadPublicUserMap(ctx, ids);
  const fallbackUser = (id: string): PublicUserSummary => ({
    id,
    nickname: '已注销用户',
    avatarColor: '#94A3B8',
    bio: '',
  });

  return rows.map((row) => ({
    id: row.id,
    fromUserId: row.from_user_id,
    toUserId: row.to_user_id,
    fromUser: userMap.get(row.from_user_id) ?? fallbackUser(row.from_user_id),
    toUser: userMap.get(row.to_user_id) ?? fallbackUser(row.to_user_id),
    greeting: row.greeting,
    status:
      row.status === 'accepted' || row.status === 'declined' ? row.status : 'pending',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function registerFriendsRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/friends', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);

    const friendshipRows = ctx.db
      .prepare(
        `SELECT f.id, f.created_at,
                u.id AS friend_id, u.nickname, u.avatar_color, u.bio
         FROM friendships f
         JOIN users u ON u.id = CASE WHEN f.user_a_id = ? THEN f.user_b_id ELSE f.user_a_id END
         WHERE f.user_a_id = ? OR f.user_b_id = ?
         ORDER BY f.created_at DESC`,
      )
      .all(authUser.id, authUser.id, authUser.id) as Array<{
        id: string;
        created_at: string;
        friend_id: string;
        nickname: string;
        avatar_color: string;
        bio: string;
      }>;

    const friends: Friendship[] = friendshipRows.map((row) => ({
      id: row.id,
      friend: {
        id: row.friend_id,
        nickname: row.nickname,
        avatarColor: row.avatar_color,
        bio: row.bio,
      },
      createdAt: row.created_at,
    }));

    const incomingRows = queryAll<FriendRequestRow>(
      ctx.db,
      `SELECT * FROM friend_requests
       WHERE to_user_id = ? AND status = 'pending'
       ORDER BY created_at DESC`,
      authUser.id,
    );

    const outgoingRows = queryAll<FriendRequestRow>(
      ctx.db,
      `SELECT * FROM friend_requests
       WHERE from_user_id = ? AND status = 'pending'
       ORDER BY created_at DESC`,
      authUser.id,
    );

    const payload: FriendsOverview = {
      friends,
      incomingRequests: hydrateFriendRequests(ctx, incomingRows),
      outgoingRequests: hydrateFriendRequests(ctx, outgoingRows),
    };
    return sendOk(reply, payload);
  });

  app.get('/api/v1/friends/search', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const query = (request.query ?? {}) as Record<string, unknown>;
    const rawQ = typeof query.q === 'string' ? query.q.trim() : '';

    if (!rawQ) {
      return sendOk(reply, { users: [] as PublicUserSummary[] });
    }

    const pattern = `%${rawQ}%`;
    const rows = ctx.db
      .prepare(
        `SELECT id, nickname, avatar_color, bio
         FROM users
         WHERE id != ?
           AND (nickname LIKE ? OR phone LIKE ? OR email LIKE ?)
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .all(authUser.id, pattern, pattern, pattern) as Array<
        Pick<UserRow, 'id' | 'nickname' | 'avatar_color' | 'bio'>
      >;

    return sendOk(reply, { users: rows.map(mapRowToPublicUser) });
  });

  app.post('/api/v1/friends/requests', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const body = createFriendRequestSchema.parse(request.body);

    if (body.targetUserId === authUser.id) {
      throw new AppError(400, 'VALIDATION_ERROR', '不能向自己发送好友申请', {
        field: 'targetUserId',
      });
    }

    const target = ctx.db
      .prepare('SELECT id FROM users WHERE id = ?')
      .get(body.targetUserId) as { id: string } | undefined;

    if (!target) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到目标用户');
    }

    const [userA, userB] = canonicalPair(authUser.id, body.targetUserId);
    const existingFriend = ctx.db
      .prepare('SELECT id FROM friendships WHERE user_a_id = ? AND user_b_id = ?')
      .get(userA, userB) as { id: string } | undefined;

    if (existingFriend) {
      throw new AppError(409, 'FRIEND_REQUEST_CONFLICT', '对方已经是你的好友');
    }

    const existingPending = ctx.db
      .prepare(
        `SELECT id FROM friend_requests
         WHERE status = 'pending'
           AND ((from_user_id = ? AND to_user_id = ?) OR (from_user_id = ? AND to_user_id = ?))`,
      )
      .get(authUser.id, body.targetUserId, body.targetUserId, authUser.id) as
      | { id: string }
      | undefined;

    if (existingPending) {
      throw new AppError(409, 'FRIEND_REQUEST_CONFLICT', '双方已存在待处理的好友申请');
    }

    const reqId = generateId('freq');
    const nowIso = new Date().toISOString();
    ctx.db
      .prepare(
        `INSERT INTO friend_requests (id, from_user_id, to_user_id, greeting, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(reqId, authUser.id, body.targetUserId, body.greeting ?? '', nowIso, nowIso);

    const createdRow = queryOne<FriendRequestRow>(
      ctx.db,
      'SELECT * FROM friend_requests WHERE id = ?',
      reqId,
    )!;

    const hydrated = hydrateFriendRequests(ctx, [createdRow])[0]!;
    return sendOk(reply, { request: hydrated }, undefined, 201);
  });

  app.post('/api/v1/friends/requests/:id/respond', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = respondFriendRequestSchema.parse(request.body);

    const existing = ctx.db
      .prepare('SELECT * FROM friend_requests WHERE id = ?')
      .get(params.id) as FriendRequestRow | undefined;

    if (!existing) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的好友申请');
    }

    if (existing.to_user_id !== authUser.id) {
      throw new AppError(403, 'ACTIVITY_FORBIDDEN', '只能处理发送给自己的好友申请');
    }

    if (existing.status !== 'pending') {
      throw new AppError(409, 'FRIEND_REQUEST_CONFLICT', '该好友申请已处理');
    }

    const nowIso = new Date().toISOString();
    const nextStatus = body.action === 'accept' ? 'accepted' : 'declined';

    const result = runInTransaction(ctx.db, () => {
      ctx.db
        .prepare('UPDATE friend_requests SET status = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, nowIso, existing.id);

      let friendship: Friendship | undefined;
      if (body.action === 'accept') {
        const [userA, userB] = canonicalPair(existing.from_user_id, existing.to_user_id);
        const existingPair = ctx.db
          .prepare('SELECT id, created_at FROM friendships WHERE user_a_id = ? AND user_b_id = ?')
          .get(userA, userB) as { id: string; created_at: string } | undefined;

        const friendshipId = existingPair?.id ?? generateId('frd');
        const createdAt = existingPair?.created_at ?? nowIso;

        if (!existingPair) {
          ctx.db
            .prepare(
              'INSERT INTO friendships (id, user_a_id, user_b_id, created_at) VALUES (?, ?, ?, ?)',
            )
            .run(friendshipId, userA, userB, createdAt);
        }

        const otherRow = ctx.db
          .prepare('SELECT id, nickname, avatar_color, bio FROM users WHERE id = ?')
          .get(existing.from_user_id) as Pick<
          UserRow,
          'id' | 'nickname' | 'avatar_color' | 'bio'
        >;

        friendship = {
          id: friendshipId,
          friend: mapRowToPublicUser(otherRow),
          createdAt,
        };
      }

      const updatedRow = queryOne<FriendRequestRow>(
        ctx.db,
        'SELECT * FROM friend_requests WHERE id = ?',
        existing.id,
      )!;

      return {
        request: hydrateFriendRequests(ctx, [updatedRow])[0]!,
        friendship,
      };
    });

    return sendOk(reply, result);
  });
}
