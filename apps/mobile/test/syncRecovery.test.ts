import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createElement, type ReactElement } from 'react';
import {
  appState, chat, deferred, intake, listItem, member, overview, privacyWrite, scheduled,
  TestSocket, todo, todoSnapshot, user,
} from './fixtures/mobile';
import { appStore } from '../src/services/appStore';
import { apiClient, ApiClientError } from '../src/services/apiClient';
import { tokenStorage } from '../src/services/tokenStorage';
import { useGroupChatFeature } from '../src/features/collab-todo/useGroupChatFeature';
import { useTodosFeature } from '../src/features/collab-todo/useTodosFeature';
import { usePrivacyFeature } from '../src/features/profile-privacy/usePrivacyFeature';
import { useProfileFeature } from '../src/features/profile-privacy/useProfileFeature';
import { scheduleTodoReminder } from '../src/system/notifications';

beforeEach(async () => {
  scheduled.clear();
  mock.method(apiClient, 'getMe', async () => ({ user }));
  mock.method(apiClient, 'getFriends', async () => ({}));
  mock.method(apiClient, 'listActivities', async () => ({ activities: [listItem('B')] }));
  mock.method(apiClient, 'getActivityOverview', async () => overview('B', 3));
  mock.method(apiClient, 'getGroup', async () => ({
    ...chat(3), eventSeq: 3, groupIntake: intake([]), members: overview('B', 3).members,
  }));
  mock.method(apiClient, 'getConsensus', async () => ({
    members: overview('B', 3).members,
    eventSeq: 3, voteGroups: [], pendingProposals: [], contingencyStatus: {},
  }));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 3, 'one'));
  await appStore.setAuthenticatedSession('session', user);
});

afterEach(async () => {
  await appStore.logout();
  mock.restoreAll();
});

function message(seq: number) {
  TestSocket.latest.event(seq, 'group.message.created', { message: chat(seq).messages[0] });
}

for (const reconnect of [true, false]) {
  it(`retries missing events after a failed recovery (${reconnect ? 'reconnect' : 'online'})`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let attempts = 0;
    mock.method(apiClient, 'getActivityOverview', async () => {
      if (++attempts === 1) throw new Error('timeout');
      return overview('B', 7);
    });
    mock.method(apiClient, 'getGroup', async () => ({ ...chat(3, 5, 6, 7), eventSeq: 7 }));
    mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 7, 'one', 'two'));
    message(6);
    await setImmediate();
    assert.match(appStore.getState().lastError ?? '', /重试/);
    message(7);
    assert.equal(appStore.getState().overview?.eventSeq, 3);
    if (reconnect) TestSocket.latest.onclose?.({ code: 1006 });
    t.mock.timers.tick(1000);
    if (reconnect) {
      const socket = TestSocket.latest;
      assert.equal(new URL(socket.url).searchParams.get('sinceSeq'), '3');
      for (const type of ['connected', 'resync_required']) {
        socket.onmessage?.({ data: JSON.stringify({
          type, activityId: 'B', currentSeq: 7, needsResync: true, sinceSeq: 3,
        }) });
      }
    }
    await setImmediate();
    message(8);
    const state = appStore.getState();
    assert.equal(attempts, 2);
    assert.deepEqual(state.group?.messages.map((m) => m.id), ['3', '5', '6', '7', '8']);
    assert.equal(state.unreadGroupCount, 3);
    assert.equal(state.overview?.eventSeq, 8);
    assert.equal(state.bellBadgeCount, 2);
    assert.equal(state.lastError, null);
    t.mock.timers.tick(30000);
    assert.equal(attempts, 2);
  });
}

it('backs off after stale snapshots and cancels an outstanding retry on room switch', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let retries = 0;
  mock.method(apiClient, 'getActivityOverview', async (id: string) => {
    if (id === 'B') retries++;
    return overview(id, 3);
  });
  message(6);
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(retries, 2);
  t.mock.timers.tick(1999);
  await setImmediate();
  assert.equal(retries, 2);
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('A', 3));
  mock.method(apiClient, 'getGroup', async () => ({ messages: [], eventSeq: 3 }));
  await appStore.selectActivity('A');
  t.mock.timers.tick(30000);
  await setImmediate();
  assert.equal(retries, 2);
  assert.equal(appStore.getState().overview?.activity.id, 'A');
});

it('keeps the newer todo count when a delayed list arrives and its follow-up fails', async () => {
  const list = deferred<{ activities: ReturnType<typeof listItem>[] }>();
  mock.method(apiClient, 'listActivities', () => list.promise);
  const slow = appStore.refreshActivities();
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 5, 'one', 'two'));
  await appStore.refreshTodos('B');
  mock.method(apiClient, 'getActivityOverview', async () => { throw new Error('offline'); });
  list.resolve({ activities: [listItem('B')] });
  await assert.rejects(slow, /offline/);
  TestSocket.latest.event(4, 'todo.list.synced', todoSnapshot('B', 4, 'one', 'two'));
  message(5);
  assert.equal(appStore.getState().activities[0]?.pendingTodoCount, 2);
  assert.equal(appStore.getState().bellBadgeCount, 2);
});

