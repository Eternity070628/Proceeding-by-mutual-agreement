import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  classifyGroupConflicts,
  createGroupIntakeQuestions,
  validateGroupTimeAnswer,
  validateIntakeAnswer,
  type ConflictDimension,
  type ConflictItem,
  type GroupDimensionAnswer,
  type GroupOverview,
  type IntakeQuestion,
  type VoteGroup,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireActivityMember, requireAuth } from '../auth/guards';
import { runInTransaction } from '../db/database';
import {
  listActivityConflicts,
  listActivityVoteGroups,
  loadLatestGroupIntake,
} from '../db/consensusQueries';
import {
  generateId,
  incrementActivityEventSeq,
  listActivityMembers,
  mapRowToGroupMessage,
  parseJsonWithSchema,
} from '../db/helpers';
import { intakeQuestionSchema, stringArraySchema } from '../db/schemas';
import { AppError, sendOk } from '../errors';

const sendGroupMessageSchema = z.object({
  content: z.string().trim().min(1, '消息内容不能为空').max(2000),
});

const startGroupIntakeSchema = z.object({
  questions: z.array(intakeQuestionSchema.extend({
    key: z.string().trim().min(1),
    options: z.array(z.string().trim().min(1)).min(1),
  })).min(1).max(6).refine(
    (questions) => new Set(questions.map((q) => q.key)).size === questions.length,
    '同一轮问答的题目标识不能重复',
  ).optional(),
});

const answerGroupIntakeSchema = z.object({
  intakeId: z.string({ required_error: '缺少问答轮次，请更新客户端后重试' }).trim().min(1, '缺少问答轮次'),
  questionKey: z.string().trim().min(1, '缺少题目标识'),
  selectedOptions: z.array(z.string()).default([]),
  customText: z.string().optional(),
});

const CONFLICT_DIMENSIONS: readonly ConflictDimension[] = ['time', 'activity', 'food', 'budget'];

function isConflictDimension(dim: string): dim is ConflictDimension {
  return (CONFLICT_DIMENSIONS as readonly string[]).includes(dim);
}

