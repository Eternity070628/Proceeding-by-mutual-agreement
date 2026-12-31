import type { ActivityMember, GroupMessage, TodoItem, TodoSummary } from './activity';
import type { ConflictItem, VoteGroup } from './consensus';
import type { GroupIntakeState } from './intake';
import type { BudgetSummary, PendingProposal, PlanBranchName, PlanCommit } from './itinerary';

export type RealtimeEventType =
  | 'activity.deleted'
  | 'group.message.created'
  | 'group.member.joined'
  | 'group.intake.updated'
  | 'consensus.conflicts.updated'
  | 'consensus.vote.changed'
  | 'consensus.proposal.updated'
  | 'version.active.changed'
  | 'todo.list.synced';

export interface RealtimeEventPayloadMap {
  'activity.deleted': Record<string, never>;
  'group.message.created': {
    message: GroupMessage;
  };
  'group.member.joined': {
    member: ActivityMember;
  };
  'group.intake.updated': {
    groupIntake: GroupIntakeState;
  };
  'consensus.conflicts.updated': {
    conflicts: ConflictItem[];
    voteGroups: VoteGroup[];
  };
  'consensus.vote.changed': {
    voteGroup: VoteGroup;
  };
  'consensus.proposal.updated': {
    proposal: PendingProposal;
    mergedCommit?: PlanCommit;
  };
  'version.active.changed': {
    activeBranch: PlanBranchName;
    activeCommit: PlanCommit;
    latestMainCommitId: string | null;
    isRolledBack: boolean;
    budgetSummary: BudgetSummary;
  };
  'todo.list.synced': {
    todos: TodoItem[];
    summary: TodoSummary;
  };
}

export interface RealtimeEvent<T extends RealtimeEventType = RealtimeEventType> {
  eventId: string;
  seq: number;
  type: T;
  activityId: string;
  actorId: string;
  timestamp: string;
  payload: RealtimeEventPayloadMap[T];
}

export type AnyRealtimeEvent = {
  [K in RealtimeEventType]: RealtimeEvent<K>;
}[RealtimeEventType];

export type WsServerFrame =
  | { type: 'notifications.disabled'; revision: number }
  | {
      type: 'connected';
      activityId: string;
      currentSeq: number;
      needsResync: boolean;
    }
  | {
      type: 'resync_required';
      activityId: string;
      sinceSeq: number;
      currentSeq: number;
    }
  | {
      type: 'event';
      event: AnyRealtimeEvent;
    }
  | {
      type: 'ping';
      timestamp: string;
    }
  | {
      type: 'pong';
      timestamp: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

export const WS_CLOSE_MISSING_ACTIVITY_ID = 4400;
export const WS_CLOSE_AUTH_UNAUTHORIZED = 4401;
export const WS_CLOSE_ACTIVITY_FORBIDDEN = 4403;
export const WS_CLOSE_ACTIVITY_DELETED = 4404;

export type WsClientFrame =
  | {
      type: 'ping';
      timestamp: string;
    }
  | {
      type: 'pong';
      timestamp: string;
    };
