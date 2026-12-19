import { useSyncExternalStore } from 'react';
import {
  deriveBudgetSummary,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type ConsensusWrite,
  type FriendsOverview,
  type GroupIntakeWrite,
  type GroupOverview,
  type UserProfile,
} from '@agree-then-go/domain';
import {
  cancelTodoReminders,
  pruneTodoReminders,
  subscribeInAppReminders,
  type InAppReminderEvent,
} from '../system/notifications';
import { ApiClientError, apiClient } from './apiClient';
import {
  applyConsensusWrite,
  applyIntakeWrite,
  applyRealtimeEventToState,
  applyTodoSnapshot,
  clearActiveActivity,
  removeActivity,
  INITIAL_APP_STORE_STATE,
  normalizeVoteGroupForViewer,
  type AppStoreState,
} from './realtimeReducer';
import { tokenStorage } from './tokenStorage';
import { RealtimeRoomManager } from './wsManager';

type Listener = () => void;
const SYNC_ERROR = '活动同步失败，正在重试';

class AppStore {
  private state: AppStoreState = INITIAL_APP_STORE_STATE;
  private readonly listeners = new Set<Listener>();
  private session = 0;
  private selection = 0;
  private listRequest = 0;
  private snapshotEvents: AnyRealtimeEvent[] | null = null;
  private readonly wsManager: RealtimeRoomManager;

  constructor() {
    this.wsManager = new RealtimeRoomManager({
      onStateChange: (wsStatus) => {
        this.setState({ wsStatus });
      },
      onEvent: (event: AnyRealtimeEvent) => {
        if (event.type === 'activity.deleted') {
          void this.handleActivityDeleted(event.activityId);
          return;
        }
        this.snapshotEvents?.push(event);
        const next = applyRealtimeEventToState(this.state, event);
        const confirmed = this.wsManager.getLastSeq();
        this.setState(next.overview && event.seq > confirmed
          ? { ...next, overview: { ...next.overview, eventSeq: confirmed } }
          : next);
      },
      onActivityDeleted: (id) => { void this.handleActivityDeleted(id); },
      onResyncRequired: async (activityId) => {
        if (this.state.activeActivityId === activityId) await this.refreshActiveActivity();
      },
      onResyncFailed: (activityId) => {
        if (this.state.activeActivityId === activityId) this.setState({ lastError: SYNC_ERROR });
      },
    });

    subscribeInAppReminders((reminder: InAppReminderEvent) => {
      const { user } = this.state;
      if (reminder.userId !== user?.id || !user.privacySettings.enableLocalNotifications) return;
      if (reminder.activityId === this.state.activeActivityId && this.state.overview &&
          !this.state.todos.some((item) => item.id === reminder.todoId && !item.done)) return;
      this.setState({
        inAppReminders: [reminder, ...this.state.inAppReminders].slice(0, 10),
      });
    });
  }

  public getState = (): AppStoreState => this.state;

  public subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public dismissInAppReminder(id: string): void {
    this.setState({
      inAppReminders: this.state.inAppReminders.filter((item) => item.id !== id),
    });
  }

  public markGroupRead(): void {
    if (this.state.unreadGroupCount > 0) {
      this.setState({ unreadGroupCount: 0 });
    }
  }

  public markAgreeRead(): void {
    if (this.state.unreadAgreeCount > 0) {
      this.setState({ unreadAgreeCount: 0 });
    }
  }

  private resetSession(status: 'loading' | 'unauthenticated'): number {
    this.session++;
    this.selection++;
    this.snapshotEvents = null;
    this.wsManager.disconnect();
    apiClient.setToken(null);
    this.setState({ ...INITIAL_APP_STORE_STATE, authStatus: status });
    return this.session;
  }

