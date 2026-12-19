import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createElement, type ReactElement } from 'react';
import {
  chat, deferred, intake, listItem, overview, scheduled, TestSocket, todo, todoSnapshot, user,
} from './fixtures/mobile';
import { appStore } from '../src/services/appStore';
import { apiClient } from '../src/services/apiClient';
import { useGroupChatFeature } from '../src/features/collab-todo/useGroupChatFeature';
import { scheduleTodoReminder } from '../src/system/notifications';

beforeEach(async () => {
  scheduled.clear();
  mock.method(apiClient, 'getFriends', async () => ({}));
  mock.method(apiClient, 'listActivities', async () => ({ activities: [listItem('B')] }));
  mock.method(apiClient, 'getActivityOverview', async () => overview('B', 3));
  mock.method(apiClient, 'getGroup', async () => ({ ...chat(3), eventSeq: 3 }));
  mock.method(apiClient, 'getConsensus', async () => ({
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

function chatActions() {
  const { renderToStaticMarkup } = require('react-dom/server') as {
    renderToStaticMarkup(element: ReactElement): string;
  };
  let actions!: ReturnType<typeof useGroupChatFeature>;
  function Probe() {
    actions = useGroupChatFeature();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return actions;
}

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