it('keeps the session and valid reminders when the active todo read times out during bootstrap', async () => {
  await scheduleTodoReminder({ ...todo('B'), id: 'one' }, true, user.id);
  await scheduleTodoReminder(todo('C'), true, user.id);
  const clear = mock.method(tokenStorage, 'clearToken', async () => {});
  mock.method(tokenStorage, 'getToken', async () => 'session');
  mock.method(apiClient, 'getMe', async () => ({ user }));
  mock.method(apiClient, 'listActivities', async () => ({ activities: [listItem('B'), listItem('C')] }));
  const pending = deferred<void>();
  mock.method(apiClient, 'getTodos', async (id: string) => {
    if (id === 'C') return todoSnapshot('C', 3, 'todo-C');
    await pending.promise;
    throw new ApiClientError('VALIDATION_ERROR', 'timeout', 0, { retryable: true });
  });
  const bootstrap = appStore.bootstrapSession();
  await setImmediate();
  pending.resolve();
  await bootstrap;
  assert.equal(clear.mock.callCount(), 0);
  assert.equal(appStore.getState().authStatus, 'authenticated');
  assert.equal(apiClient.getToken(), 'session');
  assert.match(appStore.getState().lastError ?? '', /重试|刷新/);
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.todoId), ['one', 'todo-C']);
  mock.method(apiClient, 'getTodos', async (id: string) => todoSnapshot(id, 4, id === 'C' ? 'todo-C' : 'one'));
  await appStore.refreshActivities();
  assert.equal(appStore.getState().overview?.activity.id, 'B');
  assert.equal(appStore.getState().lastError, null);
  assert.equal(scheduled.size, 2);
});

it('allows a friend refresh to recover independently of a valid login and room', async () => {
  mock.method(tokenStorage, 'getToken', async () => 'session');
  mock.method(apiClient, 'getMe', async () => ({ user }));
  mock.method(apiClient, 'getFriends', async () => { throw new Error('offline'); });
  await appStore.bootstrapSession();
  assert.equal(appStore.getState().authStatus, 'authenticated');
  assert.equal(appStore.getState().overview?.activity.id, 'B');
  assert.match(appStore.getState().lastError ?? '', /好友/);
  mock.method(apiClient, 'getFriends', async () => ({}));
  await appStore.refreshFriends();
  assert.equal(appStore.getState().lastError, null);
});

it('retains the stored token on a profile timeout and clears it on confirmed rejection', async () => {
  const clear = mock.method(tokenStorage, 'clearToken', async () => {});
  mock.method(tokenStorage, 'getToken', async () => 'saved');
  mock.method(apiClient, 'getMe', async () => { throw new Error('offline'); });
  await appStore.bootstrapSession();
  assert.equal(clear.mock.callCount(), 0);
  assert.equal(appStore.getState().user, null);
  assert.equal(apiClient.getToken(), null);
  assert.match(appStore.getState().lastError ?? '', /重试/);
  mock.method(apiClient, 'getMe', async () => ({ user }));
  await appStore.bootstrapSession();
  assert.equal(appStore.getState().authStatus, 'authenticated');
  mock.method(apiClient, 'getMe', async () => {
    throw new ApiClientError('AUTH_TOKEN_INVALID', 'expired', 401);
  });
  await appStore.bootstrapSession();
  assert.equal(clear.mock.callCount(), 1);
  assert.equal(appStore.getState().authStatus, 'unauthenticated');
});

it('does not replace a newer member count with a delayed list after a failed follow-up', async () => {
  const list = deferred<{ activities: ReturnType<typeof listItem>[] }>();
  mock.method(apiClient, 'listActivities', () => list.promise);
  const delayed = appStore.refreshActivities();
  const members = [...overview('B', 3).members, member('new', true)];
  mock.method(apiClient, 'getGroup', async () => ({ ...chat(3), eventSeq: 4, members }));
  await appStore.refreshActiveActivity();
  mock.method(apiClient, 'getActivityOverview', async () => { throw new Error('timeout'); });
  list.resolve({ activities: [listItem('B')] });
  await assert.rejects(delayed, /timeout/);
  const state = appStore.getState();
  assert.equal(state.overview?.eventSeq, 3);
  assert.equal(state.activities[0]?.memberCount, 3);
  assert.equal(state.activities[0]?.confirmedCount, 2);
  assert.deepEqual(state.overview?.members, members);
  TestSocket.latest.event(4, 'group.member.joined', { member: members[2] });
  message(5);
  assert.equal(appStore.getState().overview?.eventSeq, 5);
  assert.equal(appStore.getState().activities[0]?.memberCount, 3);
});

