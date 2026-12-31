import type { FastifyInstance } from 'fastify';
import type {
  CommitReadError,
  Friendship,
  PlanCommit,
  PrivacyExportArchive,
  TodoItem,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireAuth } from '../auth/guards';
import { queryAll, queryOne } from '../db/database';
import {
  mapRowToActivity,
  readPlanCommit,
  mapRowToTodoItem,
  mapRowToUserProfile,
  type ActivityRow,
  type PlanCommitRow,
  type TodoRow,
  type UserRow,
} from '../db/helpers';
import { sendOk } from '../errors';

export function registerPrivacyRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/privacy/export', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);

    const userRow = queryOne<UserRow>(ctx.db, 'SELECT * FROM users WHERE id = ?', authUser.id)!;
    const user = mapRowToUserProfile(userRow);

    const friendRows = ctx.db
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

    const friends: Friendship[] = friendRows.map((row) => ({
      id: row.id,
      friend: {
        id: row.friend_id,
        nickname: row.nickname,
        avatarColor: row.avatar_color,
        bio: row.bio,
      },
      createdAt: row.created_at,
    }));

    const activityRows = queryAll<ActivityRow>(
      ctx.db,
      `SELECT a.*
       FROM activities a
       JOIN activity_members m ON m.activity_id = a.id
       WHERE m.user_id = ?
       ORDER BY a.created_at DESC`,
      authUser.id,
    );

    const activities = activityRows.map(mapRowToActivity);
    const activityIds = activities.map((a) => a.id);

    const commits: PlanCommit[] = [];
    const commitErrors: CommitReadError[] = [];
    let todos: TodoItem[] = [];

    if (activityIds.length > 0) {
      const placeholders = activityIds.map(() => '?').join(', ');
      const commitRows = queryAll<PlanCommitRow>(
        ctx.db,
        `SELECT * FROM plan_commits
         WHERE activity_id IN (${placeholders})
         ORDER BY created_at ASC`,
        ...activityIds,
      );
      for (const row of commitRows) {
        const result = readPlanCommit(row);
        if (result.commit) commits.push(result.commit);
        else commitErrors.push(result.commitError);
      }

      const todoRows = queryAll<TodoRow>(
        ctx.db,
        `SELECT * FROM todos
         WHERE activity_id IN (${placeholders})
         ORDER BY created_at ASC`,
        ...activityIds,
      );
      todos = todoRows.map(mapRowToTodoItem);
    }

    const archive: PrivacyExportArchive = {
      exportedAt: new Date().toISOString(),
      user,
      friends,
      activities,
      commits,
      ...(commitErrors.length ? { commitErrors } : {}),
      todos,
    };

    return sendOk(reply, archive);
  });
}
