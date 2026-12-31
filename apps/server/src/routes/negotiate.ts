import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  applyProposalResponse,
  applySnapshotPatch,
  assertProposalMergeable,
  createPlanCommit,
  deriveBudgetSummary,
  type ConsensusOverview,
  type ContingencyStatus,
  type PlanBranchName,
  type PlanCommit,
} from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireActivityMember, requireAuth } from '../auth/guards';
import { queryOne, runInTransaction } from '../db/database';
import {
  hydrateSingleVoteGroup,
  listActivityConflicts,
  listActivityProposals,
  listActivityVoteGroups,
} from '../db/consensusQueries';
import {
  findPlanCommit,
  generateId,
  incrementActivityEventSeq,
  listActivityMembers,
  mapRowToPendingProposal,
  readPlanCommit,
  parseJsonWithSchema,
  type PendingProposalRow,
  type PlanCommitRow,
} from '../db/helpers';
import { planSnapshotPatchSchema, voteOptionDefSchema } from '../db/schemas';
import { AppError, sendOk } from '../errors';

const voteBodySchema = z.object({
  voteGroupId: z.string().trim().min(1, '缺少投票组标识'),
  optionId: z.string().trim().min(1, '请选择投票选项'),
});

const createProposalBodySchema = z.object({
  baseCommitId: z.string().min(1).optional(),
  title: z.string().trim().min(1, '请输入提案标题').max(80),
  summary: z.string().trim().min(1, '请输入提案说明').max(400),
  snapshotPatch: planSnapshotPatchSchema,
});

const respondProposalBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
});

const contingencyBodySchema = z.object({
  enable: z.boolean(),
});