it('protects the roster observed after an event gap without skipping unseen events', async () => {
  const list = deferred<{ activities: ReturnType<typeof listItem>[] }>();
  mock.method(apiClient, 'listActivities', () => list.promise);
  const delayed = appStore.refreshActivities();
  mock.method(apiClient, 'getActivityOverview', async () => { throw new Error('offline'); });
  TestSocket.latest.event(5, 'group.member.joined', { member: member('new', false) });
  await setImmediate();
  list.resolve({ activities: [listItem('B')] });
  await assert.rejects(delayed, /offline/);
  assert.equal(appStore.getState().overview?.eventSeq, 3);
  assert.equal(appStore.getState().activities[0]?.memberCount, 3);
});

function renderHook<T>(hook: () => T): T {
  const { renderToStaticMarkup } = require('react-dom/server') as {
    renderToStaticMarkup(element: ReactElement): string;
  };
  let actions!: T;
  function Probe() {
    actions = hook();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return actions;
}

const chatActions = () => renderHook(useGroupChatFeature);

it('binds answers to the rendered intake and rejects a stale callback even for a reused key', async () => {
  const old = chatActions();
  const next = { ...intake([]), id: 'next' };
  const sent: string[] = [];
  mock.method(apiClient, 'answerGroupIntake', async (_id: string, input: { intakeId: string }) => {
    sent.push(input.intakeId);
    return { eventSeq: 5, groupIntake: next };
  });
  TestSocket.latest.event(4, 'group.intake.updated', { groupIntake: next });
  assert.equal(await old.submitIntakeAnswer('group_time', ['上午']), false);
  assert.ok(await chatActions().submitIntakeAnswer('group_time', ['下午']));
  assert.deepEqual(sent, ['next']);
});

it('keeps reminders disabled after delayed profile and unrelated privacy responses', async () => {
  const profile = deferred<{ user: typeof user }>();
  const privacy = deferred<{ user: typeof user }>();
  const changed = privacyWrite(user, 'shareScheduleWithGroup', false);
  const disabled = privacyWrite(changed, 'enableLocalNotifications', false);
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    if (!input.privacySettings) return profile.promise;
    if (input.privacySettings.enableLocalNotifications === false) return { user: disabled };
    return privacy.promise;
  });
  await scheduleTodoReminder(todo('C'), true, user.id);
  const edit = renderHook(useProfileFeature).updateBasicInfo({ bio: 'new' });
  const actions = renderHook(usePrivacyFeature);
  const toggle = actions.toggleSetting('shareScheduleWithGroup', false);
  assert.ok(await actions.toggleSetting('enableLocalNotifications', false));
  assert.equal(scheduled.size, 0);
  privacy.resolve({ user: changed });
  assert.ok(await toggle);
  assert.equal(appStore.getState().user?.privacySettings.enableLocalNotifications, false);
  profile.resolve({ user: { ...user, bio: 'new' } });
  assert.ok(await edit);
  assert.equal(appStore.getState().user?.bio, 'new');
  assert.equal(appStore.getState().user?.privacySettings.shareScheduleWithGroup, false);
  assert.equal(appStore.getState().user?.privacySettings.enableLocalNotifications, false);
  mock.method(apiClient, 'createTodo', async () => ({ todo: todo('B') }));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 4, 'todo-B'));
  const result = await renderHook(useTodosFeature).createTodo({ title: '事', dueLabel: '明天', assigneeName: '甲' });
  assert.equal(result?.mode, 'disabled');
  assert.equal(scheduled.size, 0);
});

function mockDelayedPrivacyResponse() {
  const first = deferred<void>();
  const revisions: number[] = [];
  let remote = user;
  mock.method(apiClient, 'getMe', async () => ({ user: remote }));
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    assert.ok(input.privacyRevision !== undefined);
    revisions.push(input.privacyRevision);
    const [key] = Object.keys(input.privacySettings!) as (keyof typeof user.privacySettings)[];
    assert.ok(key);
    if (input.privacyRevision < remote.privacyRevisions[key]) {
      throw new ApiClientError('VALIDATION_ERROR', '冲突', 409, { field: 'privacySettings.' + key });
    }
    const saved = {
      ...remote, privacyRevision: remote.privacyRevision + 1,
      privacyRevisions: { ...remote.privacyRevisions, [key]: remote.privacyRevision + 1 },
      privacySettings: { ...remote.privacySettings, ...input.privacySettings },
    };
    remote = saved;
    if (revisions.length === 1) await first.promise;
    return { user: saved };
  });
  return { first, revisions, remote: () => remote };
}

it('retries only the latest privacy choice when the first write committed but its response is late', async () => {
  const { first, revisions, remote } = mockDelayedPrivacyResponse();
  const actions = renderHook(usePrivacyFeature);
  const enabling = actions.toggleSetting('enableLocalNotifications', true);
  await setImmediate();
  const disabled = await actions.toggleSetting('enableLocalNotifications', false);
  first.resolve();
  assert.equal(await enabling, false);
  assert.ok(disabled);
  assert.deepEqual(revisions, [0, 0, 1]);
  assert.equal(appStore.getState().user?.privacyRevision, 2);
  assert.equal(remote().privacySettings.enableLocalNotifications, false);
  mock.method(tokenStorage, 'getToken', async () => 'session');
  await appStore.bootstrapSession();
  assert.equal(appStore.getState().user?.privacySettings.enableLocalNotifications, false);
});

