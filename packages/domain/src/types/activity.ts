import type { ConflictItem, ContingencyStatus, VoteGroup } from './consensus';
import type { GroupIntakeState } from './intake';
import type {
  ActivityCategory,
  BudgetSummary,
  ConstraintSet,
  PendingProposal,
  PlanBranchName,
  PlanCommit,
  WeatherForecast,
} from './itinerary';
import type { Friendship, UserProfile } from './user';

export type ActivityMemberRole = 'owner' | 'member';

export interface ActivityMember {
  activityId: string;
  userId: string;
  nickname: string;
  avatarColor: string;
  role: ActivityMemberRole;
  confirmed: boolean;
  constraints: Partial<ConstraintSet> | null;
  joinedAt: string;
}

export interface Activity {
  id: string;
  title: string;
  category: ActivityCategory;
  dateLabel: string;
  city: string;
  budgetCap: number;
  inviteCode: string;
  ownerId: string;
  activeBranch: PlanBranchName;
  activeCommitId: string | null;
  latestMainCommitId: string | null;
  eventSeq: number;
  createdAt: string;
}

/** Public, sanitized reason for omitting an unreadable version. */
export interface CommitReadError {
  activityId: string;
  commitId: string;
  reason: string;
}

export interface ActivityListItem {
  activity: Activity;
  memberCount: number;
  confirmedCount: number;
  budgetSummary: BudgetSummary | null;
  commitError?: CommitReadError;
  pendingTodoCount: number;
  activeVersionLabel: string | null;
  activeShortHash: string | null;
}

export type GroupMessageKind = 'user' | 'system' | 'ai_broadcast';

export interface GroupMessage {
  id: string;
  activityId: string;
  senderId: string;
  senderName: string;
  senderAvatarColor: string;
  kind: GroupMessageKind;
  content: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface TodoItem {
  id: string;
  activityId: string;
  title: string;
  detail: string;
  dueLabel: string;
  dueAtIso: string | null;
  remindOffset: string;
  assigneeName: string;
  isSoon: boolean;
  done: boolean;
  snoozeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TodoSummary {
  pendingCount: number;
  soonCount: number;
  doneCount: number;
  nextReminder: TodoItem | null;
}

/** Full todo list and the room sequence covered by this read. */
export interface TodoSnapshot {
  eventSeq: number;
  todos: TodoItem[];
  summary: TodoSummary;
}

export interface NegotiationSummary {
  hardConflictCount: number;
  compatibleDiffCount: number;
  missingInfoCount: number;
  openVoteGroupCount: number;
  pendingProposalCount: number;
}

export interface ActivityOverview {
  activity: Activity;
  activeCommit: PlanCommit | null;
  budgetSummary: BudgetSummary | null;
  commitError?: CommitReadError;
  members: ActivityMember[];
  weather: WeatherForecast | null;
  todoSummary: TodoSummary;
  negotiationSummary: NegotiationSummary;
  eventSeq: number;
}

export interface GroupOverview {
  eventSeq: number;
  members: ActivityMember[];
  messages: GroupMessage[];
  groupIntake: GroupIntakeState | null;
  conflicts: ConflictItem[];
}

/** Sequence of the intake broadcast, independent of the later conflicts event. */
export interface GroupIntakeWrite {
  eventSeq: number;
  groupIntake: GroupIntakeState;
  conflicts?: ConflictItem[];
}

export interface VoteWrite {
  eventSeq: number;
  voteGroup: VoteGroup;
}

export interface ProposalWrite {
  eventSeq: number;
  proposal: PendingProposal;
}

export type ConsensusWrite = VoteWrite | ProposalWrite;

export interface ConsensusOverview {
  /** Activity sequence covered by the full consensus snapshot. */
  eventSeq: number;
  members: ActivityMember[];
  conflicts: ConflictItem[];
  voteGroups: VoteGroup[];
  pendingProposals: PendingProposal[];
  contingencyStatus: ContingencyStatus;
}

export interface VersionsOverview {
  activeBranch: PlanBranchName;
  activeCommitId: string;
  latestMainCommitId: string;
  isRolledBack: boolean;
  commits: PlanCommit[];
  pendingProposals: PendingProposal[];
}

export interface PrivacyExportArchive {
  exportedAt: string;
  user: UserProfile;
  friends: Friendship[];
  activities: Activity[];
  commits: PlanCommit[];
  commitErrors?: CommitReadError[];
  todos: TodoItem[];
}
