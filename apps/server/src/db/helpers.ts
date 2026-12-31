import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { queryOne } from './database';
import {
  DEFAULT_PRIVACY_SETTINGS,
  type Activity,
  type ActivityCategory,
  type ActivityMember,
  type CommitReadError,
  type GroupMessage,
  type PendingProposal,
  type PlanBranchName,
  type PlanCommit,
  type PublicUserSummary,
  type TodoItem,
  type TodoSummary,
  type UserProfile,
} from '@agree-then-go/domain';
import {
  activityRecapSchema,
  diffLineSchema,
  planSnapshotPatchSchema,
  planSnapshotSchema,
  privacySettingsSchema,
  provenanceSchema,
  scheduleBusySlotSchema,
  stringArraySchema,
  userPreferenceTagSchema,
} from './schemas';

export const AVATAR_PALETTE = [
  '#3B82F6',
  '#F97316',
  '#14B8A6',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
] as const;

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(6).toString('hex');
  return `${prefix}_${ts}${rand}`;
}

export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    const byte = bytes[i] ?? 0;
    code += INVITE_ALPHABET[byte % INVITE_ALPHABET.length] ?? 'A';
  }
  return `ATG-${code}`;
}

export function pickAvatarColor(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i += 1) {
    sum += seed.charCodeAt(i);
  }
  return AVATAR_PALETTE[sum % AVATAR_PALETTE.length] ?? AVATAR_PALETTE[0];
}

/**
 * Extracts a normalized invite code (ATG-XXXXXX) from a raw code, deep link, or share message.
 */
