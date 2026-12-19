import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  deriveVoteGroup,
  type ConflictDimension,
  type ConflictItem,
  type ConflictSeverity,
  type GroupIntakeMemberAnswer,
  type GroupIntakeQuestionState,
  type GroupIntakeState,
  type NegotiationSummary,
  type PendingProposal,
  type VoteGroup,
  type BallotRecord,
} from '@agree-then-go/domain';
import { queryAll } from './database';
import {
  listActivityMembers,
  mapRowToPendingProposal,
  parseJsonWithSchema,
  type PendingProposalRow,
} from './helpers';
import {
  intakeQuestionSchema,
  memberPositionSchema,
  stringArraySchema,
  voteOptionDefSchema,
} from './schemas';

interface ConflictRow {
  id: string;
  activity_id: string;
  dimension: string;
  title: string;
  severity: string;
  member_positions_json: string;
  resolution_note: string;
  vote_group_id: string | null;
  created_at: string;
}

interface VoteGroupRow {
  id: string;
  activity_id: string;
  conflict_id: string | null;
  title: string;
  options_json: string;
  created_at: string;
}

export function listActivityConflicts(db: DatabaseSync, activityId: string): ConflictItem[] {
  const rows = queryAll<ConflictRow>(
    db,
    'SELECT * FROM conflicts WHERE activity_id = ? ORDER BY created_at ASC, id ASC',
    activityId,
  );

  return rows.map((row) => ({
    id: row.id,
    dimension: row.dimension as ConflictDimension,
    title: row.title,
    severity: row.severity as ConflictSeverity,
    memberPositions: parseJsonWithSchema(row.member_positions_json, z.array(memberPositionSchema), []),
    resolutionNote: row.resolution_note,
    ...(row.vote_group_id ? { voteGroupId: row.vote_group_id } : {}),
  }));
}

export function hydrateSingleVoteGroup(
  db: DatabaseSync,
  row: VoteGroupRow,
  viewerUserId?: string,
): VoteGroup {
  const options = parseJsonWithSchema(row.options_json, z.array(voteOptionDefSchema), []);
  const ballotRows = db
    .prepare(
      `SELECT b.user_id, b.option_id, b.updated_at, u.nickname
       FROM vote_ballots b
       JOIN users u ON u.id = b.user_id
       WHERE b.vote_group_id = ?`,
    )
    .all(row.id) as Array<{
      user_id: string;
      option_id: string;
      updated_at: string;
      nickname: string;
    }>;

  const ballots: BallotRecord[] = ballotRows.map((b) => ({
    userId: b.user_id,
    displayName: b.nickname,
    optionId: b.option_id,
    updatedAt: b.updated_at,
  }));

  return deriveVoteGroup({ id: row.id, title: row.title, options }, ballots, viewerUserId);
}

export function listActivityVoteGroups(
  db: DatabaseSync,
  activityId: string,
  viewerUserId?: string,
): VoteGroup[] {
  const rows = queryAll<VoteGroupRow>(
    db,
    'SELECT * FROM vote_groups WHERE activity_id = ? ORDER BY created_at ASC, id ASC',
    activityId,
  );

  return rows.map((row) => hydrateSingleVoteGroup(db, row, viewerUserId));
}

export function listActivityProposals(db: DatabaseSync, activityId: string): PendingProposal[] {
  const rows = queryAll<PendingProposalRow>(
    db,
    'SELECT * FROM pending_proposals WHERE activity_id = ? ORDER BY created_at DESC',
    activityId,
  );

  return rows.map(mapRowToPendingProposal);
}

