import {
  deriveBudgetSummary,
  type ActivityListItem,
  type ActivityMember,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type ConsensusWrite,
  type FriendsOverview,
  type GroupIntakeWrite,
  type GroupOverview,
  type TodoItem,
  type TodoSnapshot,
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
  // Member reads and joins can lead the contiguous room cursor.
  rosterSeq: number;
  group: GroupOverview | null;
  intakeSeq: number;
  consensus: ConsensusOverview | null;
  // Latest changes per entity since the full snapshot, independent of the WS cursor.
  consensusWrites: Record<string, ConsensusWrite>;
  voteListSeq: number;
  todoListSeq: number;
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
  rosterSeq: 0,
  group: null,
  intakeSeq: 0,
  consensus: null,
  consensusWrites: {},
  voteListSeq: 0,
  todoListSeq: 0,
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
    rosterSeq: 0,
    group: null,
    intakeSeq: 0,
    consensus: null,
    consensusWrites: {},
    voteListSeq: 0,
    todoListSeq: 0,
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

/** A start or answer response may arrive after the next member has already answered. */
export function applyIntakeWrite(state: AppStoreState, write: GroupIntakeWrite): AppStoreState {
  if (!state.group || write.groupIntake.activityId !== state.activeActivityId ||
      !Number.isSafeInteger(write.eventSeq) || write.eventSeq <= state.intakeSeq) return state;
  return {
    ...state,
    intakeSeq: write.eventSeq,
    group: { ...state.group, groupIntake: write.groupIntake },
  };
}

/** A todo read covers only the list. Other room events must still reach the reducer. */
export function applyTodoSnapshot(state: AppStoreState, snapshot: TodoSnapshot): AppStoreState {
  const { eventSeq, todos, summary } = snapshot;
  if (!Number.isSafeInteger(eventSeq) || eventSeq < state.todoListSeq) return state;
  return {
    ...state,
    todoListSeq: eventSeq,
    todos,
    todoSummary: summary,
    bellBadgeCount: summary.pendingCount,
    activities: state.activities.map((item) => item.activity.id === state.activeActivityId
      ? { ...item, pendingTodoCount: summary.pendingCount }
      : item),
    overview: state.overview ? { ...state.overview, todoSummary: summary } : null,
  };
}

/** HTTP and WebSocket share one server sequence for each mutation. */
export function applyConsensusWrite(state: AppStoreState, write: ConsensusWrite): AppStoreState {
  const { consensus, consensusWrites } = state;
  if (!consensus || !Number.isSafeInteger(write.eventSeq)) return state;
  const key = 'voteGroup' in write ? 'vote:' + write.voteGroup.id : 'proposal:' + write.proposal.id;
  if (write.eventSeq <= consensus.eventSeq || write.eventSeq <= (consensusWrites[key]?.eventSeq ?? 0)) {
    return state;
  }
  const nextWrites = { ...consensusWrites, [key]: write };
  if ('voteGroup' in write) {
    if (write.eventSeq <= state.voteListSeq) return state;
    const updated = normalizeVoteGroupForViewer(write.voteGroup, state.user?.id ?? null);
    const groups = consensus.voteGroups;
    const voteGroups = groups.some((g) => g.id === updated.id)
      ? groups.map((g) => g.id === updated.id ? updated : g)
      : [...groups, updated];
    return { ...state, consensusWrites: nextWrites, consensus: { ...consensus, voteGroups } };
  }

  const { proposal } = write;
  if (proposal.activityId !== state.activeActivityId) return state;
  const list = consensus.pendingProposals;
  const pendingProposals = list.some((p) => p.id === proposal.id)
    ? list.map((p) => p.id === proposal.id ? proposal : p)
    : [proposal, ...list];
  return {
    ...state,
    consensusWrites: nextWrites,
    consensus: { ...consensus, pendingProposals },
    overview: state.overview ? {
      ...state.overview,
      negotiationSummary: {
        ...state.overview.negotiationSummary,
        pendingProposalCount: pendingProposals.filter((p) => p.status === 'pending').length,
      },
    } : null,
  };
}

export function memberCounts(members: readonly ActivityMember[]) {
  return { memberCount: members.length, confirmedCount: members.filter((m) => m.confirmed).length };
}

/** Pure reducer applying authoritative WebSocket events to the client global state. */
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
      const roster = state.overview?.members ?? state.group?.members ?? state.consensus?.members;
      if (!roster) return state;
      const members = roster.some((item) => item.userId === joined.userId) ? roster : [...roster, joined];

      return {
        ...state,
        rosterSeq: Math.max(state.rosterSeq, event.seq),
        activities: state.activities.map((item) => item.activity.id === event.activityId
          ? { ...item, ...memberCounts(members) } : item),
        overview: state.overview ? { ...state.overview, eventSeq: event.seq, members } : null,
        group: state.group ? { ...state.group, members } : null,
        consensus: state.consensus ? { ...state.consensus, members } : null,
      };
    }

    case 'group.intake.updated': {
      const next = applyIntakeWrite(state, { ...event.payload, eventSeq: event.seq });
      return {
        ...next,
        overview: state.overview ? { ...state.overview, eventSeq: event.seq } : null,
      };
    }

    case 'consensus.conflicts.updated': {
      const normalizedGroups = event.payload.voteGroups.map((vg) => {
        const newer = state.consensusWrites['vote:' + vg.id];
        const group = newer && 'voteGroup' in newer && newer.eventSeq > event.seq ? newer.voteGroup : vg;
        return normalizeVoteGroupForViewer(group, viewerId);
      });
      const conflicts = event.payload.conflicts;

      return {
        ...state,
        voteListSeq: event.seq,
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
        consensus: state.consensus && event.seq > state.consensus.eventSeq
          ? { ...state.consensus, conflicts, voteGroups: normalizedGroups }
          : state.consensus,
        unreadAgreeCount: isSelfActor ? state.unreadAgreeCount : state.unreadAgreeCount + 1,
      };
    }

    case 'consensus.vote.changed':
    case 'consensus.proposal.updated': {
      const next = applyConsensusWrite(state, event.type === 'consensus.vote.changed'
        ? { voteGroup: event.payload.voteGroup, eventSeq: event.seq }
        : { proposal: event.payload.proposal, eventSeq: event.seq });
      return {
        ...next,
        overview: next.overview ? { ...next.overview, eventSeq: event.seq } : null,
        unreadAgreeCount: event.type === 'consensus.proposal.updated' && !isSelfActor
          ? state.unreadAgreeCount + 1
          : state.unreadAgreeCount,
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
              commitError: undefined,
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
              commitError: undefined,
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
      const next = applyTodoSnapshot(state, { ...event.payload, eventSeq: event.seq });
      return {
        ...next,
        overview: next.overview ? { ...next.overview, eventSeq: event.seq } : null,
      };
    }
  }
}