export function extractInviteCode(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  const urlCodeMatch = trimmed.match(/[?&](?:code|inviteCode)=([A-Za-z0-9-]{4,20})/i);
  if (urlCodeMatch && urlCodeMatch[1]) {
    return urlCodeMatch[1].toUpperCase();
  }
  const atgMatch = trimmed.match(/\b(ATG-[A-Z0-9]{6})\b/i);
  if (atgMatch && atgMatch[1]) {
    return atgMatch[1].toUpperCase();
  }
  if (/^[A-Za-z0-9-]{4,20}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return null;
}

export function parseJsonWithSchema<T>(
  raw: string | null | undefined,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fallback: T,
): T {
  if (!raw) {
    return fallback;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const checked = schema.safeParse(parsed);
    return checked.success ? checked.data : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Atomically increments activities.event_seq and returns the new monotonic sequence number.
 */
export function incrementActivityEventSeq(db: DatabaseSync, activityId: string): number {
  const row = db
    .prepare(
      'UPDATE activities SET event_seq = event_seq + 1 WHERE id = ? RETURNING event_seq',
    )
    .get(activityId) as { event_seq?: number } | undefined;

  return typeof row?.event_seq === 'number' ? row.event_seq : 0;
}

export interface UserRow {
  id: string;
  phone: string | null;
  email: string | null;
  password_hash: string;
  nickname: string;
  avatar_color: string;
  bio: string;
  privacy_settings_json: string;
  privacy_revision: number;
  privacy_revisions_json: string;
  schedule_json: string;
  preferences_json: string;
  recaps_json: string;
  created_at: string;
}

export function mapRowToPublicUser(row: Pick<UserRow, 'id' | 'nickname' | 'avatar_color' | 'bio'>): PublicUserSummary {
  return {
    id: row.id,
    nickname: row.nickname,
    avatarColor: row.avatar_color,
    bio: row.bio,
  };
}

export type PrivacyRow = Pick<UserRow, 'privacy_revision' | 'privacy_revisions_json' | 'privacy_settings_json'>;

export function mapRowToPrivacy(row: PrivacyRow): Pick<UserProfile,
  'privacyRevision' | 'privacyRevisions' | 'privacySettings'> {
  // Older rows only know the account revision. Never infer that a setting was untouched.
  const revisions = parseJsonWithSchema(row.privacy_revisions_json, z.record(z.number().int().nonnegative()), {});
  const privacyRevisions = Object.fromEntries(
    Object.keys(DEFAULT_PRIVACY_SETTINGS).map((key) => [key, revisions[key] ?? row.privacy_revision]),
  ) as UserProfile['privacyRevisions'];
  return {
    privacyRevision: row.privacy_revision,
    privacyRevisions,
    privacySettings: parseJsonWithSchema(
      row.privacy_settings_json,
      privacySettingsSchema,
      DEFAULT_PRIVACY_SETTINGS,
    ),
  };
}

export function mapRowToUserProfile(row: UserRow): UserProfile {
  return {
    id: row.id,
    phone: row.phone,
    email: row.email,
    nickname: row.nickname,
    avatarColor: row.avatar_color,
    bio: row.bio,
    ...mapRowToPrivacy(row),
    schedule: parseJsonWithSchema(row.schedule_json, z.array(scheduleBusySlotSchema), []),
    preferences: parseJsonWithSchema(row.preferences_json, z.array(userPreferenceTagSchema), []),
    recaps: parseJsonWithSchema(row.recaps_json, z.array(activityRecapSchema), []),
    createdAt: row.created_at,
  };
}

export interface ActivityRow {
  id: string;
  title: string;
  category: string;
  date_label: string;
  city: string;
  budget_cap: number;
  invite_code: string;
  owner_id: string;
  active_branch: string;
  active_commit_id: string | null;
  latest_main_commit_id: string | null;
  event_seq: number;
  created_at: string;
}

export function mapRowToActivity(row: ActivityRow): Activity {
  const branch: PlanBranchName = row.active_branch === 'plan-b' ? 'plan-b' : 'main';
  return {
    id: row.id,
    title: row.title,
    category: row.category as ActivityCategory,
    dateLabel: row.date_label,
    city: row.city,
    budgetCap: row.budget_cap,
    inviteCode: row.invite_code,
    ownerId: row.owner_id,
    activeBranch: branch,
    activeCommitId: row.active_commit_id,
    latestMainCommitId: row.latest_main_commit_id,
    eventSeq: row.event_seq,
    createdAt: row.created_at,
  };
}

export interface PlanCommitRow {
  id: string;
  activity_id: string;
  version_label: string;
  short_hash: string;
  parent_id: string | null;
  branch_name: string;
  author_id: string;
  author_name: string;
  message: string;
  diff_json: string;
  snapshot_json: string;
  provenance_json: string;
  created_at: string;
}

/** Never follow a damaged pointer into a different activity. */
export function findPlanCommit(
  db: DatabaseSync,
  activityId: string,
  commitId: string | null,
): PlanCommitRow | undefined {
  return commitId === null ? undefined : queryOne<PlanCommitRow>(
    db, 'SELECT * FROM plan_commits WHERE id = ? AND activity_id = ?', commitId, activityId,
  );
}

type CommitReadResult =
  | { commit: PlanCommit; commitError?: never }
  | { commit: null; commitError: CommitReadError };

/** Preserve decode failure without exposing stored JSON or validation details. */
export function readPlanCommit(row: PlanCommitRow): CommitReadResult {
  const snapshot = parseJsonWithSchema(row.snapshot_json, planSnapshotSchema, null);
  if (!snapshot) {
    return {
      commit: null,
      commitError: {
        activityId: row.activity_id,
        commitId: row.id,
        reason: '版本快照无法解析或格式不兼容',
      },
    };
  }
  const commit: PlanCommit = {
    id: row.id,
    versionLabel: row.version_label,
    shortHash: row.short_hash,
    parentId: row.parent_id,
    branchName: row.branch_name === 'plan-b' ? 'plan-b' : 'main',
    authorId: row.author_id,
    authorName: row.author_name,
    createdAt: row.created_at,
    message: row.message,
    diffLines: parseJsonWithSchema(row.diff_json, z.array(diffLineSchema), []),
    snapshot,
    provenance: parseJsonWithSchema(row.provenance_json, provenanceSchema, {
      source: 'user',
      updatedAt: row.created_at,
    }),
  };
  return { commit };
}

export interface PendingProposalRow {
  id: string;
  activity_id: string;
  title: string;
  summary: string;
  proposed_patch_json: string;
  target_branch: string | null;
  base_commit_id: string | null;
  approver_ids_json: string;
  rejected_ids_json: string;
  required_member_ids_json: string;
  status: string;
  merged_commit_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export function mapRowToPendingProposal(row: PendingProposalRow): PendingProposal {
  const status =
    row.status === 'merged' || row.status === 'rejected' ? row.status : 'pending';
  return {
    id: row.id,
    activityId: row.activity_id,
    title: row.title,
    summary: row.summary,
    proposedPatch: parseJsonWithSchema(row.proposed_patch_json, planSnapshotPatchSchema, {}),
    targetBranch: row.target_branch === 'main' || row.target_branch === 'plan-b'
      ? row.target_branch : null,
    baseCommitId: row.base_commit_id,
    approverIds: parseJsonWithSchema(row.approver_ids_json, stringArraySchema, []),
    rejectedIds: parseJsonWithSchema(row.rejected_ids_json, stringArraySchema, []),
    requiredMemberIds: parseJsonWithSchema(row.required_member_ids_json, stringArraySchema, []),
    status,
    mergedCommitId: row.merged_commit_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface TodoRow {
  id: string;
  activity_id: string;
  title: string;
  detail: string;
  due_label: string;
  due_at_iso: string | null;
  remind_offset: string;
  assignee_name: string;
  is_soon: number;
  done: number;
  snooze_count: number;
  created_at: string;
  updated_at: string;
}

export function mapRowToTodoItem(row: TodoRow): TodoItem {
  return {
    id: row.id,
    activityId: row.activity_id,
    title: row.title,
    detail: row.detail,
    dueLabel: row.due_label,
    dueAtIso: row.due_at_iso,
    remindOffset: row.remind_offset,
    assigneeName: row.assignee_name,
    isSoon: row.is_soon === 1,
    done: row.done === 1,
    snoozeCount: row.snooze_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function computeTodoSummary(todos: readonly TodoItem[]): TodoSummary {
  const pending = todos.filter((t) => !t.done);
  const soon = pending.filter((t) => t.isSoon);
  const doneCount = todos.length - pending.length;

  const sortedPending = [...pending].sort((a, b) => {
    if (a.dueAtIso && b.dueAtIso) {
      return a.dueAtIso.localeCompare(b.dueAtIso);
    }
    if (a.dueAtIso) {
      return -1;
    }
    if (b.dueAtIso) {
      return 1;
    }
    if (a.isSoon !== b.isSoon) {
      return a.isSoon ? -1 : 1;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });

  return {
    pendingCount: pending.length,
    soonCount: soon.length,
    doneCount,
    nextReminder: sortedPending[0] ?? null,
  };
}

export function listActivityMembers(db: DatabaseSync, activityId: string): ActivityMember[] {
  const rows = db
    .prepare(
      `SELECT m.activity_id, m.user_id, m.role, m.confirmed, m.constraints_json, m.joined_at,
              u.nickname, u.avatar_color
       FROM activity_members m
       JOIN users u ON u.id = m.user_id
       WHERE m.activity_id = ?
       ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END, m.joined_at ASC`,
    )
    .all(activityId) as Array<{
      activity_id: string;
      user_id: string;
      role: string;
      confirmed: number;
      constraints_json: string | null;
      joined_at: string;
      nickname: string;
      avatar_color: string;
    }>;

  return rows.map((row) => ({
    activityId: row.activity_id,
    userId: row.user_id,
    nickname: row.nickname,
    avatarColor: row.avatar_color,
    role: row.role === 'owner' ? 'owner' : 'member',
    confirmed: row.confirmed === 1,
    constraints: parseJsonWithSchema(row.constraints_json, z.record(z.unknown()).nullable(), null),
    joinedAt: row.joined_at,
  }));
}

export function mapRowToGroupMessage(row: {
  id: string;
  activity_id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar_color: string;
  kind: string;
  content: string;
  metadata_json: string | null;
  created_at: string;
}): GroupMessage {
  const kind =
    row.kind === 'system' || row.kind === 'ai_broadcast' ? row.kind : 'user';
  const metadata = parseJsonWithSchema(
    row.metadata_json,
    z.record(z.unknown()).optional(),
    undefined,
  );
  return {
    id: row.id,
    activityId: row.activity_id,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderAvatarColor: row.sender_avatar_color,
    kind,
    content: row.content,
    ...(metadata ? { metadata } : {}),
    createdAt: row.created_at,
  };
}