it('merges separate privacy keys without rolling back the revision on a late response', async () => {
  const { first: late, revisions, remote } = mockDelayedPrivacyResponse();
  const first = appStore.updatePrivacySetting('shareScheduleWithGroup', false);
  assert.equal(await appStore.updatePrivacySetting('enableLocalNotifications', false), 'updated');
  late.resolve();
  assert.equal(await first, 'updated');
  assert.deepEqual(revisions, [0, 0]);
  assert.equal(appStore.getState().user?.privacyRevision, 2);
  assert.deepEqual(appStore.getState().user?.privacyRevisions, remote().privacyRevisions);
  assert.deepEqual(appStore.getState().user?.privacySettings, remote().privacySettings);
});

it('does not replay an old enable after a second session confirms notifications off', async () => {
  const key = 'enableLocalNotifications';
  const off = {
    ...user, privacyRevision: 2,
    privacyRevisions: { ...user.privacyRevisions, [key]: 2 },
    privacySettings: { ...user.privacySettings, [key]: false },
  };
  const initial = { ...off, privacyRevision: 1, privacyRevisions: { ...off.privacyRevisions, [key]: 1 } };
  await appStore.setAuthenticatedSession('session', initial);
  const release = deferred<void>();
  const attempts: number[] = [];
  let remote = initial;
  mock.method(apiClient, 'getMe', async () => ({ user: remote }));
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    attempts.push(input.privacyRevision!);
    await release.promise;
    if (input.privacyRevision !== remote.privacyRevisions[key]) {
      throw new ApiClientError('VALIDATION_ERROR', '冲突', 409, { field: 'privacySettings.' + key });
    }
    remote = {
      ...remote, privacyRevision: 3, privacyRevisions: { ...remote.privacyRevisions, [key]: 3 },
      privacySettings: { ...remote.privacySettings, [key]: true },
    };
    return { user: remote };
  });
  const earlier = appStore.updatePrivacySetting(key, true);
  remote = off;
  release.resolve();
  const result = await earlier;
  assert.deepEqual(attempts, [1]);
  assert.equal(result, 'conflict');
  assert.equal(appStore.getState().user?.privacySettings[key], false);
  assert.equal(appStore.getState().user?.privacyRevisions[key], 2);
  mock.method(tokenStorage, 'getToken', async () => 'session');
  await appStore.bootstrapSession();
  assert.equal(appStore.getState().user?.privacySettings[key], false);
  assert.equal(await appStore.updatePrivacySetting(key, true), 'updated');
  assert.deepEqual(attempts, [1, 2]);
});

const notificationKey = 'enableLocalNotifications';

function createReminder() {
  mock.method(apiClient, 'createTodo', async () => ({ todo: todo('B') }));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 4, 'todo-B'));
  return renderHook(useTodosFeature).createTodo({ title: '事', dueLabel: '明天', assigneeName: '甲' });
}

for (const intermediate of ['none', 'setting', 'profile'] as const) {
  it(`rejects a late successful opt-in after a remote opt-out (intermediate: ${intermediate})`, async () => {
    const initial = privacyWrite(user, notificationKey, false);
    const accepted = privacyWrite(initial, notificationKey, true);
    const closed = privacyWrite(accepted, notificationKey, false);
    const latest = privacyWrite(closed, 'shareScheduleWithGroup', false);
    await appStore.setAuthenticatedSession('session', initial);
    const response = deferred<{ user: typeof user }>();
    const writes = mock.method(apiClient, 'updateMe', (input: Parameters<typeof apiClient.updateMe>[0]) =>
      input.privacySettings?.[notificationKey] ? response.promise : Promise.resolve({ user: latest }));
    mock.method(apiClient, 'getMe', async () => ({ user: latest }));
    const enabling = renderHook(usePrivacyFeature).toggleSetting(notificationKey, true);
    await setImmediate();
    assert.equal(writes.mock.callCount(), 1);
    if (intermediate === 'setting') await appStore.updatePrivacySetting('shareScheduleWithGroup', false);
    if (intermediate === 'profile') await renderHook(useProfileFeature).updateBasicInfo({ bio: 'new' });
    if (intermediate !== 'none') {
      assert.equal(appStore.getState().user?.privacyRevisions[notificationKey], 3);
    }
    response.resolve({ user: accepted });
    assert.equal(await enabling, false);
    assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
    assert.deepEqual(appStore.getState().user?.privacyRevisions, latest.privacyRevisions);
    assert.equal((await createReminder())?.mode, 'disabled');
    assert.equal(scheduled.size, 0);
    assert.equal(writes.mock.callCount(), intermediate === 'none' ? 1 : 2);
  });
}

