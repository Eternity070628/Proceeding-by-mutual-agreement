import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  deriveBudgetSummary,
  type ActivityListItem,
  type ActivityOverview,
  type AnyRealtimeEvent,
  type ConsensusOverview,
  type ConsensusWrite,
  type FriendsOverview,
  type GroupIntakeWrite,
  type GroupOverview,
  type PrivacySettings,
  type UserProfile,
} from '@agree-then-go/domain';
import {
  cancelTodoReminders,
  pruneTodoReminders,
  scheduledTodoActivities,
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
  memberCounts,
  normalizeVoteGroupForViewer,
  type AppStoreState,
} from './realtimeReducer';
import { tokenStorage } from './tokenStorage';
import { RealtimeRoomManager } from './wsManager';

type Listener = () => void;
const SYNC_ERROR = '活动同步失败，正在重试';
const ACTIVITY_LOAD_ERROR = '活动数据加载失败，请刷新重试';
const FRIENDS_LOAD_ERROR = '好友数据加载失败，请刷新重试';
const NOTIFICATIONS = 'enableLocalNotifications';

function isInvalidSession(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 401 || error.code === 'AUTH_TOKEN_INVALID');
}

class AppStore {
  private state: AppStoreState = INITIAL_APP_STORE_STATE;
  private readonly listeners = new Set<Listener>();
  private session = 0;
  private selection = 0;
  private listRequest = 0;
  private readonly privacyWrites = new Map<keyof PrivacySettings, { requested: number; applied: number }>();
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
      onNotificationsDisabled: (revision) => {
        const user = this.state.user;
        if (!user || revision <= user.privacyRevisions[NOTIFICATIONS]) return;
        void this.applyUser({
          ...user, privacyRevision: revision,
          privacyRevisions: { ...user.privacyRevisions, [NOTIFICATIONS]: revision },
          privacySettings: { ...user.privacySettings, [NOTIFICATIONS]: false },
        });
      },
      onResyncRequired: async (activityId) => {
        if (this.state.activeActivityId === activityId) await this.refreshActiveActivity();
      },
      onResyncFailed: (activityId) => {
        if (this.state.activeActivityId === activityId) this.setState({ lastError: SYNC_ERROR });
      },
    });

    AppState.addEventListener('change', (state) => {
      if (state === 'active') void this.refreshPrivacy();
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
    this.privacyWrites.clear();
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
    } catch (error) {
      if (session !== this.session) return;
      if (isInvalidSession(error)) {
        await this.logout();
        return;
      }
      // An unverified token stays in secure storage only, ready for a later retry.
      apiClient.setToken(null);
      this.setState({ authStatus: 'unauthenticated', lastError: '登录状态暂时无法验证，请联网后重试' });
    }
  }

  public async setAuthenticatedSession(token: string, user: UserProfile): Promise<void> {
    const session = this.resetSession('loading');
    await tokenStorage.setToken(token);
    if (session === this.session) await this.loadSession(token, user);
  }

  private async loadSession(token: string, user: UserProfile): Promise<void> {
    const session = this.session;
    apiClient.setToken(token);
    this.setState({ authStatus: 'authenticated', token, user });
    const [friends, activities] = await Promise.allSettled([
      this.refreshFriends(),
      this.loadActivities(true, 'refresh'),
      !user.privacySettings.enableLocalNotifications && this.disableReminders(user.id),
    ]);
    if (session !== this.session) return;
    for (const result of [friends, activities]) {
      if (result.status === 'rejected' && isInvalidSession(result.reason)) {
        await this.logout();
        throw result.reason;
      }
    }
    if (activities.status === 'rejected') this.setState({ lastError: ACTIVITY_LOAD_ERROR });
    else if (friends.status === 'rejected') this.setState({ lastError: FRIENDS_LOAD_ERROR });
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
    const session = this.session;
    if (userId === this.state.user?.id) this.setState({ inAppReminders: [] });
    const cleared = await cancelTodoReminders(userId);
    if (!cleared && session === this.session && userId === this.state.user?.id) {
      this.setState({ lastError: '部分系统提醒未能撤销' });
    }
    return cleared;
  }

  public async setUser(user: UserProfile): Promise<void> {
    await this.applyUser(user, { profile: true });
  }

  // A full profile can be newer for one setting and stale for another.
  private async applyUser(
    incoming: UserProfile,
    options: { profile?: boolean; verified?: boolean; retryCleanup?: boolean } = {},
  ): Promise<boolean> {
    const current = this.state.user;
    if (current?.id !== incoming.id) return false;
    const privacySettings = { ...current.privacySettings };
    const privacyRevisions = { ...current.privacyRevisions };
    let confirmEnable = false;
    for (const key of Object.keys(privacyRevisions) as (keyof PrivacySettings)[]) {
      const revision = incoming.privacyRevisions[key];
      if (revision <= privacyRevisions[key]) continue;
      // A delayed profile or unrelated PATCH can also carry an obsolete opt-in.
      if (key === NOTIFICATIONS && !options.verified && incoming.privacySettings[key] &&
          !privacySettings[key]) {
        confirmEnable = true;
        continue;
      }
      privacyRevisions[key] = revision;
      privacySettings[key] = incoming.privacySettings[key];
    }
    const privacyRevision = Math.max(current.privacyRevision, incoming.privacyRevision);
    const revoked = !privacySettings[NOTIFICATIONS] &&
      (options.retryCleanup || privacyRevisions[NOTIFICATIONS] > current.privacyRevisions[NOTIFICATIONS]);
    const user = {
      ...(options.profile ? incoming : current), privacySettings, privacyRevisions, privacyRevision,
    };
    this.setState({ user, ...(revoked ? { inAppReminders: [] } : {}) });
    if (confirmEnable) await this.refreshPrivacy();
    return revoked && !confirmEnable ? this.disableReminders(user.id) : true;
  }

  /** A failed or superseded read cannot authorize a new reminder. */
  public async refreshPrivacy(): Promise<boolean> {
    const session = this.session;
    if (!this.state.user) return false;
    try {
      const { user } = await apiClient.getMe();
      if (session !== this.session || user.id !== this.state.user?.id) return false;
      await this.applyUser(user, { verified: true, retryCleanup: true });
      return session === this.session &&
        user.privacySettings[NOTIFICATIONS] === this.state.user?.privacySettings[NOTIFICATIONS] &&
        user.privacyRevisions[NOTIFICATIONS] === this.state.user?.privacyRevisions[NOTIFICATIONS];
    } catch {
      return false;
    }
  }

  private async savePrivacySetting(
    key: keyof PrivacySettings, value: boolean, revision: number, current: () => boolean,
  ): Promise<UserProfile | null> {
    for (let attempt = 0; current(); attempt++) {
      try {
        const { user } = await apiClient.updateMe({
          privacySettings: { [key]: value }, privacyRevision: revision,
        });
        return user;
      } catch (error) {
        if (!current()) return null;
        if (!(error instanceof ApiClientError) || error.status !== 409 ||
            (error.field !== 'privacySettings.' + key && error.field !== 'privacyRevision')) throw error;
        const { user } = await apiClient.getMe();
        if (!current() || user.id !== this.state.user?.id) return null;
        // Never replay a stale opt-in against a newer choice from another session.
        if (value || !user.privacySettings[key]) return user;
        if (attempt >= 3) throw error;
        revision = user.privacyRevisions?.[key] ?? user.privacyRevision;
      }
    }
    return null;
  }

  public async updatePrivacySetting(
    key: keyof PrivacySettings,
    value: boolean,
    beforeWrite?: () => Promise<void>,
  ): Promise<'updated' | 'superseded' | 'cleanupFailed' | 'conflict' | 'unverified'> {
    const initial = this.state.user;
    if (!initial) return 'superseded';
    const userId = initial.id;
    const revision = initial.privacyRevisions?.[key] ?? initial.privacyRevision;
    const order = this.privacyWrites.get(key) ?? { requested: 0, applied: 0 };
    this.privacyWrites.set(key, order);
    const write = ++order.requested;
    const sameSession = () => this.privacyWrites.get(key) === order;
    const latest = () => sameSession() && order.requested === write;
    // A permission prompt can outlive both the toggle and the login session.
    if (beforeWrite) await beforeWrite();
    let user = await this.savePrivacySetting(key, value, revision, latest);
    if (user && latest() && key === NOTIFICATIONS && value && user.privacySettings[key]) {
      // The PATCH may have committed before another session opted out, yet arrived later.
      try {
        user = (await apiClient.getMe()).user;
      } catch {
        return latest() ? 'unverified' : 'superseded';
      }
    }
    const current = this.state.user;
    if (!user || !sameSession() || write <= order.applied || user.id !== userId || current?.id !== userId) {
      return 'superseded';
    }
    // A later attempt may fail. Never discard a confirmed opt-out until a newer write succeeds.
    if (!latest() && user.privacySettings[key]) return 'superseded';
    order.applied = write;
    const cleared = await this.applyUser(user, {
      verified: key === NOTIFICATIONS && value, retryCleanup: key === NOTIFICATIONS && !value,
    });
    if (!latest()) return 'superseded';
    if (!cleared && key === NOTIFICATIONS) return 'cleanupFailed';
    return this.state.user?.privacySettings[key] === value ? 'updated' : 'conflict';
  }

  public setFriends(friends: FriendsOverview): void {
    this.setState({
      friends,
      lastError: this.state.lastError === FRIENDS_LOAD_ERROR ? null : this.state.lastError,
    });
  }

  public async refreshFriends(): Promise<FriendsOverview | null> {
    if (!this.state.token) {
      return null;
    }
    const session = this.session;
    const friends = await apiClient.getFriends();
    if (session !== this.session) return null;
    this.setFriends(friends);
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
      this.loadActivities(true, 'deletion').then(() => true, () => false),
    ]);
    if (session !== this.session) return;
    if (!cleared) this.setState({ lastError: '活动已删除，部分系统提醒未能撤销' });
    else if (!refreshed) this.setState({ lastError: '活动已删除，请稍后刷新活动列表' });
  }

  public async refreshActivities(autoSelectFirst = false): Promise<void> {
    await Promise.all([this.loadActivities(autoSelectFirst, 'refresh'), this.refreshPrivacy()]);
  }

  private async loadActivities(autoSelectFirst: boolean, reason: 'refresh' | 'deletion'): Promise<void> {
    if (!this.state.token) return;
    const session = this.session;
    const selection = this.selection;
    const request = ++this.listRequest;
    const { activities } = await apiClient.listActivities();
    if (session !== this.session || request !== this.listRequest || selection !== this.selection) return;

    const activeId = this.state.activeActivityId;
    const remaining = new Set(activities.map((item) => item.activity.id));
    const previous = this.state.activities;
    const overview = this.state.overview;
    const list = activities.map((item) => {
      if (item.activity.id !== activeId) return item;
      const current = overview && item.activity.eventSeq < overview.eventSeq
        ? this.state.activities.find((old) => old.activity.id === activeId) ?? item
        : item;
      const seq = current.activity.eventSeq;
      return {
        ...current,
        ...(overview && seq < this.state.rosterSeq ? memberCounts(overview.members) : {}),
        pendingTodoCount: seq <= this.state.todoListSeq
          ? this.state.todoSummary.pendingCount : current.pendingTodoCount,
      };
    });
    let activeRead: Promise<void> | undefined;
    if (activeId && remaining.has(activeId)) {
      this.setState({ activities: list });
      activeRead = this.refreshActiveActivity();
    } else {
      this.selection++;
      this.wsManager.disconnect();
      this.setState({ ...clearActiveActivity(this.state), activities: list });
      if (autoSelectFirst && list[0]) activeRead = this.selectActivity(list[0].activity.id);
    }
    // A deletion event already cancelled its own room. Limit that follow-up to known rooms.
    const known = reason === 'deletion' ? new Set(previous.map((item) => item.activity.id)) : undefined;
    await Promise.all([activeRead, this.reconcileInactiveReminders(list, known)]);
    if (session === this.session && request === this.listRequest && this.state.lastError === ACTIVITY_LOAD_ERROR) {
      this.setState({ lastError: null });
    }
  }

  private async reconcileInactiveReminders(
    activities: ActivityListItem[], known?: ReadonlySet<string>,
  ): Promise<void> {
    const { user, activeActivityId } = this.state;
    if (!user?.privacySettings.enableLocalNotifications) return;
    const session = this.session;
    const selection = this.selection;
    const request = this.listRequest;
    const current = () => session === this.session && selection === this.selection && request === this.listRequest;
    const scheduled = await scheduledTodoActivities(user.id);
    if (!current()) return;
    if (!scheduled) this.setState({ lastError: '无法核对系统提醒，请稍后刷新' });
    const rooms = scheduled ?? new Set<string>();
    for (const reminder of this.state.inAppReminders) {
      if (reminder.userId === user.id) rooms.add(reminder.activityId);
    }
    const byId = new Map(activities.map((item) => [item.activity.id, item]));
    await Promise.all([...rooms].map(async (id) => {
      if (id === activeActivityId) return;
      const item = byId.get(id);
      if (!item && known && !known.has(id)) return;
      const pending = new Set<string>();
      if (item && item.pendingTodoCount > 0) {
        // A nonzero count cannot tell us which specific reminders are obsolete.
        try {
          const snapshot = await apiClient.getTodos(id);
          if (!current() || !Number.isSafeInteger(snapshot.eventSeq) ||
              snapshot.eventSeq < item.activity.eventSeq) return;
          for (const todo of snapshot.todos) {
            if (todo.activityId !== id) return;
            if (!todo.done) pending.add(todo.id);
          }
        } catch {
          return; // Keep unverified jobs until the next successful refresh.
        }
      }
      const reminders = this.state.inAppReminders.filter((reminder) =>
        reminder.userId !== user.id || reminder.activityId !== id || pending.has(reminder.todoId));
      if (reminders.length !== this.state.inAppReminders.length) this.setState({ inAppReminders: reminders });
      const cleared = await pruneTodoReminders(user.id, id, pending);
      if (!cleared && current()) this.setState({ lastError: '部分系统提醒未能撤销' });
    }));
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
    const initialRoster = this.state.overview?.members;
    const initialRosterSeq = this.state.rosterSeq;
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

    // A member can join between the overview and the later group/consensus reads.
    let latestRoster: Pick<ActivityOverview, 'eventSeq' | 'members'> = overview;
    for (const read of [group, consensus]) {
      if (read.eventSeq > latestRoster.eventSeq && read.members) latestRoster = read;
    }
    // Compare at request start. Joins during the read are replayed below.
    const members = initialRoster && initialRosterSeq > latestRoster.eventSeq
      ? initialRoster : latestRoster.members;
    const viewerId = this.state.user?.id ?? null;
    const activeCommit = overview.commitError || overview.budgetSummary === null
      ? null
      : overview.activeCommit;
    const normalizedOverview: ActivityOverview = {
      ...overview,
      members,
      activeCommit,
      activity: activeCommit
        ? { ...overview.activity, budgetCap: activeCommit.snapshot.budgetCap }
        : overview.activity,
      budgetSummary: activeCommit ? deriveBudgetSummary(activeCommit.snapshot) : null,
      negotiationSummary: {
        ...overview.negotiationSummary,
        pendingProposalCount: consensus.pendingProposals.filter((p) => p.status === 'pending').length,
      },
    };
    const normalizedConsensus: ConsensusOverview = {
      ...consensus,
      members,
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
      rosterSeq: Math.max(initialRosterSeq, latestRoster.eventSeq),
      consensusWrites: {},
      voteListSeq: consensus.eventSeq,
      activities: withTodos.activities.map((item) => item.activity.id === activityId ? {
        ...item,
        activity: normalizedOverview.activity,
        ...memberCounts(normalizedOverview.members),
        budgetSummary: normalizedOverview.budgetSummary,
        commitError: overview.commitError,
        activeVersionLabel: activeCommit?.versionLabel ?? null,
        activeShortHash: activeCommit?.shortHash ?? null,
        pendingTodoCount: withTodos.todoSummary.pendingCount,
      } : item),
      overview: { ...normalizedOverview, todoSummary: withTodos.todoSummary },
      group: { ...group, members, groupIntake: keepIntake ? keepIntake.groupIntake : group.groupIntake },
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
      lastError: this.state.lastError === SYNC_ERROR || this.state.lastError === ACTIVITY_LOAD_ERROR
        ? null : this.state.lastError,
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
