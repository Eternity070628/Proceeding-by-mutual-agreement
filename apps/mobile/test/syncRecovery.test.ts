import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createElement, type ReactElement } from 'react';
import {
  chat, deferred, intake, listItem, member, overview, scheduled, TestSocket, todo, todoSnapshot, user,
} from './fixtures/mobile';
import { appStore } from '../src/services/appStore';
import { apiClient } from '../src/services/apiClient';
import { useGroupChatFeature } from '../src/features/collab-todo/useGroupChatFeature';
import { useTodosFeature } from '../src/features/collab-todo/useTodosFeature';
import { usePrivacyFeature } from '../src/features/profile-privacy/usePrivacyFeature';
import { useProfileFeature } from '../src/features/profile-privacy/useProfileFeature';
import { scheduleTodoReminder } from '../src/system/notifications';

beforeEach(async () => {
  scheduled.clear();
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
  const disabled = { ...user, privacySettings: { ...user.privacySettings, enableLocalNotifications: false } };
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
  privacy.resolve({ user: { ...user, privacySettings: { ...user.privacySettings, shareScheduleWithGroup: false } } });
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

it('ignores a superseded enable response and a permission prompt from a previous session', async () => {
  const saved = deferred<{ user: typeof user }>();
  const writes: boolean[] = [];
  mock.method(apiClient, 'updateMe', async (input: Parameters<typeof apiClient.updateMe>[0]) => {
    const enabled = input.privacySettings!.enableLocalNotifications!;
    writes.push(enabled);
    if (enabled) return saved.promise;
    return { user: { ...user, privacySettings: { ...user.privacySettings, enableLocalNotifications: false } } };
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
  assert.equal(appStore.getState().overview?.activeCommit.snapshot.memberCount, 2);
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