it('discards a delayed opt-in verification after a more recent profile has arrived', async () => {
  const initial = privacyWrite(user, notificationKey, false);
  const accepted = privacyWrite(initial, notificationKey, true);
  const closed = privacyWrite(accepted, notificationKey, false);
  await appStore.setAuthenticatedSession('session', initial);
  const read = deferred<{ user: typeof user }>();
  mock.method(apiClient, 'updateMe', async () => ({ user: accepted }));
  mock.method(apiClient, 'getMe', () => read.promise);
  const enabling = appStore.updatePrivacySetting(notificationKey, true);
  await setImmediate();
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  await appStore.setUser(closed);
  read.resolve({ user: accepted });
  assert.equal(await enabling, 'conflict');
  assert.deepEqual(appStore.getState().user?.privacyRevisions, closed.privacyRevisions);
});

it('does not enable from a delayed profile when the opt-out was missed offline', async () => {
  const initial = privacyWrite(user, notificationKey, false);
  await appStore.setAuthenticatedSession('session', initial);
  const old = privacyWrite(initial, notificationKey, true);
  const closed = privacyWrite(old, notificationKey, false);
  const read = deferred<{ user: typeof user }>();
  mock.method(apiClient, 'getMe', () => read.promise);
  const edit = appStore.setUser({ ...old, bio: 'updated' });
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  read.resolve({ user: closed });
  await edit;
  assert.equal(appStore.getState().user?.bio, 'updated');
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  assert.equal(appStore.getState().user?.privacyRevisions[notificationKey], 3);
});

it('does not report success or retry a committed enable when verification times out', async () => {
  const initial = privacyWrite(user, notificationKey, false);
  await appStore.setAuthenticatedSession('session', initial);
  const accepted = privacyWrite(initial, notificationKey, true);
  const writes = mock.method(apiClient, 'updateMe', async () => ({ user: accepted }));
  mock.method(apiClient, 'getMe', async () => { throw new Error('timeout'); });
  assert.equal(await appStore.updatePrivacySetting(notificationKey, true), 'unverified');
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  assert.equal((await createReminder())?.mode, 'disabled');
  assert.equal(scheduled.size, 0);
});

it('checks remote consent after a permission prompt before falling back to a banner', async () => {
  await scheduleTodoReminder(todo('C'), true, user.id);
  await scheduleTodoReminder(todo('C'), true, 'other');
  const notifications = require('expo-notifications') as typeof import('expo-notifications');
  mock.method(notifications, 'getPermissionsAsync', async () => ({ granted: false }));
  const prompt = deferred<{ granted: boolean }>();
  const ask = mock.method(notifications, 'requestPermissionsAsync', () => prompt.promise);
  let remote = user;
  mock.method(apiClient, 'getMe', async () => ({ user: remote }));
  const creating = createReminder();
  await setImmediate();
  assert.equal(ask.mock.callCount(), 1);
  remote = privacyWrite(user, notificationKey, false);
  prompt.resolve({ granted: false });
  assert.equal((await creating)?.mode, 'disabled');
  assert.deepEqual(appStore.getState().inAppReminders, []);
  assert.deepEqual([...scheduled.values()].map((item) => item.content.data.userId), ['other']);
});

it('skips a native reminder on a remote opt-out without requiring a list refresh', async () => {
  const remote = privacyWrite(user, notificationKey, false);
  mock.method(apiClient, 'getMe', async () => ({ user: remote }));
  assert.equal((await createReminder())?.mode, 'disabled');
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  assert.equal(scheduled.size, 0);
});

it('saves a todo without scheduling when the consent read fails', async () => {
  mock.method(apiClient, 'getMe', async () => { throw new Error('offline'); });
  const result = await createReminder();
  assert.equal(result?.mode, 'disabled');
  assert.match(result.message, /核实/);
  assert.equal(appStore.getState().todos[0]?.id, 'todo-B');
  assert.equal(scheduled.size, 0);
  assert.deepEqual(appStore.getState().inAppReminders, []);
});

function receiveOptOut(revision: number) {
  TestSocket.latest.onmessage?.({ data: JSON.stringify({ type: 'notifications.disabled', revision }) });
}

it('clears banners and native jobs on a private opt-out without advancing room events', async () => {
  await scheduleTodoReminder(todo('C'), true, user.id);
  await scheduleTodoReminder(todo('C'), true, 'other');
  const notifications = require('expo-notifications') as typeof import('expo-notifications');
  mock.method(notifications, 'getPermissionsAsync', async () => ({ granted: false }));
  mock.method(notifications, 'requestPermissionsAsync', async () => ({ granted: false }));
  await scheduleTodoReminder(todo('C'), true, user.id);
  assert.equal(appStore.getState().inAppReminders.length, 1);
  receiveOptOut(12);
  await setImmediate();
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
  assert.deepEqual(appStore.getState().inAppReminders, []);
  assert.deepEqual([...scheduled.values()].map((item) => item.content.data.userId), ['other']);
  message(4);
  assert.equal(appStore.getState().overview?.eventSeq, 4);
  const newer = privacyWrite(appStore.getState().user!, notificationKey, true);
  mock.method(apiClient, 'getMe', async () => ({ user: newer }));
  await appStore.refreshPrivacy();
  receiveOptOut(12);
  assert.equal(appStore.getState().user?.privacySettings[notificationKey], true);
});

