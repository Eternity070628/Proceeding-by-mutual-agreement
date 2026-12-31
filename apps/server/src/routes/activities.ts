import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createInitialPlanSnapshot,
  createPlanCommit,
  deriveBudgetSummary,
  type Activity,
  type ActivityListItem,
  type ActivityOverview,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireActivityMember, requireActivityOwner, requireAuth } from '../auth/guards';
import { queryAll, queryOne, runInTransaction } from '../db/database';
import { computeNegotiationSummary, loadLatestGroupIntake } from '../db/consensusQueries';
import {
  computeTodoSummary,
  extractInviteCode,
  findPlanCommit,
  generateId,
  generateInviteCode,
  incrementActivityEventSeq,
  listActivityMembers,
  mapRowToActivity,
  mapRowToPendingProposal,
  type PendingProposalRow,
  readPlanCommit,
  mapRowToTodoItem,
  type ActivityRow,
  type PlanCommitRow,
  type TodoRow,
} from '../db/helpers';
import { activityCategorySchema } from '../db/schemas';
import { AppError, sendOk } from '../errors';

const createActivityBodySchema = z.object({
  title: z.string().trim().min(1, '请输入活动名称').max(80),
  category: activityCategorySchema,
  dateLabel: z.string().trim().min(1, '请输入活动日期').max(40),
  city: z.string().trim().min(1, '请输入活动城市').max(40),
  budgetCap: z.number().min(0, '人均预算上限不能为负数'),
  goalText: z.string().trim().max(300).optional(),
});

const inviteFriendBodySchema = z.object({
  friendUserId: z.string().trim().min(1, '请选择要邀请的好友'),
});

const joinActivityBodySchema = z.object({
  inviteCode: z.string().trim().min(1, '请输入有效的邀请码或邀请链接'),
});

function allocateUniqueInviteCode(ctx: ServerContext): string {
  for (let i = 0; i < 8; i += 1) {
    const code = generateInviteCode();
    const hit = ctx.db
      .prepare('SELECT id FROM activities WHERE invite_code = ?')
      .get(code) as { id: string } | undefined;
    if (!hit) {
      return code;
    }
  }
  return `ATG-${generateId('inv').slice(-6).toUpperCase()}`;
}

function addActivityMember(ctx: ServerContext, activityId: string, userId: string, actorId: string) {
  const now = new Date().toISOString();
  const result = runInTransaction(ctx.db, () => {
    ctx.db.prepare(
      `INSERT INTO activity_members (activity_id, user_id, role, confirmed, constraints_json, joined_at)
       VALUES (?, ?, 'member', 0, NULL, ?)`,
    ).run(activityId, userId, now);

    const members = listActivityMembers(ctx.db, activityId);
    const member = members.find((m) => m.userId === userId)!;
    const seq = incrementActivityEventSeq(ctx.db, activityId);
    const requiredIds = JSON.stringify(members.map((m) => m.userId));
    const updated = ctx.db.prepare(
      `UPDATE group_intakes SET required_member_ids_json = ?, updated_at = ?
       WHERE status = 'active' AND id = (
         SELECT id FROM group_intakes WHERE activity_id = ?
         ORDER BY created_at DESC, rowid DESC LIMIT 1
       )`,
    ).run(requiredIds, now, activityId);
    const intake = updated.changes ? {
      groupIntake: loadLatestGroupIntake(ctx.db, activityId)!,
      seq: incrementActivityEventSeq(ctx.db, activityId),
    } : null;
    const proposals = queryAll<PendingProposalRow>(
      ctx.db,
      `UPDATE pending_proposals SET required_member_ids_json = ?, updated_at = ?
       WHERE activity_id = ? AND status = 'pending' RETURNING *`,
      requiredIds,
      now,
      activityId,
    ).map((row) => ({
      proposal: mapRowToPendingProposal(row),
      seq: incrementActivityEventSeq(ctx.db, activityId),
    }));
    return { member, seq, intake, proposals };
  });

  ctx.hub.broadcast(activityId, result.seq, 'group.member.joined', actorId, { member: result.member });
  if (result.intake) {
    ctx.hub.broadcast(activityId, result.intake.seq, 'group.intake.updated', actorId, {
      groupIntake: result.intake.groupIntake,
    });
  }
  for (const { seq, proposal } of result.proposals) {
    ctx.hub.broadcast(activityId, seq, 'consensus.proposal.updated', actorId, { proposal });
  }
  return result.member;
}

