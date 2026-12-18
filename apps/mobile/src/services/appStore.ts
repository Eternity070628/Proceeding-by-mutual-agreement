import { useSyncExternalStore } from 'react';
import {
  deriveBudgetSummary,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type FriendsOverview,
  type GroupOverview,
  type PendingProposal,
  type TodoItem,
  type TodoSummary,
  type UserProfile,
} from '@agree-then-go/domain';
import {
  cancelTodoReminders,
  subscribeInAppReminders,
  type InAppReminderEvent,
} from '../system/notifications';
import { ApiClientError, apiClient } from './apiClient';
import {
  applyRealtimeEventToState,
  clearActiveActivity,
  removeActivity,
  mergeProposal,
  INITIAL_APP_STORE_STATE,
  normalizeVoteGroupForViewer,
  type AppStoreState,
} from './realtimeReducer';
import { tokenStorage } from './tokenStorage';
import { RealtimeRoomManager } from './wsManager';

type Listener = () => void;

class AppStore {
  private state: AppStoreState = INITIAL_APP_STORE_STATE;
  private readonly listeners = new Set<Listener>();
  private session = 0;
  private selection = 0;
  private listRequest = 0;
  private snapshotRequest = 0;
  private todoRequest = 0;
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
        this.state = applyRealtimeEventToState(this.state, event);
        this.emit();
      },
      onActivityDeleted: (id) => { void this.handleActivityDeleted(id); },
      onResyncRequired: (activityId: string) => {
        if (this.state.activeActivityId === activityId) {
          const current = this.activityGuard(activityId);
          void this.refreshActiveActivity().catch(() => {
            if (current()) this.setState({ lastError: '活动同步失败，请刷新重试' });
          });
        }
      },
    });

    subscribeInAppReminders((reminder: InAppReminderEvent) => {
      const { user } = this.state;
      if (reminder.userId !== user?.id || !user.privacySettings.enableLocalNotifications) return;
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
      if (item.activity.id !== activeId || !overview || item.activity.eventSeq >= overview.eventSeq) return item;
      return this.state.activities.find((old) => old.activity.id === activeId) ?? item;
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
    const request = ++this.snapshotRequest;
    const todoRequest = ++this.todoRequest;
    const current = this.activityGuard(activityId);
    const valid = () => current() && request === this.snapshotRequest;
    const startSeq = this.wsManager.getLastSeq();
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
    const snapshot = await readSnapshot().catch(async (err: unknown) => {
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
    });
    if (!snapshot || !valid()) return;
    if (this.wsManager.getLastSeq() !== startSeq) return;
    const { overview, group, consensus, todoRes } = snapshot;

    const viewerId = this.state.user?.id ?? null;
    const normalizedOverview: ActivityOverview = {
      ...overview,
      activity: { ...overview.activity, budgetCap: overview.activeCommit.snapshot.budgetCap },
      budgetSummary: deriveBudgetSummary(overview.activeCommit.snapshot),
    };
    const normalizedConsensus: ConsensusOverview = {
      ...consensus,
      voteGroups: consensus.voteGroups.map((vg) => normalizeVoteGroupForViewer(vg, viewerId)),
    };

    const { todos, summary } = todoRequest === this.todoRequest ? todoRes : {
      todos: this.state.todos,
      summary: this.state.todoSummary,
    };
    this.wsManager.connect(token, activityId, normalizedOverview.eventSeq);
    this.setState({
      activities: this.state.activities.map((item) => item.activity.id === activityId ? {
        ...item,
        activity: normalizedOverview.activity,
        budgetSummary: normalizedOverview.budgetSummary,
        activeVersionLabel: overview.activeCommit.versionLabel,
        activeShortHash: overview.activeCommit.shortHash,
        pendingTodoCount: summary.pendingCount,
      } : item),
      overview: { ...normalizedOverview, todoSummary: summary },
      group,
      consensus: normalizedConsensus,
      todos,
      todoSummary: summary,
      bellBadgeCount: summary.pendingCount,
    });
  }

  public async refreshTodos(activityId: string): Promise<void> {
    const current = this.activityGuard(activityId);
    if (!current()) return;
    const request = ++this.todoRequest;
    const previous = this.state.todos;
    const { todos, summary } = await apiClient.getTodos(activityId);
    if (current() && request === this.todoRequest && previous === this.state.todos) {
      this.applyTodosSnapshot(todos, summary);
    }
  }

  private applyTodosSnapshot(todos: TodoItem[], summary: TodoSummary): void {
    const activeId = this.state.activeActivityId;
    const nextActivities = activeId
      ? this.state.activities.map((item) =>
          item.activity.id === activeId
            ? { ...item, pendingTodoCount: summary.pendingCount }
            : item,
        )
      : this.state.activities;

    this.setState({
      activities: nextActivities,
      todos,
      todoSummary: summary,
      bellBadgeCount: summary.pendingCount,
      overview: this.state.overview ? { ...this.state.overview, todoSummary: summary } : null,
    });
  }

  public applyGroupPatch(patch: Partial<GroupOverview>): void {
    if (!this.state.group) {
      return;
    }
    this.setState({ group: { ...this.state.group, ...patch } });
  }

  public applyProposal(proposal: PendingProposal, source: 'created' | 'response'): void {
    const { consensus, activeActivityId } = this.state;
    if (!consensus || proposal.activityId !== activeActivityId) return;
    const pendingProposals = mergeProposal(consensus.pendingProposals, proposal, source);
    if (pendingProposals === consensus.pendingProposals) return;
    const { overview } = this.state;
    this.setState({
      consensus: { ...consensus, pendingProposals },
      overview: overview ? {
        ...overview,
        negotiationSummary: {
          ...overview.negotiationSummary,
          pendingProposalCount: pendingProposals.filter((p) => p.status === 'pending').length,
        },
      } : null,
    });
  }

  public applyConsensusPatch(patch: Partial<ConsensusOverview>): void {
    if (!this.state.consensus) {
      return;
    }
    this.setState({ consensus: { ...this.state.consensus, ...patch } });
  }

  private setState(partial: Partial<AppStoreState>): void {
    this.state = { ...this.state, ...partial };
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