it('revokes a native job when a newer opt-out arrives in the middle of OS scheduling', async () => {
  const notifications = require('expo-notifications') as typeof import('expo-notifications');
  const schedule = notifications.scheduleNotificationAsync;
  const pending = deferred<void>();
  const native = mock.method(notifications, 'scheduleNotificationAsync',
    async (input: Parameters<typeof schedule>[0]) => {
      await pending.promise;
      return schedule(input);
    });
  const creating = createReminder();
  await setImmediate();
  assert.equal(native.mock.callCount(), 1);
  receiveOptOut(1);
  pending.resolve();
  assert.equal((await creating)?.mode, 'disabled');
  assert.equal(scheduled.size, 0);
});

for (const trigger of ['foreground', 'refresh']) {
  it(`reconciles a missed remote opt-out on ${trigger}`, async () => {
    await scheduleTodoReminder({ ...todo('B'), id: 'one' }, true, user.id);
    mock.method(apiClient, 'getMe', async () => ({ user: privacyWrite(user, notificationKey, false) }));
    if (trigger === 'foreground') appState.onChange('active');
    else await appStore.refreshActivities();
    await setImmediate();
    assert.equal(appStore.getState().user?.privacySettings[notificationKey], false);
    assert.equal(scheduled.size, 0);
  });
}

it('does not authorize a reminder using a read from the previous login of the same account', async () => {
  const read = deferred<{ user: typeof user }>();
  mock.method(apiClient, 'getMe', () => read.promise);
  const creating = createReminder();
  await setImmediate();
  await appStore.setAuthenticatedSession('session', user);
  read.resolve({ user });
  assert.equal((await creating)?.mode, 'disabled');
  assert.equal(scheduled.size, 0);
});

it('still schedules a native reminder when consent is current', async () => {
  assert.equal((await createReminder())?.mode, 'native');
  assert.equal(scheduled.size, 1);
});

it('keeps the original opt-in version through a permission prompt and another setting update', async () => {
  const key = 'enableLocalNotifications';
  const remote = {
    ...user, privacyRevision: 2,
    privacySettings: { ...user.privacySettings, [key]: false, shareScheduleWithGroup: false },
    privacyRevisions: { ...user.privacyRevisions, [key]: 1, shareScheduleWithGroup: 2 },
  };
  const permission = deferred<void>();
  const attempts: number[] = [];
  mock.method(apiClient, 'getMe', async () => ({ user: remote }));
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    if (input.privacySettings?.[key]) {
      attempts.push(input.privacyRevision);
      throw new ApiClientError('VALIDATION_ERROR', '冲突', 409, { field: 'privacySettings.' + key });
    }
    return { user: remote };
  });
  await scheduleTodoReminder(todo('C'), true, user.id);
  const pending = appStore.updatePrivacySetting(key, true, () => permission.promise);
  await appStore.updatePrivacySetting('shareScheduleWithGroup', false);
  permission.resolve();
  assert.equal(await pending, 'conflict');
  assert.deepEqual(attempts, [0]);
  assert.deepEqual(appStore.getState().user?.privacyRevisions, remote.privacyRevisions);
  assert.equal(appStore.getState().user?.privacySettings[key], false);
  assert.equal(scheduled.size, 0);
});

it('never retries a privacy conflict across sessions, even for the same account', async () => {
  const read = deferred<{ user: typeof user }>();
  const writes = mock.method(apiClient, 'updateMe', async () => {
    throw new ApiClientError('VALIDATION_ERROR', '冲突', 409, { field: 'privacyRevision' });
  });
  mock.method(apiClient, 'getMe', () => read.promise);
  const previous = appStore.updatePrivacySetting('enableLocalNotifications', false);
  await setImmediate();
  await appStore.setAuthenticatedSession('session', user);
  read.resolve({ user: { ...user, privacyRevision: 1 } });
  assert.equal(await previous, 'superseded');
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(appStore.getState().user?.privacyRevision, 0);
});

it('applies an acknowledged disable even if a newer enable failed', async () => {
  const first = deferred<void>();
  await scheduleTodoReminder(todo('C'), true, user.id);
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    if (input.privacySettings?.enableLocalNotifications) throw new Error('offline');
    await first.promise;
    return { user: privacyWrite(user, 'enableLocalNotifications', false) };
  });
  const actions = renderHook(usePrivacyFeature);
  const disabling = actions.toggleSetting('enableLocalNotifications', false);
  assert.equal(await actions.toggleSetting('enableLocalNotifications', true), false);
  first.resolve();
  await disabling;
  assert.equal(appStore.getState().user?.privacySettings.enableLocalNotifications, false);
  assert.equal(scheduled.size, 0);
});