export function registerGroupRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/activities/:id/group', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const members = listActivityMembers(ctx.db, activity.id);
    const msgRows = ctx.db
      .prepare('SELECT * FROM group_messages WHERE activity_id = ? ORDER BY created_at ASC')
      .all(activity.id) as Array<{
        id: string;
        activity_id: string;
        sender_id: string;
        sender_name: string;
        sender_avatar_color: string;
        kind: string;
        content: string;
        metadata_json: string | null;
        created_at: string;
      }>;

    const payload: GroupOverview = {
      eventSeq: activity.eventSeq,
      members,
      messages: msgRows.map(mapRowToGroupMessage),
      groupIntake: loadLatestGroupIntake(ctx.db, activity.id),
      conflicts: listActivityConflicts(ctx.db, activity.id),
    };
    return sendOk(reply, payload);
  });

  app.post('/api/v1/activities/:id/group/messages', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = sendGroupMessageSchema.parse(request.body);
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const nowIso = new Date().toISOString();
    const { message, seq } = runInTransaction(ctx.db, () => {
      const msgId = generateId('msg');
      ctx.db
        .prepare(
          `INSERT INTO group_messages (
            id, activity_id, sender_id, sender_name, sender_avatar_color, kind, content, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, 'user', ?, NULL, ?)`,
        )
        .run(
          msgId,
          activity.id,
          authUser.id,
          authUser.nickname,
          authUser.avatarColor,
          body.content,
          nowIso,
        );

      const nextSeq = incrementActivityEventSeq(ctx.db, activity.id);
      return {
        message: mapRowToGroupMessage({
          id: msgId,
          activity_id: activity.id,
          sender_id: authUser.id,
          sender_name: authUser.nickname,
          sender_avatar_color: authUser.avatarColor,
          kind: 'user',
          content: body.content,
          metadata_json: null,
          created_at: nowIso,
        }),
        seq: nextSeq,
      };
    });

    ctx.hub.broadcast(activity.id, seq, 'group.message.created', authUser.id, { message });
    return sendOk(reply, { message }, undefined, 201);
  });

  app.post('/api/v1/activities/:id/group/intake/start', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = startGroupIntakeSchema.parse(request.body ?? {});
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const nowIso = new Date().toISOString();
    const questions: IntakeQuestion[] =
      body.questions ?? createGroupIntakeQuestions(activity.category);

    const { groupIntake, seq } = runInTransaction(ctx.db, () => {
      const members = listActivityMembers(ctx.db, activity.id);
      const requiredMemberIds = members.map((m) => m.userId);
      const intakeId = generateId('gin');

      ctx.db
        .prepare(
          `INSERT INTO group_intakes (
            id, activity_id, status, questions_json, required_member_ids_json, created_at, updated_at
          ) VALUES (?, ?, 'active', ?, ?, ?, ?)`,
        )
        .run(
          intakeId,
          activity.id,
          JSON.stringify(questions),
          JSON.stringify(requiredMemberIds),
          nowIso,
          nowIso,
        );

      const nextSeq = incrementActivityEventSeq(ctx.db, activity.id);
      const hydrated = loadLatestGroupIntake(ctx.db, activity.id)!;
      return { groupIntake: hydrated, seq: nextSeq };
    });

    ctx.hub.broadcast(activity.id, seq, 'group.intake.updated', authUser.id, { groupIntake });
    return sendOk(reply, { groupIntake, eventSeq: seq }, undefined, 201);
  });

  app.post('/api/v1/activities/:id/group/intake/answer', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = answerGroupIntakeSchema.parse(request.body);
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const normalized = validateIntakeAnswer(body.selectedOptions, body.customText);
    const nowIso = new Date().toISOString();

    const outcome = runInTransaction(ctx.db, () => {
      const intakeRow = ctx.db
        .prepare(
          'SELECT * FROM group_intakes WHERE activity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get(activity.id) as
        | {
            id: string;
            status: string;
            questions_json: string;
            required_member_ids_json: string;
          }
        | undefined;

      if (!intakeRow) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '当前活动尚未发起群内协同问答');
      }
      if (intakeRow.id !== body.intakeId) {
        throw new AppError(409, 'VALIDATION_ERROR', '问答轮次已更新，请刷新后重新作答');
      }
      if (intakeRow.status !== 'active') {
        throw new AppError(409, 'VALIDATION_ERROR', '本轮问答已结束，请发起新一轮问答');
      }

      const questions = parseJsonWithSchema(
        intakeRow.questions_json,
        z.array(intakeQuestionSchema),
        [],
      );
      const targetQuestion = questions.find((q) => q.key === body.questionKey);
      if (!targetQuestion) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的协同问答题目');
      }

      const existingAnswer = ctx.db
        .prepare(
          'SELECT id FROM group_answers WHERE intake_id = ? AND user_id = ? AND question_key = ?',
        )
        .get(intakeRow.id, authUser.id, body.questionKey) as { id: string } | undefined;

      if (existingAnswer) {
        throw new AppError(409, 'VALIDATION_ERROR', '你已提交并锁定该题答案，无法重复修改');
      }

      if (targetQuestion.dimension === 'time') {
        validateGroupTimeAnswer(targetQuestion, normalized);
      } else {
        const options = new Set(targetQuestion.options.map((option) => option.trim()));
        if (normalized.selectedOptions.some((option) => !options.has(option)) ||
            (!targetQuestion.multiSelect && normalized.selectedOptions.length > 1) ||
            (!targetQuestion.allowCustomText && normalized.customText)) {
          throw new AppError(400, 'VALIDATION_ERROR', '答案不符合当前题目的选项或填写要求');
        }
      }

      const requiredIds = parseJsonWithSchema(
        intakeRow.required_member_ids_json,
        stringArraySchema,
        [],
      );
      if (!requiredIds.includes(authUser.id)) {
        requiredIds.push(authUser.id);
        ctx.db
          .prepare('UPDATE group_intakes SET required_member_ids_json = ?, updated_at = ? WHERE id = ?')
          .run(JSON.stringify(requiredIds), nowIso, intakeRow.id);
      }

      ctx.db
        .prepare(
          `INSERT INTO group_answers (
            id, activity_id, intake_id, user_id, question_key, dimension,
            selected_options_json, custom_text, locked, answered_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(
          generateId('gans'),
          activity.id,
          intakeRow.id,
          authUser.id,
          targetQuestion.key,
          targetQuestion.dimension,
          JSON.stringify(normalized.selectedOptions),
          normalized.customText,
          nowIso,
        );

      const intakeSeq = incrementActivityEventSeq(ctx.db, activity.id);
      let groupIntake = loadLatestGroupIntake(ctx.db, activity.id)!;

      const allMembersFinished =
        groupIntake.requiredMemberIds.length > 0 &&
        groupIntake.requiredMemberIds.every((uid) => groupIntake.completedMemberIds.includes(uid));

      let conflicts: ConflictItem[] | undefined;
      let broadcastVoteGroups: VoteGroup[] | undefined;
      let conflictSeq: number | undefined;

      if (allMembersFinished) {
        ctx.db
          .prepare("UPDATE group_intakes SET status = 'completed', updated_at = ? WHERE id = ?")
          .run(nowIso, intakeRow.id);

        const members = listActivityMembers(ctx.db, activity.id);
        const participants = members
          .filter((m) => groupIntake.requiredMemberIds.includes(m.userId))
          .map((m) => ({ userId: m.userId, displayName: m.nickname }));

        const allAnswers: GroupDimensionAnswer[] = [];
        for (const qState of groupIntake.questions) {
          for (const ma of qState.memberAnswers) {
            allAnswers.push({
              userId: ma.userId,
              displayName: ma.displayName,
              dimension: ma.dimension,
              selectedOptions: ma.selectedOptions,
              customText: ma.customText,
            });
          }
        }

        const dimensions = questions
          .map((q) => q.dimension)
          .filter((d): d is ConflictDimension => isConflictDimension(d));
        const uniqueDimensions = [...new Set(dimensions)];

        const classified = classifyGroupConflicts({
          members: participants,
          answers: allAnswers,
          dimensions: uniqueDimensions.length > 0 ? uniqueDimensions : undefined,
        });

        ctx.db.prepare('DELETE FROM vote_groups WHERE activity_id = ?').run(activity.id);
        ctx.db.prepare('DELETE FROM conflicts WHERE activity_id = ?').run(activity.id);

        const seedByDimension = new Map(
          classified.voteGroupSeeds.map((seed) => [seed.conflictDimension, seed]),
        );

        for (const conflict of classified.conflicts) {
          const conflictId = generateId('cnf');
          const seed = seedByDimension.get(conflict.dimension);
          const voteGroupId = seed ? generateId('vg') : null;

          ctx.db
            .prepare(
              `INSERT INTO conflicts (
                id, activity_id, dimension, title, severity, member_positions_json,
                resolution_note, vote_group_id, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              conflictId,
              activity.id,
              conflict.dimension,
              conflict.title,
              conflict.severity,
              JSON.stringify(conflict.memberPositions),
              conflict.resolutionNote,
              voteGroupId,
              nowIso,
            );

          if (seed && voteGroupId) {
            ctx.db
              .prepare(
                `INSERT INTO vote_groups (id, activity_id, conflict_id, title, options_json, created_at)
                 VALUES (?, ?, ?, ?, ?, ?)`,
              )
              .run(
                voteGroupId,
                activity.id,
                conflictId,
                seed.title,
                JSON.stringify(seed.options),
                nowIso,
              );
          }
        }

        groupIntake = loadLatestGroupIntake(ctx.db, activity.id)!;
        conflicts = listActivityConflicts(ctx.db, activity.id);
        broadcastVoteGroups = listActivityVoteGroups(ctx.db, activity.id);
        conflictSeq = incrementActivityEventSeq(ctx.db, activity.id);
      }

      return {
        groupIntake,
        intakeSeq,
        conflicts,
        broadcastVoteGroups,
        conflictSeq,
      };
    });

    ctx.hub.broadcast(activity.id, outcome.intakeSeq, 'group.intake.updated', authUser.id, {
      groupIntake: outcome.groupIntake,
    });

    if (outcome.conflicts && outcome.broadcastVoteGroups && outcome.conflictSeq !== undefined) {
      ctx.hub.broadcast(
        activity.id,
        outcome.conflictSeq,
        'consensus.conflicts.updated',
        authUser.id,
        {
          conflicts: outcome.conflicts,
          voteGroups: outcome.broadcastVoteGroups,
        },
      );
    }

    return sendOk(reply, {
      eventSeq: outcome.intakeSeq,
      groupIntake: outcome.groupIntake,
      ...(outcome.conflicts ? { conflicts: outcome.conflicts } : {}),
    });
  });
}
