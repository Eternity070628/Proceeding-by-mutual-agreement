import Module from 'node:module';
import {
  createInitialPlanSnapshot, createPlanCommit, DEFAULT_PRIVACY_SETTINGS, deriveBudgetSummary,
} from '@agree-then-go/domain';
import type {
  ActivityListItem, ActivityMember, ActivityOverview, GroupIntakeState, PendingProposal, TodoItem, UserProfile, VoteGroup,
} from '@agree-then-go/domain';

function stub(name: string, exports: object) {
  const path = require.resolve(name);
  const mod = new Module(path);
  mod.exports = exports;
  mod.loaded = true;
  require.cache[path] = mod;
}

export class TestSocket {
  static latest: TestSocket;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  closed = false;
  constructor(public url: string) {
    TestSocket.latest = this;
  }
  close() { this.closed = true; }
  event(seq: number, type: string, payload: object, activityId = 'B', actorId = 'peer') {
    const event = { seq, type, activityId, actorId, payload };
    this.onmessage?.({ data: JSON.stringify({ type: 'event', event }) });
  }
}

type NativeRequest = { identifier: string; content: { data: Record<string, string> } };
export const scheduled = new Map<string, NativeRequest>();
let serial = 0;

stub('expo-constants', {});
stub('expo-clipboard', {});
export const appState = { onChange: (_state: string) => {} };
stub('react-native', {
  Platform: { OS: 'android' },
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appState.onChange = listener;
    },
  },
});
stub('expo-secure-store', { setItemAsync: async () => {}, deleteItemAsync: async () => {} });
stub('expo-notifications', {
  SchedulableTriggerInputTypes: { TIME_INTERVAL: 'timeInterval' },
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  getAllScheduledNotificationsAsync: async () => [...scheduled.values()],
  cancelScheduledNotificationAsync: async (id: string) => scheduled.delete(id),
  scheduleNotificationAsync: async ({ content }: NativeRequest) => {
    const identifier = String(++serial);
    scheduled.set(identifier, { identifier, content });
    return identifier;
  },
});
Object.assign(globalThis, { WebSocket: TestSocket });

export const user = {
  id: 'alice', privacyRevision: 0,
  privacyRevisions: {
    enableLocalNotifications: 0, enableSystemCalendarSync: 0, enableAiPreferenceLearning: 0, shareScheduleWithGroup: 0,
  },
  privacySettings: { ...DEFAULT_PRIVACY_SETTINGS },
} as UserProfile;

export function privacyWrite(
  previous: UserProfile, key: keyof UserProfile['privacySettings'], value: boolean,
): UserProfile {
  const revision = previous.privacyRevision + 1;
  return {
    ...previous, privacyRevision: revision,
    privacyRevisions: { ...previous.privacyRevisions, [key]: revision },
    privacySettings: { ...previous.privacySettings, [key]: value },
  };
}
const createdAt = '2026-01-01T00:00:00.000Z';
export const proposal: PendingProposal = {
  targetBranch: 'main', baseCommitId: 'commit-B',
  id: 'proposal', activityId: 'B', status: 'pending', approverIds: [], updatedAt: createdAt,
  title: '提案', summary: '调整预算', proposedPatch: { budgetCap: 300 }, rejectedIds: [],
  requiredMemberIds: [user.id, 'peer'], mergedCommitId: null, createdBy: user.id, createdAt,
};

export function voteGroup(voterIds: string[], id = 'group'): VoteGroup {
  return {
    id, title: '集合时段', exclusive: true, totalVotes: voterIds.length,
    options: [
      { id: 'am', label: '上午', voterIds, voterNames: voterIds, count: voterIds.length, selectedByMe: false },
      { id: 'pm', label: '下午', voterIds: [], voterNames: [], count: 0, selectedByMe: false },
    ],
  };
}

export function chat(...seqs: number[]) {
  return { messages: seqs.map((seq) => ({ id: String(seq), activityId: 'B' })) };
}

export function intake(completedMemberIds: string[]): GroupIntakeState {
  return {
    id: 'round', activityId: 'B', questions: [], completedMemberIds,
    status: completedMemberIds.length === 2 ? 'completed' : 'active',
    requiredMemberIds: [user.id, 'peer'], createdAt, updatedAt: createdAt,
  };
}

export function member(userId: string, confirmed: boolean, activityId = 'B'): ActivityMember {
  return {
    activityId, userId, nickname: userId, avatarColor: 'blue', role: userId === user.id ? 'owner' : 'member',
    confirmed, constraints: null, joinedAt: createdAt,
  };
}

export function overview(id: string, eventSeq: number, budgetCap = 200) {
  const snapshot = createInitialPlanSnapshot({ title: id, dateLabel: '周末', memberCount: 2, budgetCap });
  const activeCommit = createPlanCommit({
    id: 'commit-' + id, snapshot, versionLabel: 'v1', branchName: 'main', parentId: null,
    authorId: user.id, authorName: '甲', createdAt, message: '创建', previousSnapshot: null,
    provenance: { source: 'user', updatedAt: createdAt },
  });
  return {
    activity: {
      id, eventSeq, budgetCap, title: id, dateLabel: '周末', category: 'outing', city: '杭州',
      inviteCode: 'code', ownerId: user.id, activeBranch: 'main', activeCommitId: activeCommit.id,
      latestMainCommitId: activeCommit.id, createdAt,
    },
    activeCommit, eventSeq, members: [member(user.id, true, id), member('peer', false, id)],
    weather: null, budgetSummary: deriveBudgetSummary(snapshot),
    todoSummary: { pendingCount: 1, soonCount: 0, doneCount: 0, nextReminder: null },
    negotiationSummary: {
      hardConflictCount: 0, compatibleDiffCount: 0, missingInfoCount: 0,
      openVoteGroupCount: 0, pendingProposalCount: 0,
    },
  } satisfies ActivityOverview;
}

export function listItem(id: string): ActivityListItem {
  const { activity, activeCommit, budgetSummary } = overview(id, 3);
  return {
    activity, budgetSummary, memberCount: 2, confirmedCount: 1, pendingTodoCount: 1,
    activeVersionLabel: activeCommit.versionLabel, activeShortHash: activeCommit.shortHash,
  };
}

export function todo(activityId: string): TodoItem {
  return { id: 'todo-' + activityId, activityId, title: '待办', remindOffset: '15分钟' } as TodoItem;
}

export function todoSnapshot(activityId: string, eventSeq: number, ...ids: string[]) {
  const todos = ids.map((id) => ({ ...todo(activityId), id }));
  return {
    eventSeq,
    todos,
    summary: {
      pendingCount: todos.length, soonCount: 0, doneCount: 0, nextReminder: todos[0] ?? null,
    },
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