it('ignores a superseded enable response and a permission prompt from a previous session', async () => {
  const saved = deferred<{ user: typeof user }>();
  const writes: boolean[] = [];
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    const enabled = input.privacySettings!.enableLocalNotifications!;
    writes.push(enabled);
    if (enabled) return saved.promise;
    return { user: privacyWrite(user, 'enableLocalNotifications', false) };
  });
  const actions = renderHook(usePrivacyFeature);
  const enabling = actions.toggleSetting('enableLocalNotifications', true);
  await setImmediate();
  assert.ok(await actions.toggleSetting('enableLocalNotifications', false));
  saved.resolve({ user });
  assert.equal(await enabling, false);
  assert.equal(appStore.getState().user?.privacySettings.enableLocalNotifications, false);
  const permission = deferred<void>();
  const waiting = appStore.updatePrivacySetting('enableLocalNotifications', true, () => permission.promise);
  await appStore.setAuthenticatedSession('session', user);
  permission.resolve();
  assert.equal(await waiting, 'superseded');
  assert.deepEqual(writes, [true, false]);
});

it('refreshes member counts on join, replay and snapshot recovery without changing the plan', async () => {
  const joined = member('new', true);
  const snapshot = overview('B', 5);
  const delayed = deferred<typeof snapshot>();
  mock.method(apiClient, 'getActivityOverview', () => delayed.promise);
  const refresh = appStore.refreshActiveActivity();
  const counts = () => {
    const item = appStore.getState().activities[0]!;
    return [item.memberCount, item.confirmedCount];
  };
  TestSocket.latest.event(4, 'group.member.joined', { member: joined });
  assert.deepEqual(counts(), [3, 2]);
  TestSocket.latest.event(5, 'group.member.joined', { member: joined });
  delayed.resolve(overview('B', 3));
  await refresh;
  assert.deepEqual(counts(), [3, 2]);
  snapshot.members.push(joined, member('late', false));
  mock.method(apiClient, 'getActivityOverview', async () => snapshot);
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 5, 'one'));
  await appStore.refreshActiveActivity();
  assert.deepEqual(counts(), [4, 2]);
  const members = [...snapshot.members, member('later', true)];
  mock.method(apiClient, 'getGroup', async () => ({ ...chat(3), eventSeq: 6, members }));
  await appStore.refreshActiveActivity();
  assert.deepEqual(counts(), [5, 3]);
  assert.deepEqual(appStore.getState().consensus?.members, members);
  assert.equal(appStore.getState().overview?.eventSeq, 5);
  assert.equal(appStore.getState().overview?.activeCommit?.snapshot.memberCount, 2);
});

it('does not reopen a completed intake on a delayed answer or start response', async () => {
  const start = deferred<{ eventSeq: number; groupIntake: ReturnType<typeof intake> }>();
  const answer = deferred<Awaited<typeof start.promise>>();
  mock.method(apiClient, 'startGroupIntake', () => start.promise);
  mock.method(apiClient, 'answerGroupIntake', () => answer.promise);
  const actions = chatActions();
  const starting = actions.startGroupIntake();
  TestSocket.latest.event(4, 'group.intake.updated', { groupIntake: intake([]) });
  const answering = actions.submitIntakeAnswer('group_time', ['09:00-12:00']);
  TestSocket.latest.event(5, 'group.intake.updated', { groupIntake: intake([user.id]) });
  const completed = intake([user.id, 'peer']);
  TestSocket.latest.event(6, 'group.intake.updated', { groupIntake: completed });
  TestSocket.latest.event(7, 'consensus.conflicts.updated', { conflicts: [], voteGroups: [] });
  answer.resolve({ eventSeq: 5, groupIntake: intake([user.id]) });
  assert.ok(await answering);
  start.resolve({ eventSeq: 4, groupIntake: intake([]) });
  assert.ok(await starting);
  assert.deepEqual(appStore.getState().group?.groupIntake, completed);
  assert.equal(appStore.getState().overview?.eventSeq, 7);
});

it('keeps a newer HTTP intake through an older snapshot and a delayed broadcast', async () => {
  const group = deferred<ReturnType<typeof chat>>();
  mock.method(apiClient, 'getGroup', () => group.promise);
  const refresh = appStore.refreshActiveActivity();
  await setImmediate();
  const newer = intake([user.id]);
  mock.method(apiClient, 'answerGroupIntake', async () => ({ eventSeq: 5, groupIntake: newer }));
  assert.ok(await chatActions().submitIntakeAnswer('group_time', ['09:00-12:00']));
  assert.equal(appStore.getState().overview?.eventSeq, 3);
  TestSocket.latest.event(4, 'group.intake.updated', { groupIntake: intake([]) });
  group.resolve(chat(3));
  await refresh;
  assert.deepEqual(appStore.getState().group?.groupIntake, newer);
  assert.equal(appStore.getState().overview?.eventSeq, 4);
});

