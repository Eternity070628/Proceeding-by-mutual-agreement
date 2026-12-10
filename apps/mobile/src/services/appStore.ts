import { useSyncExternalStore } from 'react';
import {
  deriveBudgetSummary,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type FriendsOverview,
  type GroupOverview,
  type TodoItem,
  type TodoSummary,
  type UserProfile,
} from '@agree-then-go/domain';
import { subscribeInAppReminders, type InAppReminderEvent } from '../system/notifications';
import { apiClient } from './apiClient';
import {
  applyRealtimeEventToState,
  EMPTY_TODO_SUMMARY,
  INITIAL_APP_STORE_STATE,
  normalizeVoteGroupForViewer,
  type AppStoreState,
} from './realtimeReducer';
import { tokenStorage } from './tokenStorage';
import { RealtimeRoomManager } from './wsManager';

type Listener = () => void;

/**
 * Global client store coordinating REST hydration, WebSocket room subscriptions,
 * cross-screen todo badge counts, and Single Source of Truth budget summaries.
 */
class AppStore {
  private state: AppStoreState = INITIAL_APP_STORE_STATE;
  private readonly listeners = new Set<Listener>();
  private readonly wsManager: RealtimeRoomManager;

  constructor() {
    this.wsManager = new RealtimeRoomManager({
      onStateChange: (wsStatus) => {
        this.setState({ wsStatus });
      },
      onEvent: (event: AnyRealtimeEvent) => {
        this.state = applyRealtimeEventToState(this.state, event);
        this.emit();
      },
      onResyncRequired: (activityId: string) => {
        if (this.state.activeActivityId === activityId) {
          void this.refreshActiveActivity();
        }
      },
    });

    subscribeInAppReminders((reminder: InAppReminderEvent) => {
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

  public async bootstrapSession(): Promise<void> {
    this.setState({ authStatus: 'loading', lastError: null });
    const savedToken = await tokenStorage.getToken();
    if (!savedToken) {
      apiClient.setToken(null);
      this.setState({ authStatus: 'unauthenticated', token: null, user: null });
      return;
    }

    apiClient.setToken(savedToken);
    try {
      const { user } = await apiClient.getMe();
      this.setState({ authStatus: 'authenticated', token: savedToken, user });
      await Promise.all([this.refreshFriends(), this.refreshActivities(true)]);
    } catch {
      await tokenStorage.clearToken();
      apiClient.setToken(null);
      this.setState({
        ...INITIAL_APP_STORE_STATE,
        authStatus: 'unauthenticated',
      });
    }
  }

  public async setAuthenticatedSession(token: string, user: UserProfile): Promise<void> {
    await tokenStorage.setToken(token);
    apiClient.setToken(token);
    this.setState({
      authStatus: 'authenticated',
      token,
      user,
      lastError: null,
    });
    await Promise.all([this.refreshFriends(), this.refreshActivities(true)]);
  }

  public async logout(): Promise<void> {
    this.wsManager.disconnect();
    await tokenStorage.clearToken();
    apiClient.setToken(null);
    this.state = {
      ...INITIAL_APP_STORE_STATE,
      authStatus: 'unauthenticated',
    };
    this.emit();
  }

  public setUser(user: UserProfile): void {
    this.setState({ user });
  }

  public setFriends(friends: FriendsOverview): void {
    this.setState({ friends });
  }

  public async refreshFriends(): Promise<FriendsOverview | null> {
    if (!this.state.token) {
      return null;
    }
    const friends = await apiClient.getFriends();
    this.setState({ friends });
    return friends;
  }

  public async refreshActivities(autoSelectFirst = false): Promise<void> {
    if (!this.state.token) {
      return;
    }
    const { activities } = await apiClient.listActivities();
    let nextActiveId = this.state.activeActivityId;
    const stillExists = nextActiveId
      ? activities.some((item) => item.activity.id === nextActiveId)
      : false;

    if (!stillExists) {
      nextActiveId = autoSelectFirst ? (activities[0]?.activity.id ?? null) : null;
    }

    this.setState({ activities, activeActivityId: nextActiveId });

    if (nextActiveId) {
      await this.selectActivity(nextActiveId);
    } else {
      this.wsManager.disconnect();
      this.setState({
        overview: null,
        group: null,
        consensus: null,
        todos: [],
        todoSummary: EMPTY_TODO_SUMMARY,
        bellBadgeCount: 0,
      });
    }
  }

  public async selectActivity(activityId: string): Promise<void> {
    this.setState({
      activeActivityId: activityId,
      unreadGroupCount: 0,
      unreadAgreeCount: 0,
      lastError: null,
    });

    await this.refreshActiveActivity();

    if (this.state.token && this.state.activeActivityId === activityId) {
      const seq = this.state.overview?.eventSeq ?? 0;
      this.wsManager.connect(this.state.token, activityId, seq);
    }
  }

  public async refreshActiveActivity(): Promise<void> {
    const activityId = this.state.activeActivityId;
    if (!activityId || !this.state.token) {
      return;
    }

    const [overview, group, consensus, todoRes] = await Promise.all([
      apiClient.getActivityOverview(activityId),
      apiClient.getGroup(activityId),
      apiClient.getConsensus(activityId),
      apiClient.getTodos(activityId),
    ]);

    const viewerId = this.state.user?.id ?? null;
    const normalizedOverview: ActivityOverview = {
      ...overview,
      budgetSummary: deriveBudgetSummary(overview.activeCommit.snapshot),
    };
    const normalizedConsensus: ConsensusOverview = {
      ...consensus,
      voteGroups: consensus.voteGroups.map((vg) => normalizeVoteGroupForViewer(vg, viewerId)),
    };

    this.wsManager.updateSeq(normalizedOverview.eventSeq);
    this.setState({
      overview: normalizedOverview,
      group,
      consensus: normalizedConsensus,
      todos: todoRes.todos,
      todoSummary: todoRes.summary,
      bellBadgeCount: todoRes.summary.pendingCount,
    });
  }

  public applyTodosSnapshot(todos: TodoItem[], summary: TodoSummary): void {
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
