import {
  deriveBudgetSummary,
  type ActivityListItem,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type FriendsOverview,
  type GroupOverview,
  type PendingProposal,
  type TodoItem,
  type TodoSummary,
  type UserProfile,
  type VoteGroup,
} from '@agree-then-go/domain';
import type { InAppReminderEvent } from '../system/notifications';
import type { WsConnectionState } from './wsManager';

export type AuthStatus = 'loading' | 'unauthenticated' | 'authenticated';

export interface AppStoreState {
  authStatus: AuthStatus;
  token: string | null;
  user: UserProfile | null;
  friends: FriendsOverview;
  activities: ActivityListItem[];
  activeActivityId: string | null;
  overview: ActivityOverview | null;
  group: GroupOverview | null;
  consensus: ConsensusOverview | null;
  todos: TodoItem[];
  todoSummary: TodoSummary;
  unreadGroupCount: number;
  unreadAgreeCount: number;
  bellBadgeCount: number;
  wsStatus: WsConnectionState;
  inAppReminders: InAppReminderEvent[];
  lastError: string | null;
}

export const EMPTY_TODO_SUMMARY: TodoSummary = {
  pendingCount: 0,
  soonCount: 0,
  doneCount: 0,
  nextReminder: null,
};

export const INITIAL_APP_STORE_STATE: AppStoreState = {
  authStatus: 'loading',
  token: null,
  user: null,
  friends: { friends: [], incomingRequests: [], outgoingRequests: [] },
  activities: [],
  activeActivityId: null,
  overview: null,
  group: null,
  consensus: null,
  todos: [],
  todoSummary: EMPTY_TODO_SUMMARY,
  unreadGroupCount: 0,
  unreadAgreeCount: 0,
  bellBadgeCount: 0,
  wsStatus: 'disconnected',
  inAppReminders: [],
  lastError: null,
};

/**
 * Recomputes selectedByMe for the currently logged-in user so broadcast vote updates
 * never leak another member's viewer flag.
 */
export function normalizeVoteGroupForViewer(
  voteGroup: VoteGroup,
  viewerUserId: string | null,
): VoteGroup {
  return {
    ...voteGroup,
    options: voteGroup.options.map((opt) => ({
      ...opt,
      selectedByMe: viewerUserId ? opt.voterIds.includes(viewerUserId) : false,
    })),
  };
}

export function clearActiveActivity(state: AppStoreState): AppStoreState {
  return {
    ...state,
    activeActivityId: null,
    overview: null,
    group: null,
    consensus: null,
    todos: [],
    todoSummary: EMPTY_TODO_SUMMARY,
    unreadGroupCount: 0,
    unreadAgreeCount: 0,
    bellBadgeCount: 0,
  };
}

export function removeActivity(state: AppStoreState, id: string): AppStoreState {
  return {
    ...(state.activeActivityId === id ? clearActiveActivity(state) : state),
    activities: state.activities.filter((item) => item.activity.id !== id),
    inAppReminders: state.inAppReminders.filter((item) => item.activityId !== id),
  };
}

export function mergeProposal(
  list: PendingProposal[],
  incoming: PendingProposal,
  source: 'created' | 'response' | 'event',
): PendingProposal[] {
  const current = list.find((p) => p.id === incoming.id);
  if (!current) return [incoming, ...list];
  // Creation can arrive after the WS update, even in the same millisecond.
  if (source === 'created' || (source === 'response' && current.updatedAt >= incoming.updatedAt)) {
    return list;
  }
  return list.map((p) => p.id === incoming.id ? incoming : p);
}

/**
 * Pure reducer applying authoritative WebSocket events to the client global state.
 */