it('reconciles the surviving OS queue on a fresh login without touching unrelated jobs', async () => {
  await scheduleTodoReminder(todo('gone'), true, user.id);
  await scheduleTodoReminder({ ...todo('B'), id: 'one' }, true, user.id);
  await scheduleTodoReminder(todo('gone'), true, 'other');
  scheduled.set('unrelated', { identifier: 'unrelated', content: { data: { userId: user.id } } });
  await appStore.setAuthenticatedSession('fresh', user);
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.todoId), ['one', 'todo-gone', undefined]);
  assert.ok([...scheduled.values()].some((r) => r.content.data.userId === 'other'));
});

it('checks only inactive rooms with reminders, keeping pending jobs and unverified reads', async () => {
  for (const id of ['empty', 'partial', 'offline', 'old']) {
    await scheduleTodoReminder(todo(id), true, user.id);
  }
  await scheduleTodoReminder({ ...todo('partial'), id: 'pending' }, true, user.id);
  const activities = ['B', 'empty', 'partial', 'offline', 'old', 'unrelated'].map(listItem);
  activities[1]!.pendingTodoCount = 0;
  mock.method(apiClient, 'listActivities', async () => ({ activities }));
  const reads: string[] = [];
  mock.method(apiClient, 'getTodos', async (id: string) => {
    reads.push(id);
    if (id === 'offline') throw new Error('offline');
    if (id === 'old') return todoSnapshot(id, 2);
    if (id === 'B') return todoSnapshot(id, 3, 'one');
    const result = todoSnapshot(id, 4, 'pending');
    result.todos.push({ ...todo(id), done: true });
    return result;
  });
  await appStore.refreshActivities();
  assert.deepEqual(reads.sort(), ['B', 'offline', 'old', 'partial']);
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.todoId), ['todo-offline', 'todo-old', 'pending']);
  assert.deepEqual(appStore.getState().todos.map((item) => item.id), ['one']);
});

it('prunes stale in-app reminders when a non-selected activity has no pending todos', async () => {
  const notifications = require('expo-notifications') as typeof import('expo-notifications');
  mock.method(notifications, 'getPermissionsAsync', async () => ({ granted: false }));
  mock.method(notifications, 'requestPermissionsAsync', async () => ({ granted: false }));
  const result = await scheduleTodoReminder(todo('C'), true, user.id);
  assert.equal(result.mode, 'in_app_fallback');
  assert.equal(appStore.getState().inAppReminders.length, 1);
  mock.method(apiClient, 'listActivities', async () => ({
    activities: [listItem('B'), { ...listItem('C'), pendingTodoCount: 0 }],
  }));
  await appStore.refreshActivities();
  assert.deepEqual(appStore.getState().inAppReminders, []);
});

it('discards a delayed inactive room read after the room becomes active', async () => {
  await scheduleTodoReminder(todo('C'), true, user.id);
  mock.method(apiClient, 'listActivities', async () => ({ activities: [listItem('B'), listItem('C')] }));
  const delayed = deferred<ReturnType<typeof todoSnapshot>>();
  mock.method(apiClient, 'getTodos', async (id: string) => id === 'C' ? delayed.promise : todoSnapshot('B', 3));
  const refresh = appStore.refreshActivities();
  await setImmediate();
  mock.method(apiClient, 'getActivityOverview', async () => overview('C', 5));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('C', 5, 'todo-C'));
  await appStore.selectActivity('C');
  delayed.resolve(todoSnapshot('C', 4));
  await refresh;
  await setImmediate();
  assert.equal(scheduled.size, 1);
});

it('removes only obsolete reminders on peer deletion, completion and full recovery', async () => {
  const schedule = (id: string) => scheduleTodoReminder({ ...todo('B'), id }, true, user.id);
  await schedule('one');
  await scheduleTodoReminder(todo('C'), true, user.id);
  await scheduleTodoReminder(todo('B'), true, 'other');
  TestSocket.latest.event(4, 'todo.list.synced', todoSnapshot('B', 4));
  await setImmediate();
  assert.equal(scheduled.size, 2);
  const live = todoSnapshot('B', 5, 'two', 'three');
  TestSocket.latest.event(5, 'todo.list.synced', live);
  await schedule('two');
  await schedule('three');
  const next = todoSnapshot('B', 6, 'three');
  next.todos.push({ ...todo('B'), id: 'two', done: true });
  TestSocket.latest.event(6, 'todo.list.synced', next);
  await setImmediate();
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.todoId),
    ['todo-C', 'todo-B', 'three']);
  mock.method(apiClient, 'getActivityOverview', async () => overview('B', 7));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 7));
  await appStore.refreshActiveActivity();
  await setImmediate();
  assert.equal(scheduled.size, 2);
});