function readActiveVersion(ctx: ServerContext, activity: Activity) {
  const { activeCommitId: commitId, id: activityId } = activity;
  if (commitId === null) return undefined;
  const row = findPlanCommit(ctx.db, activityId, commitId);
  if (row) return readPlanCommit(row);
  return {
    commit: null,
    commitError: { activityId, commitId, reason: '找不到当前版本快照' },
  };
}

export function registerActivityRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/activities', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);

    const activityRows = queryAll<ActivityRow>(
      ctx.db,
      `SELECT a.*
       FROM activities a
       JOIN activity_members m ON m.activity_id = a.id
       WHERE m.user_id = ?
       ORDER BY a.created_at DESC`,
      authUser.id,
    );

    const items: ActivityListItem[] = activityRows.map((row) => {
      const activity = mapRowToActivity(row);
      const members = listActivityMembers(ctx.db, activity.id);

      const result = readActiveVersion(ctx, activity);
      const snapshot = result ? result.commit?.snapshot : createInitialPlanSnapshot({
        title: activity.title,
        dateLabel: activity.dateLabel,
        memberCount: members.length || 1,
        budgetCap: activity.budgetCap,
      });

      const todoCountRow = ctx.db
        .prepare('SELECT COUNT(*) AS cnt FROM todos WHERE activity_id = ? AND done = 0')
        .get(activity.id) as { cnt?: number };

      return {
        activity: snapshot ? { ...activity, budgetCap: snapshot.budgetCap } : activity,
        memberCount: members.length,
        confirmedCount: members.filter((m) => m.confirmed).length,
        budgetSummary: snapshot ? deriveBudgetSummary(snapshot) : null,
        commitError: result?.commitError,
        pendingTodoCount: Number(todoCountRow?.cnt ?? 0),
        activeVersionLabel: result?.commit?.versionLabel ?? null,
        activeShortHash: result?.commit?.shortHash ?? null,
      };
    });

    return sendOk(reply, { activities: items });
  });

  app.post('/api/v1/activities', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const body = createActivityBodySchema.parse(request.body);
    const nowIso = new Date().toISOString();

    const created = runInTransaction(ctx.db, () => {
      const activityId = generateId('act');
      const commitId = generateId('cmt');
      const inviteCode = allocateUniqueInviteCode(ctx);

      const initialSnapshot = createInitialPlanSnapshot({
        title: body.title,
        dateLabel: body.dateLabel,
        memberCount: 1,
        budgetCap: body.budgetCap,
        goalText: body.goalText,
      });

      const initialCommit = createPlanCommit({
        id: commitId,
        versionLabel: 'v1',
        parentId: null,
        branchName: 'main',
        authorId: authUser.id,
        authorName: authUser.nickname,
        createdAt: nowIso,
        message: '创建活动并初始化方案骨架',
        previousSnapshot: null,
        snapshot: initialSnapshot,
        provenance: {
          source: 'user',
          updatedAt: nowIso,
          note: '由活动发起人创建初始方案骨架',
        },
      });

      ctx.db
        .prepare(
          `INSERT INTO activities (
            id, title, category, date_label, city, budget_cap, invite_code,
            owner_id, active_branch, active_commit_id, latest_main_commit_id, event_seq, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'main', ?, ?, 1, ?)`,
        )
        .run(
          activityId,
          body.title,
          body.category,
          body.dateLabel,
          body.city,
          body.budgetCap,
          inviteCode,
          authUser.id,
          commitId,
          commitId,
          nowIso,
        );

      ctx.db
        .prepare(
          `INSERT INTO activity_members (activity_id, user_id, role, confirmed, constraints_json, joined_at)
           VALUES (?, ?, 'owner', 1, NULL, ?)`,
        )
        .run(activityId, authUser.id, nowIso);

      ctx.db
        .prepare(
          `INSERT INTO plan_commits (
            id, activity_id, version_label, short_hash, parent_id, branch_name,
            author_id, author_name, message, diff_json, snapshot_json, provenance_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          initialCommit.id,
          activityId,
          initialCommit.versionLabel,
          initialCommit.shortHash,
          initialCommit.parentId,
          initialCommit.branchName,
          initialCommit.authorId,
          initialCommit.authorName,
          initialCommit.message,
          JSON.stringify(initialCommit.diffLines),
          JSON.stringify(initialCommit.snapshot),
          JSON.stringify(initialCommit.provenance),
          initialCommit.createdAt,
        );

      const activityRow = queryOne<ActivityRow>(
        ctx.db,
        'SELECT * FROM activities WHERE id = ?',
        activityId,
      )!;

      return {
        activity: mapRowToActivity(activityRow),
        initialCommit,
      };
    });

    return sendOk(reply, created, created.initialCommit.provenance, 201);
  });

  app.get('/api/v1/activities/:id/overview', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    let result = readActiveVersion(ctx, activity);
    if (!result) {
      const latest = queryOne<PlanCommitRow>(
        ctx.db, 'SELECT * FROM plan_commits WHERE activity_id = ? ORDER BY created_at DESC LIMIT 1',
        activity.id,
      );
      if (!latest) throw new AppError(404, 'RESOURCE_NOT_FOUND', '活动尚无有效方案版本快照');
      result = readPlanCommit(latest);
    }

    const { commit: activeCommit, commitError } = result;
    const members = listActivityMembers(ctx.db, activity.id);

    const todoRows = queryAll<TodoRow>(
      ctx.db,
      'SELECT * FROM todos WHERE activity_id = ? ORDER BY done ASC, created_at DESC',
      activity.id,
    );
    const todoSummary = computeTodoSummary(todoRows.map(mapRowToTodoItem));
    const negotiationSummary = computeNegotiationSummary(ctx.db, activity.id);

    const overview: ActivityOverview = {
      activity: activeCommit ? { ...activity, budgetCap: activeCommit.snapshot.budgetCap } : activity,
      activeCommit,
      budgetSummary: activeCommit ? deriveBudgetSummary(activeCommit.snapshot) : null,
      commitError,
      members,
      weather: null,
      todoSummary,
      negotiationSummary,
      eventSeq: activity.eventSeq,
    };

    return sendOk(reply, overview, activeCommit?.provenance);
  });

  app.delete('/api/v1/activities/:id', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const activity = requireActivityOwner(ctx.db, params.id, authUser.id);

    runInTransaction(ctx.db, () => {
      ctx.db.prepare('DELETE FROM activities WHERE id = ?').run(activity.id);
    });

    ctx.hub.broadcast(activity.id, activity.eventSeq + 1, 'activity.deleted', authUser.id, {});
    ctx.hub.closeDeletedRoom(activity.id);
    return sendOk(reply, { deletedId: activity.id });
  });

  app.post('/api/v1/activities/:id/invite-friend', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = inviteFriendBodySchema.parse(request.body);
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const [uA, uB] =
      authUser.id < body.friendUserId
        ? [authUser.id, body.friendUserId]
        : [body.friendUserId, authUser.id];

    const friendship = ctx.db
      .prepare('SELECT id FROM friendships WHERE user_a_id = ? AND user_b_id = ?')
      .get(uA, uB) as { id: string } | undefined;

    if (!friendship) {
      throw new AppError(403, 'ACTIVITY_FORBIDDEN', '只能直接邀请已互为好友的联系人入群');
    }

    const existingMember = ctx.db
      .prepare('SELECT user_id FROM activity_members WHERE activity_id = ? AND user_id = ?')
      .get(activity.id, body.friendUserId) as { user_id: string } | undefined;

    if (existingMember) {
      const members = listActivityMembers(ctx.db, activity.id);
      const member = members.find((m) => m.userId === body.friendUserId)!;
      return sendOk(reply, { member });
    }

    const member = addActivityMember(ctx, activity.id, body.friendUserId, authUser.id);
    return sendOk(reply, { member }, undefined, 201);
  });

  app.post('/api/v1/activities/join', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const body = joinActivityBodySchema.parse(request.body);
    const normalizedCode = extractInviteCode(body.inviteCode);

    if (!normalizedCode) {
      throw new AppError(400, 'VALIDATION_ERROR', '邀请码格式无效，请检查后重试', {
        field: 'inviteCode',
      });
    }

    const activityRow = ctx.db
      .prepare('SELECT * FROM activities WHERE UPPER(invite_code) = ?')
      .get(normalizedCode) as ActivityRow | undefined;

    if (!activityRow) {
      throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应邀请码的活动，请向发起人确认');
    }

    const existing = ctx.db
      .prepare('SELECT user_id FROM activity_members WHERE activity_id = ? AND user_id = ?')
      .get(activityRow.id, authUser.id) as { user_id: string } | undefined;

    if (existing) {
      const members = listActivityMembers(ctx.db, activityRow.id);
      const member = members.find((m) => m.userId === authUser.id)!;
      return sendOk(reply, { activity: mapRowToActivity(activityRow), member });
    }

    const member = addActivityMember(ctx, activityRow.id, authUser.id, authUser.id);
    const { activity } = requireActivityMember(ctx.db, activityRow.id, authUser.id);
    return sendOk(reply, { activity, member }, undefined, 201);
  });
}