export function applyRealtimeEventToState(
  state: AppStoreState,
  event: AnyRealtimeEvent,
): AppStoreState {
  if (state.activeActivityId !== event.activityId) {
    return state;
  }

  const viewerId = state.user?.id ?? null;
  const isSelfActor = viewerId !== null && event.actorId === viewerId;

  switch (event.type) {
    case 'activity.deleted':
      return removeActivity(state, event.activityId);

    case 'group.message.created': {
      const msg = event.payload.message;
      const existing = state.group?.messages ?? [];
      const alreadyExists = existing.some((m) => m.id === msg.id);
      const nextMessages = alreadyExists ? existing : [...existing, msg];

      return {
        ...state,
        overview: state.overview ? { ...state.overview, eventSeq: event.seq } : null,
        group: state.group ? { ...state.group, messages: nextMessages } : null,
        unreadGroupCount: isSelfActor ? state.unreadGroupCount : state.unreadGroupCount + 1,
      };
    }

    case 'group.member.joined': {
      const joined = event.payload.member;
      const mergeMembers = <T extends { userId: string }>(list: T[], item: T): T[] =>
        list.some((m) => m.userId === item.userId) ? list : [...list, item];

      return {
        ...state,
        overview: state.overview
          ? {
              ...state.overview,
              eventSeq: event.seq,
              members: mergeMembers(state.overview.members, joined),
            }
          : null,
        group: state.group
          ? { ...state.group, members: mergeMembers(state.group.members, joined) }
          : null,
        consensus: state.consensus
          ? { ...state.consensus, members: mergeMembers(state.consensus.members, joined) }
          : null,
      };
    }

    case 'group.intake.updated': {
      return {
        ...state,
        overview: state.overview ? { ...state.overview, eventSeq: event.seq } : null,
        group: state.group ? { ...state.group, groupIntake: event.payload.groupIntake } : null,
      };
    }

    case 'consensus.conflicts.updated': {
      const normalizedGroups = event.payload.voteGroups.map((vg) =>
        normalizeVoteGroupForViewer(vg, viewerId),
      );
      const conflicts = event.payload.conflicts;

      return {
        ...state,
        overview: state.overview
          ? {
              ...state.overview,
              eventSeq: event.seq,
              negotiationSummary: {
                ...state.overview.negotiationSummary,
                hardConflictCount: conflicts.filter((c) => c.severity === 'hard_conflict').length,
                compatibleDiffCount: conflicts.filter((c) => c.severity === 'compatible_diff')
                  .length,
                missingInfoCount: conflicts.filter((c) => c.severity === 'missing_info').length,
                openVoteGroupCount: normalizedGroups.length,
              },
            }
          : null,
        group: state.group ? { ...state.group, conflicts } : null,
        consensus: state.consensus
          ? { ...state.consensus, conflicts, voteGroups: normalizedGroups }
          : null,
        unreadAgreeCount: isSelfActor ? state.unreadAgreeCount : state.unreadAgreeCount + 1,
      };
    }

    case 'consensus.vote.changed': {
      const updated = normalizeVoteGroupForViewer(event.payload.voteGroup, viewerId);
      const replaceGroup = (list: VoteGroup[]): VoteGroup[] => {
        const exists = list.some((g) => g.id === updated.id);
        return exists ? list.map((g) => (g.id === updated.id ? updated : g)) : [...list, updated];
      };

      return {
        ...state,
        overview: state.overview ? { ...state.overview, eventSeq: event.seq } : null,
        consensus: state.consensus
          ? { ...state.consensus, voteGroups: replaceGroup(state.consensus.voteGroups) }
          : null,
      };
    }

    case 'consensus.proposal.updated': {
      const updated = event.payload.proposal;
      const nextProposals = state.consensus
        ? mergeProposal(state.consensus.pendingProposals, updated, 'event')
        : [];

      return {
        ...state,
        overview: state.overview
          ? {
              ...state.overview,
              eventSeq: event.seq,
              negotiationSummary: {
                ...state.overview.negotiationSummary,
                pendingProposalCount: nextProposals.filter((p) => p.status === 'pending').length,
              },
            }
          : null,
        consensus: state.consensus
          ? { ...state.consensus, pendingProposals: nextProposals }
          : null,
        unreadAgreeCount: isSelfActor ? state.unreadAgreeCount : state.unreadAgreeCount + 1,
      };
    }

    case 'version.active.changed': {
      const { activeBranch, activeCommit, latestMainCommitId } = event.payload;
      const derivedBudget = deriveBudgetSummary(activeCommit.snapshot);

      const nextActivities = state.activities.map((item) =>
        item.activity.id === event.activityId
          ? {
              ...item,
              activity: {
                ...item.activity,
                activeBranch,
                activeCommitId: activeCommit.id,
                budgetCap: activeCommit.snapshot.budgetCap,
                latestMainCommitId,
                eventSeq: event.seq,
              },
              budgetSummary: derivedBudget,
              activeVersionLabel: activeCommit.versionLabel,
              activeShortHash: activeCommit.shortHash,
            }
          : item,
      );

      return {
        ...state,
        activities: nextActivities,
        overview: state.overview
          ? {
              ...state.overview,
              eventSeq: event.seq,
              activity: {
                ...state.overview.activity,
                activeBranch,
                activeCommitId: activeCommit.id,
                budgetCap: activeCommit.snapshot.budgetCap,
                latestMainCommitId,
                eventSeq: event.seq,
              },
              activeCommit,
              budgetSummary: derivedBudget,
            }
          : null,
        consensus: state.consensus
          ? {
              ...state.consensus,
              contingencyStatus: {
                ...state.consensus.contingencyStatus,
                activeBranch,
                hasPlanB: state.consensus.contingencyStatus.hasPlanB || activeBranch === 'plan-b',
              },
            }
          : null,
      };
    }

    case 'todo.list.synced': {
      const { todos, summary } = event.payload;
      const nextActivities = state.activities.map((item) =>
        item.activity.id === event.activityId
          ? { ...item, pendingTodoCount: summary.pendingCount }
          : item,
      );

      return {
        ...state,
        activities: nextActivities,
        todos,
        todoSummary: summary,
        bellBadgeCount: summary.pendingCount,
        overview: state.overview
          ? {
              ...state.overview,
              eventSeq: event.seq,
              todoSummary: summary,
            }
          : null,
      };
    }
  }
}