  public async bootstrapSession(): Promise<void> {
    const session = this.resetSession('loading');
    const savedToken = await tokenStorage.getToken();
    if (session !== this.session) return;
    if (!savedToken) {
      this.setState({ authStatus: 'unauthenticated' });
      return;
    }

    apiClient.setToken(savedToken);
    try {
      const { user } = await apiClient.getMe();
      if (session !== this.session) return;
      await this.loadSession(savedToken, user);
    } catch {
      if (session === this.session) await this.logout();
    }
  }

  public async setAuthenticatedSession(token: string, user: UserProfile): Promise<void> {
    const session = this.resetSession('loading');
    await tokenStorage.setToken(token);
    if (session === this.session) await this.loadSession(token, user);
  }

  private async loadSession(token: string, user: UserProfile): Promise<void> {
    apiClient.setToken(token);
    this.setState({ authStatus: 'authenticated', token, user });
    await Promise.all([
      this.refreshFriends(),
      this.refreshActivities(true),
      !user.privacySettings.enableLocalNotifications && this.disableReminders(user.id),
    ]);
  }

  public async logout(): Promise<void> {
    const userId = this.state.user?.id;
    const session = this.resetSession('unauthenticated');
    const [, cleared] = await Promise.all([
      tokenStorage.clearToken(),
      userId ? cancelTodoReminders(userId) : true,
    ]);
    if (!cleared && session === this.session) this.setState({ lastError: '部分系统提醒未能撤销' });
  }

  public async disableReminders(userId: string): Promise<boolean> {
    if (userId === this.state.user?.id) this.setState({ inAppReminders: [] });
    const cleared = await cancelTodoReminders(userId);
    if (!cleared && userId === this.state.user?.id) this.setState({ lastError: '部分系统提醒未能撤销' });
    return cleared;
  }

  public setUser(user: UserProfile): void {
    if (this.state.user?.id === user.id) this.setState({ user });
  }

  public setFriends(friends: FriendsOverview): void {
    this.setState({ friends });
  }

  public async refreshFriends(): Promise<FriendsOverview | null> {
    if (!this.state.token) {
      return null;
    }
    const session = this.session;
    const friends = await apiClient.getFriends();
    if (session !== this.session) return null;
    this.setState({ friends });
    return friends;
  }

  public async handleActivityDeleted(id: string): Promise<void> {
    const session = this.session;
    const userId = this.state.user?.id;
    if (!userId) return;
    if (id === this.state.activeActivityId) {
      this.selection++;
      this.wsManager.disconnect();
    }
    this.state = removeActivity(this.state, id);
    this.emit();
    const [cleared, refreshed] = await Promise.all([
      cancelTodoReminders(userId, id),
      this.refreshActivities(true).then(() => true, () => false),
    ]);
    if (session !== this.session) return;
    if (!cleared) this.setState({ lastError: '活动已删除，部分系统提醒未能撤销' });
    else if (!refreshed) this.setState({ lastError: '活动已删除，请稍后刷新活动列表' });
  }

  public async refreshActivities(autoSelectFirst = false): Promise<void> {
    if (!this.state.token) return;
    const session = this.session;
    const selection = this.selection;
    const request = ++this.listRequest;
    const { activities } = await apiClient.listActivities();
    if (session !== this.session || request !== this.listRequest || selection !== this.selection) return;

    const activeId = this.state.activeActivityId;
    const remaining = new Set(activities.map((item) => item.activity.id));
    const userId = this.state.user?.id;
    for (const { activity } of this.state.activities) {
      if (userId && !remaining.has(activity.id)) void cancelTodoReminders(userId, activity.id);
    }
    const overview = this.state.overview;
    const list = activities.map((item) => {
      if (item.activity.id !== activeId) return item;
      const current = overview && item.activity.eventSeq < overview.eventSeq
        ? this.state.activities.find((old) => old.activity.id === activeId) ?? item
        : item;
      return current.activity.eventSeq <= this.state.todoListSeq
        ? { ...current, pendingTodoCount: this.state.todoSummary.pendingCount }
        : current;
    });
    if (activeId && remaining.has(activeId)) {
      this.setState({ activities: list });
      await this.refreshActiveActivity();
      return;
    }
    this.selection++;
    this.wsManager.disconnect();
    this.setState({ ...clearActiveActivity(this.state), activities: list });
    if (autoSelectFirst && list[0]) await this.selectActivity(list[0].activity.id);
  }