function buildContingencyStatus(
  ctx: ServerContext,
  activityId: string,
  activeBranch: PlanBranchName,
  activeCommit: PlanCommit | null,
): ContingencyStatus {
  const latestPlanB = ctx.db
    .prepare(
      `SELECT id FROM plan_commits
       WHERE activity_id = ? AND branch_name = 'plan-b'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(activityId) as { id: string } | undefined;

  const weatherSummary = activeCommit?.snapshot.weatherSummary ?? '待查询目标日天气';
  const rainAlert = /雨|雷|雪|大风|预警/.test(weatherSummary);

  return {
    activeBranch,
    hasPlanB: Boolean(latestPlanB),
    planBLatestCommitId: latestPlanB?.id ?? null,
    rainAlert,
    weatherSummary,
  };
}

function nextVersionLabelForBranch(
  ctx: ServerContext,
  activityId: string,
  branchName: PlanBranchName,
): string {
  const countRow = ctx.db
    .prepare('SELECT COUNT(*) AS cnt FROM plan_commits WHERE activity_id = ? AND branch_name = ?')
    .get(activityId, branchName) as { cnt?: number };
  const nextIndex = Number(countRow?.cnt ?? 0) + 1;
  return branchName === 'plan-b' ? `plan-b-v${nextIndex}` : `v${nextIndex}`;
}

// A write must never fork, merge or broadcast a synthetic zero-budget snapshot.
function requireReadableCommit(row: PlanCommitRow): PlanCommit {
  const result = readPlanCommit(row);
  if (!result.commit) throw new AppError(409, 'VALIDATION_ERROR', result.commitError.reason);
  return result.commit;
}

export function registerNegotiateRoutes(app: FastifyInstance, ctx: ServerContext): void {
  function proposalBase(activityId: string, commitId: string | null): PlanCommit {
    const row = findPlanCommit(ctx.db, activityId, commitId);
    if (!row) {
      throw new AppError(409, 'PROPOSAL_UNCONFIRMED', '当前活动缺少可供提案使用的基准版本');
    }
    return requireReadableCommit(row);
  }

  app.get('/api/v1/activities/:id/consensus', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const members = listActivityMembers(ctx.db, activity.id);
    const conflicts = listActivityConflicts(ctx.db, activity.id);
    const voteGroups = listActivityVoteGroups(ctx.db, activity.id, authUser.id);
    const pendingProposals = listActivityProposals(ctx.db, activity.id);

    const activeCommitRow = findPlanCommit(ctx.db, activity.id, activity.activeCommitId);
    const activeCommit = activeCommitRow ? readPlanCommit(activeCommitRow).commit : null;

    const payload: ConsensusOverview = {
      eventSeq: activity.eventSeq,
      members,
      conflicts,
      voteGroups,
      pendingProposals,
      contingencyStatus: buildContingencyStatus(
        ctx,
        activity.id,
        activity.activeBranch,
        activeCommit,
      ),
    };
    return sendOk(reply, payload);
  });

  app.post('/api/v1/activities/:id/consensus/vote', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = voteBodySchema.parse(request.body);
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const nowIso = new Date().toISOString();

    const result = runInTransaction(ctx.db, () => {
      const vgRow = ctx.db
        .prepare('SELECT * FROM vote_groups WHERE id = ? AND activity_id = ?')
        .get(body.voteGroupId, activity.id) as
        | {
            id: string;
            activity_id: string;
            conflict_id: string | null;
            title: string;
            options_json: string;
            created_at: string;
          }
        | undefined;

      if (!vgRow) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的互斥投票组');
      }

      const validOptions = parseJsonWithSchema(vgRow.options_json, z.array(voteOptionDefSchema), []);
      if (!validOptions.some((o) => o.id === body.optionId)) {
        throw new AppError(
          400,
          'VOTE_OPTION_INVALID',
          '所选投票项不存在或不属于目标互斥组',
          { field: 'optionId' },
        );
      }

      const existingBallot = ctx.db
        .prepare('SELECT id, option_id FROM vote_ballots WHERE vote_group_id = ? AND user_id = ?')
        .get(vgRow.id, authUser.id) as { id: string; option_id: string } | undefined;

      if (!existingBallot) {
        ctx.db
          .prepare(
            `INSERT INTO vote_ballots (id, vote_group_id, user_id, option_id, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(generateId('bal'), vgRow.id, authUser.id, body.optionId, nowIso);
      } else if (existingBallot.option_id === body.optionId) {
        ctx.db.prepare('DELETE FROM vote_ballots WHERE id = ?').run(existingBallot.id);
      } else {
        ctx.db
          .prepare('UPDATE vote_ballots SET option_id = ?, updated_at = ? WHERE id = ?')
          .run(body.optionId, nowIso, existingBallot.id);
      }

      const seq = incrementActivityEventSeq(ctx.db, activity.id);
      const viewerVoteGroup = hydrateSingleVoteGroup(ctx.db, vgRow, authUser.id);
      const broadcastVoteGroup = hydrateSingleVoteGroup(ctx.db, vgRow);

      return { viewerVoteGroup, broadcastVoteGroup, seq };
    });

    ctx.hub.broadcast(activity.id, result.seq, 'consensus.vote.changed', authUser.id, {
      voteGroup: result.broadcastVoteGroup,
    });

    return sendOk(reply, { voteGroup: result.viewerVoteGroup, eventSeq: result.seq });
  });

  app.post('/api/v1/activities/:id/consensus/proposals', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = createProposalBodySchema.parse(request.body);

    const nowIso = new Date().toISOString();

    const { proposal, seq } = runInTransaction(ctx.db, () => {
      const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);
      if (body.baseCommitId && body.baseCommitId !== activity.activeCommitId) {
        throw new AppError(409, 'PROPOSAL_UNCONFIRMED', '当前方案已变更，请刷新后重新确认提案内容');
      }
      proposalBase(activity.id, activity.activeCommitId);
      const members = listActivityMembers(ctx.db, activity.id);
      const requiredMemberIds = members.map((m) => m.userId);
      const proposalId = generateId('prp');

      ctx.db
        .prepare(
          `INSERT INTO pending_proposals (
            id, activity_id, title, summary, proposed_patch_json,
            target_branch, base_commit_id,
            approver_ids_json, rejected_ids_json, required_member_ids_json,
            status, merged_commit_id, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, 'pending', NULL, ?, ?, ?)`,
        )
        .run(
          proposalId,
          activity.id,
          body.title,
          body.summary,
          JSON.stringify(body.snapshotPatch),
          activity.activeBranch,
          activity.activeCommitId,
          JSON.stringify(requiredMemberIds),
          authUser.id,
          nowIso,
          nowIso,
        );

      const nextSeq = incrementActivityEventSeq(ctx.db, activity.id);
      const row = queryOne<PendingProposalRow>(
        ctx.db,
        'SELECT * FROM pending_proposals WHERE id = ?',
        proposalId,
      )!;

      return { proposal: mapRowToPendingProposal(row), seq: nextSeq };
    });

    ctx.hub.broadcast(params.id, seq, 'consensus.proposal.updated', authUser.id, { proposal });
    return sendOk(reply, { proposal, eventSeq: seq }, undefined, 201);
  });

  app.post('/api/v1/activities/:id/consensus/proposals/:pid/respond', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string; pid: string };
    const body = respondProposalBodySchema.parse(request.body);

    const nowIso = new Date().toISOString();

    const outcome = runInTransaction(ctx.db, () => {
      const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);
      const row = ctx.db
        .prepare('SELECT * FROM pending_proposals WHERE id = ? AND activity_id = ?')
        .get(params.pid, activity.id) as PendingProposalRow | undefined;

      if (!row) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的暂存提案');
      }

      const currentProposal = mapRowToPendingProposal(row);
      let baseCommit: PlanCommit | undefined;
      if (body.decision === 'approve' && currentProposal.status === 'pending') {
        if (!currentProposal.targetBranch || !currentProposal.baseCommitId) {
          throw new AppError(409, 'PROPOSAL_UNCONFIRMED', '旧提案缺少基准版本，请重新发起提案');
        }
        if (currentProposal.targetBranch !== activity.activeBranch) {
          throw new AppError(409, 'PROPOSAL_UNCONFIRMED',
            `请切回 ${currentProposal.targetBranch} 分支后再确认此提案`);
        }
        if (currentProposal.baseCommitId !== activity.activeCommitId) {
          throw new AppError(409, 'PROPOSAL_UNCONFIRMED', '方案版本已变更，请基于最新版本重新发起提案');
        }
        baseCommit = proposalBase(activity.id, activity.activeCommitId);
      }
      const { proposal: updatedProposal, readyToMerge } = applyProposalResponse(
        {
          ...currentProposal,
          requiredMemberIds: listActivityMembers(ctx.db, activity.id).map((m) => m.userId),
        },
        authUser.id,
        body.decision,
        nowIso,
      );

      if (!readyToMerge) {
        ctx.db
          .prepare(
            `UPDATE pending_proposals
             SET required_member_ids_json = ?, approver_ids_json = ?, rejected_ids_json = ?, status = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            JSON.stringify(updatedProposal.requiredMemberIds),
            JSON.stringify(updatedProposal.approverIds),
            JSON.stringify(updatedProposal.rejectedIds),
            updatedProposal.status,
            nowIso,
            updatedProposal.id,
          );

        const propSeq = incrementActivityEventSeq(ctx.db, activity.id);
        return {
          proposal: updatedProposal,
          propSeq,
          mergedCommit: undefined,
          budgetSummary: undefined,
          versionSeq: undefined,
          activeBranch: activity.activeBranch,
          latestMainCommitId: activity.latestMainCommitId,
        };
      }

      assertProposalMergeable(updatedProposal);

      if (!baseCommit) {
        throw new AppError(409, 'PROPOSAL_UNCONFIRMED', '提案基准版本尚未确认');
      }
      const nextSnapshot = applySnapshotPatch(baseCommit.snapshot, updatedProposal.proposedPatch);
      const nextVersionLabel = nextVersionLabelForBranch(ctx, activity.id, activity.activeBranch);
      const mergedCommitId = generateId('cmt');

      const mergedCommit = createPlanCommit({
        id: mergedCommitId,
        versionLabel: nextVersionLabel,
        parentId: baseCommit.id,
        branchName: activity.activeBranch,
        authorId: authUser.id,
        authorName: authUser.nickname,
        createdAt: nowIso,
        message: `全员合意转正：${updatedProposal.title}`,
        previousSnapshot: baseCommit.snapshot,
        snapshot: nextSnapshot,
        provenance: {
          source: 'user',
          updatedAt: nowIso,
          note: `由全员确认提案「${updatedProposal.title}」自动合入`,
        },
      });

      ctx.db
        .prepare(
          `INSERT INTO plan_commits (
            id, activity_id, version_label, short_hash, parent_id, branch_name,
            author_id, author_name, message, diff_json, snapshot_json, provenance_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          mergedCommit.id,
          activity.id,
          mergedCommit.versionLabel,
          mergedCommit.shortHash,
          mergedCommit.parentId,
          mergedCommit.branchName,
          mergedCommit.authorId,
          mergedCommit.authorName,
          mergedCommit.message,
          JSON.stringify(mergedCommit.diffLines),
          JSON.stringify(mergedCommit.snapshot),
          JSON.stringify(mergedCommit.provenance),
          mergedCommit.createdAt,
        );

      const nextLatestMain =
        activity.activeBranch === 'main' ? mergedCommit.id : activity.latestMainCommitId;

      ctx.db
        .prepare(
          `UPDATE activities
           SET active_commit_id = ?, latest_main_commit_id = ?, budget_cap = ?
           WHERE id = ?`,
        )
        .run(mergedCommit.id, nextLatestMain, mergedCommit.snapshot.budgetCap, activity.id);

      const mergedProposal = {
        ...updatedProposal,
        status: 'merged' as const,
        mergedCommitId: mergedCommit.id,
        updatedAt: nowIso,
      };

      ctx.db
        .prepare(
          `UPDATE pending_proposals
           SET required_member_ids_json = ?, approver_ids_json = ?, rejected_ids_json = ?, status = 'merged',
               merged_commit_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          JSON.stringify(mergedProposal.requiredMemberIds),
          JSON.stringify(mergedProposal.approverIds),
          JSON.stringify(mergedProposal.rejectedIds),
          mergedCommit.id,
          nowIso,
          mergedProposal.id,
        );

      const propSeq = incrementActivityEventSeq(ctx.db, activity.id);
      const versionSeq = incrementActivityEventSeq(ctx.db, activity.id);
      const budgetSummary = deriveBudgetSummary(mergedCommit.snapshot);

      return {
        proposal: mergedProposal,
        propSeq,
        mergedCommit,
        budgetSummary,
        versionSeq,
        activeBranch: activity.activeBranch,
        latestMainCommitId: nextLatestMain,
      };
    });

    ctx.hub.broadcast(params.id, outcome.propSeq, 'consensus.proposal.updated', authUser.id, {
      proposal: outcome.proposal,
      ...(outcome.mergedCommit ? { mergedCommit: outcome.mergedCommit } : {}),
    });

    if (outcome.mergedCommit && outcome.budgetSummary && outcome.versionSeq !== undefined) {
      ctx.hub.broadcast(params.id, outcome.versionSeq, 'version.active.changed', authUser.id, {
        activeBranch: outcome.activeBranch,
        activeCommit: outcome.mergedCommit,
        latestMainCommitId: outcome.latestMainCommitId,
        isRolledBack: false,
        budgetSummary: outcome.budgetSummary,
      });
    }

    return sendOk(reply, {
      eventSeq: outcome.propSeq,
      proposal: outcome.proposal,
      ...(outcome.mergedCommit ? { mergedCommit: outcome.mergedCommit } : {}),
      ...(outcome.budgetSummary ? { budgetSummary: outcome.budgetSummary } : {}),
    });
  });

  app.post('/api/v1/activities/:id/consensus/contingency', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = contingencyBodySchema.parse(request.body);
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const nowIso = new Date().toISOString();

    const outcome = runInTransaction(ctx.db, () => {
      if (body.enable) {
        const existingPlanB = ctx.db
          .prepare(
            `SELECT * FROM plan_commits
             WHERE activity_id = ? AND branch_name = 'plan-b'
             ORDER BY created_at DESC, rowid DESC LIMIT 1`,
          )
          .get(activity.id) as PlanCommitRow | undefined;

        let targetCommit: PlanCommit;

        if (existingPlanB) {
          targetCommit = requireReadableCommit(existingPlanB);
        } else {
          const baseRow = findPlanCommit(ctx.db, activity.id, activity.activeCommitId);
          if (!baseRow) {
            throw new AppError(404, 'RESOURCE_NOT_FOUND', '当前活动缺少基准方案，无法创建应急分支');
          }
          const baseCommit = requireReadableCommit(baseRow);
          const planBSnapshot = applySnapshotPatch(baseCommit.snapshot, {
            weatherSummary: '已启用应急备选分支（Plan B）',
            customNotes: [
              ...baseCommit.snapshot.customNotes,
              '已切换至室内/应急备选分支，主干 main 历史完整保留',
            ],
          });

          targetCommit = createPlanCommit({
            id: generateId('cmt'),
            versionLabel: nextVersionLabelForBranch(ctx, activity.id, 'plan-b'),
            parentId: baseCommit.id,
            branchName: 'plan-b',
            authorId: authUser.id,
            authorName: authUser.nickname,
            createdAt: nowIso,
            message: '分叉并启用应急备选分支（plan-b）',
            previousSnapshot: baseCommit.snapshot,
            snapshot: planBSnapshot,
            provenance: {
              source: 'rule-engine',
              updatedAt: nowIso,
              note: '由应急开关从当前版本无损分叉生成 plan-b 分支',
            },
          });

          ctx.db
            .prepare(
              `INSERT INTO plan_commits (
                id, activity_id, version_label, short_hash, parent_id, branch_name,
                author_id, author_name, message, diff_json, snapshot_json, provenance_json, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              targetCommit.id,
              activity.id,
              targetCommit.versionLabel,
              targetCommit.shortHash,
              targetCommit.parentId,
              targetCommit.branchName,
              targetCommit.authorId,
              targetCommit.authorName,
              targetCommit.message,
              JSON.stringify(targetCommit.diffLines),
              JSON.stringify(targetCommit.snapshot),
              JSON.stringify(targetCommit.provenance),
              targetCommit.createdAt,
            );
        }

        ctx.db
          .prepare("UPDATE activities SET active_branch = 'plan-b', active_commit_id = ?, budget_cap = ? WHERE id = ?")
          .run(targetCommit.id, targetCommit.snapshot.budgetCap, activity.id);

        const seq = incrementActivityEventSeq(ctx.db, activity.id);
        return {
          activeBranch: 'plan-b' as PlanBranchName,
          activeCommit: targetCommit,
          latestMainCommitId: activity.latestMainCommitId,
          budgetSummary: deriveBudgetSummary(targetCommit.snapshot),
          seq,
        };
      }

      const mainCommitId = activity.latestMainCommitId;
      const mainRow = mainCommitId
        ? findPlanCommit(ctx.db, activity.id, mainCommitId)
        : (ctx.db
            .prepare(
              `SELECT * FROM plan_commits
               WHERE activity_id = ? AND branch_name = 'main'
               ORDER BY created_at DESC, rowid DESC LIMIT 1`,
            )
            .get(activity.id) as PlanCommitRow | undefined);

      if (!mainRow) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到主干 main 的可恢复版本');
      }

      const mainCommit = requireReadableCommit(mainRow);
      ctx.db
        .prepare(
          "UPDATE activities SET active_branch = 'main', active_commit_id = ?, latest_main_commit_id = ?, budget_cap = ? WHERE id = ?",
        )
        .run(mainCommit.id, mainCommit.id, mainCommit.snapshot.budgetCap, activity.id);

      const seq = incrementActivityEventSeq(ctx.db, activity.id);
      return {
        activeBranch: 'main' as PlanBranchName,
        activeCommit: mainCommit,
        latestMainCommitId: mainCommit.id,
        budgetSummary: deriveBudgetSummary(mainCommit.snapshot),
        seq,
      };
    });

    ctx.hub.broadcast(activity.id, outcome.seq, 'version.active.changed', authUser.id, {
      activeBranch: outcome.activeBranch,
      activeCommit: outcome.activeCommit,
      latestMainCommitId: outcome.latestMainCommitId,
      isRolledBack: false,
      budgetSummary: outcome.budgetSummary,
    });

    return sendOk(reply, {
      activeBranch: outcome.activeBranch,
      activeCommit: outcome.activeCommit,
      budgetSummary: outcome.budgetSummary,
    });
  });
}