export function loadLatestGroupIntake(
  db: DatabaseSync,
  activityId: string,
): GroupIntakeState | null {
  const intakeRow = db
    .prepare(
      'SELECT * FROM group_intakes WHERE activity_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    )
    .get(activityId) as
    | {
        id: string;
        activity_id: string;
        status: string;
        questions_json: string;
        required_member_ids_json: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!intakeRow) {
    return null;
  }

  const questions = parseJsonWithSchema(intakeRow.questions_json, z.array(intakeQuestionSchema), []);
  const requiredMemberIds = parseJsonWithSchema(
    intakeRow.required_member_ids_json,
    stringArraySchema,
    [],
  );

  const answerRows = db
    .prepare(
      `SELECT a.user_id, a.question_key, a.dimension, a.selected_options_json,
              a.custom_text, a.locked, a.answered_at, u.nickname, u.avatar_color
       FROM group_answers a
       JOIN users u ON u.id = a.user_id
       WHERE a.intake_id = ?
       ORDER BY a.answered_at ASC`,
    )
    .all(intakeRow.id) as Array<{
      user_id: string;
      question_key: string;
      dimension: string;
      selected_options_json: string;
      custom_text: string;
      locked: number;
      answered_at: string;
      nickname: string;
      avatar_color: string;
    }>;

  const answersByQuestion = new Map<string, GroupIntakeMemberAnswer[]>();
  const answeredKeysByUser = new Map<string, Set<string>>();

  for (const row of answerRows) {
    const memberAnswer: GroupIntakeMemberAnswer = {
      userId: row.user_id,
      displayName: row.nickname,
      avatarColor: row.avatar_color,
      questionKey: row.question_key,
      dimension: row.dimension as GroupIntakeMemberAnswer['dimension'],
      selectedOptions: parseJsonWithSchema(row.selected_options_json, stringArraySchema, []),
      customText: row.custom_text,
      locked: row.locked === 1,
      answeredAt: row.answered_at,
    };

    const list = answersByQuestion.get(row.question_key) ?? [];
    list.push(memberAnswer);
    answersByQuestion.set(row.question_key, list);

    const userSet = answeredKeysByUser.get(row.user_id) ?? new Set<string>();
    userSet.add(row.question_key);
    answeredKeysByUser.set(row.user_id, userSet);
  }

  const questionStates: GroupIntakeQuestionState[] = questions.map((question) => {
    const memberAnswers = answersByQuestion.get(question.key) ?? [];
    const answeredUserIds = memberAnswers.map((a) => a.userId);
    const answeredSet = new Set(answeredUserIds);
    const pendingUserIds = requiredMemberIds.filter((uid) => !answeredSet.has(uid));

    return {
      question,
      memberAnswers,
      answeredUserIds,
      pendingUserIds,
    };
  });

  const completedMemberIds = requiredMemberIds.filter((uid) => {
    const keys = answeredKeysByUser.get(uid);
    return keys ? questions.every((q) => keys.has(q.key)) : false;
  });

  const status =
    intakeRow.status === 'completed' || intakeRow.status === 'idle'
      ? intakeRow.status
      : 'active';

  return {
    id: intakeRow.id,
    activityId: intakeRow.activity_id,
    status,
    questions: questionStates,
    completedMemberIds,
    requiredMemberIds,
    createdAt: intakeRow.created_at,
    updatedAt: intakeRow.updated_at,
  };
}

export function computeNegotiationSummary(
  db: DatabaseSync,
  activityId: string,
): NegotiationSummary {
  const conflicts = listActivityConflicts(db, activityId);
  const voteGroups = listActivityVoteGroups(db, activityId);
  const proposals = listActivityProposals(db, activityId);

  return {
    hardConflictCount: conflicts.filter((c) => c.severity === 'hard_conflict').length,
    compatibleDiffCount: conflicts.filter((c) => c.severity === 'compatible_diff').length,
    missingInfoCount: conflicts.filter((c) => c.severity === 'missing_info').length,
    openVoteGroupCount: voteGroups.length,
    pendingProposalCount: proposals.filter((p) => p.status === 'pending').length,
  };
}

export function getActivityMemberIds(db: DatabaseSync, activityId: string): string[] {
  return listActivityMembers(db, activityId).map((m) => m.userId);
}