  // Capture the selection, including A → B → A and logout followed by the same login.
  public activityGuard(id: string): () => boolean {
    const selection = this.selection;
    const token = this.state.token;
    return () => selection === this.selection && !!token && this.state.token === token &&
      this.state.activeActivityId === id;
  }

  public async selectActivity(activityId: string): Promise<void> {
    if (!this.state.token) return;
    this.selection++;
    if (this.state.activeActivityId !== activityId) {
      this.wsManager.disconnect();
      this.setState({ ...clearActiveActivity(this.state), activeActivityId: activityId, lastError: null });
    }
    await this.refreshActiveActivity();
  }

  public async refreshActiveActivity(): Promise<void> {
    const { activeActivityId: activityId, token } = this.state;
    if (!activityId || !token) return;
    // The buffer also identifies the current request. Superseded reads cannot publish.
    const events: AnyRealtimeEvent[] = [];
    this.snapshotEvents = events;
    const current = this.activityGuard(activityId);
    const valid = () => current() && this.snapshotEvents === events;
    const startSeq = this.wsManager.getReceivedSeq();
    // Establish a sequence baseline first so changes during the other reads can be
    // detected on connect. A parallel overview could otherwise skip an unseen event.
    const readSnapshot = async () => {
      const overview = await apiClient.getActivityOverview(activityId);
      if (!valid() || overview.activity.id !== activityId || overview.eventSeq < startSeq) return;
      const [group, consensus, todoRes] = await Promise.all([
        apiClient.getGroup(activityId),
        apiClient.getConsensus(activityId),
        apiClient.getTodos(activityId),
      ]);
      return { overview, group, consensus, todoRes };
    };
    let snapshot: Awaited<ReturnType<typeof readSnapshot>>;
    try {
      snapshot = await readSnapshot();
      if (!snapshot || !valid()) return;
    } catch (err) {
      if (!valid()) return;
      if (err instanceof ApiClientError && err.code === 'RESOURCE_NOT_FOUND') {
        // A missing snapshot can also produce a 404. Confirm membership before removing the room.
        const { activities } = await apiClient.listActivities();
        if (!valid()) return;
        if (activities.some((item) => item.activity.id === activityId)) throw err;
        await this.handleActivityDeleted(activityId);
        return;
      }
      throw err;
    } finally {
      if (this.snapshotEvents === events) this.snapshotEvents = null;
    }
    const { overview, group, consensus, todoRes } = snapshot;

    const viewerId = this.state.user?.id ?? null;
    const normalizedOverview: ActivityOverview = {
      ...overview,
      activity: { ...overview.activity, budgetCap: overview.activeCommit.snapshot.budgetCap },
      budgetSummary: deriveBudgetSummary(overview.activeCommit.snapshot),
      negotiationSummary: {
        ...overview.negotiationSummary,
        pendingProposalCount: consensus.pendingProposals.filter((p) => p.status === 'pending').length,
      },
    };
    const normalizedConsensus: ConsensusOverview = {
      ...consensus,
      voteGroups: consensus.voteGroups.map((vg) => normalizeVoteGroupForViewer(vg, viewerId)),
    };

    // Older servers omit eventSeq. This read started after the overview, so it
    // covers at least that baseline, even if another todo request is pending.
    const withTodos = applyTodoSnapshot(this.state, {
      ...todoRes, eventSeq: todoRes.eventSeq ?? overview.eventSeq,
    });
    if (withTodos.todoListSeq < overview.eventSeq) {
      throw new Error('待办清单落后于活动快照，请刷新重试');
    }
    const groupSeq = group.eventSeq ?? overview.eventSeq;
    const keepIntake = this.state.intakeSeq > groupSeq ? this.state.group : null;
    let next: AppStoreState = {
      ...withTodos,
      consensusWrites: {},
      voteListSeq: consensus.eventSeq,
      activities: withTodos.activities.map((item) => item.activity.id === activityId ? {
        ...item,
        activity: normalizedOverview.activity,
        budgetSummary: normalizedOverview.budgetSummary,
        activeVersionLabel: overview.activeCommit.versionLabel,
        activeShortHash: overview.activeCommit.shortHash,
        pendingTodoCount: withTodos.todoSummary.pendingCount,
      } : item),
      overview: { ...normalizedOverview, todoSummary: withTodos.todoSummary },
      group: keepIntake ? { ...group, groupIntake: keepIntake.groupIntake } : group,
      intakeSeq: Math.max(this.state.intakeSeq, groupSeq),
      consensus: normalizedConsensus,
    };
    // The manager has already checked room identity and monotonic delivery.
    // Only replay the suffix missing from the snapshot, without double-counting unread events.
    for (const event of events) {
      if (event.seq > overview.eventSeq) next = applyRealtimeEventToState(next, event);
    }
    // A write may have completed over HTTP alone while the snapshot was in flight.
    for (const write of Object.values(this.state.consensusWrites)) {
      next = applyConsensusWrite(next, write);
    }
    this.wsManager.connect(token, activityId, next.overview?.eventSeq ?? overview.eventSeq);
    this.setState({
      ...next,
      wsStatus: this.wsManager.getState(),
      lastError: this.state.lastError === SYNC_ERROR ? null : this.state.lastError,
      unreadAgreeCount: this.state.unreadAgreeCount,
      unreadGroupCount: this.state.unreadGroupCount,
    });
  }

  public async refreshTodos(activityId: string): Promise<void> {
    const current = this.activityGuard(activityId);
    if (!current()) return;
    const previous = this.state;
    const snapshot = await apiClient.getTodos(activityId);
    if (!current()) return;
    // Unversioned responses cannot supersede a concurrent update.
    if (snapshot.eventSeq === undefined && previous.todos !== this.state.todos) return;
    const next = applyTodoSnapshot(this.state, {
      ...snapshot, eventSeq: snapshot.eventSeq ?? previous.todoListSeq,
    });
    if (next !== this.state) this.setState(next);
  }

  public applyIntakeResponse(write: GroupIntakeWrite): void {
    const next = applyIntakeWrite(this.state, write);
    if (next !== this.state) this.setState(next);
  }

  public applyGroupPatch(patch: Pick<GroupOverview, 'messages'>): void {
    if (!this.state.group) {
      return;
    }
    this.setState({ group: { ...this.state.group, ...patch } });
  }

  public applyConsensusResponse(write: ConsensusWrite): void {
    const next = applyConsensusWrite(this.state, write);
    if (next === this.state) return;
    this.state = next;
    this.emit();
  }

  private setState(partial: Partial<AppStoreState>): void {
    const next = { ...this.state, ...partial };
    const { activeActivityId, user } = next;
    // Only reconcile a published list, never the empty placeholder during a room switch.
    if (activeActivityId && user && next.overview && next.todos !== this.state.todos) {
      const pending = new Set(next.todos.filter((todo) => !todo.done).map((todo) => todo.id));
      next.inAppReminders = next.inAppReminders.filter((item) =>
        item.userId !== user.id || item.activityId !== activeActivityId || pending.has(item.todoId));
      const session = this.session;
      void pruneTodoReminders(user.id, activeActivityId, pending).then((cleared) => {
        if (!cleared && session === this.session) this.setState({ lastError: '部分系统提醒未能撤销' });
      });
    }
    this.state = next;
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const appStore = new AppStore();

export function useAppStore(): AppStoreState;
export function useAppStore<T>(selector: (state: AppStoreState) => T): T;
export function useAppStore<T>(selector?: (state: AppStoreState) => T): T | AppStoreState {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getState);
  return selector ? selector(snapshot) : snapshot;
}
