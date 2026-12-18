import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { WS_CLOSE_ACTIVITY_DELETED, type ActivityOverview } from '@agree-then-go/domain';
import { deferred, listItem, overview, proposal, scheduled, TestSocket, todo, user } from './fixtures/mobile';
import { apiClient } from '../src/services/apiClient';
import { appStore } from '../src/services/appStore';
import { scheduleTodoReminder } from '../src/system/notifications';

let activities: string[];
beforeEach(async () => {
  activities = [];
  scheduled.clear();
  mock.method(apiClient, 'getFriends', async () => ({}));
  mock.method(apiClient, 'listActivities', async () => ({ activities: activities.map(listItem) }));
  mock.method(apiClient, 'getActivityOverview', async (id: string) => overview(id, 3));
  mock.method(apiClient, 'getGroup', async (id: string) => ({ messages: [{ activityId: id }] }));
  mock.method(apiClient, 'getConsensus', async () => ({ voteGroups: [], pendingProposals: [], contingencyStatus: {} }));
  mock.method(apiClient, 'getTodos', async (id: string) => ({ todos: [todo(id)], summary: { pendingCount: 1 } }));
  await appStore.setAuthenticatedSession('session', user);
});

afterEach(async () => {
  await appStore.logout();
  mock.restoreAll();
});

it('rejects late A data and sequence 60 so B at 3 can still receive event 4', async () => {
  const slow = deferred<ActivityOverview>();
  mock.method(apiClient, 'getActivityOverview', (id: string) => id === 'A' ? slow.promise : overview(id, 3));
  const first = appStore.selectActivity('A');
  await appStore.selectActivity('B');
  slow.resolve(overview('A', 60));
  await first;
  const state = appStore.getState();
  assert.equal(state.overview?.activity.id, 'B');
  assert.equal(state.group?.messages[0]?.activityId, 'B');
  assert.equal(state.todos[0]?.activityId, 'B');
  const socket = TestSocket.latest;
  assert.equal(new URL(socket.url).searchParams.get('sinceSeq'), '3');
  socket.event(60, 'group.message.created', { message: { id: 'wrong' } }, 'A');
  socket.event(4, 'group.message.created', { message: { id: 'right' } });
  assert.equal(appStore.getState().group?.messages.at(-1)?.id, 'right');
});

it('invalidates earlier same-room fetches and requests from before logout even if the token repeats', async () => {
  const old = deferred<ActivityOverview>();
  const beforeLogout = deferred<ActivityOverview>();
  const responses = [old.promise, overview('B', 5), beforeLogout.promise, overview('B', 6)];
  mock.method(apiClient, 'getActivityOverview', () => responses.shift());
  const first = appStore.selectActivity('B');
  await appStore.refreshActiveActivity();
  old.resolve(overview('B', 60));
  await first;
  assert.equal(appStore.getState().overview?.eventSeq, 5);
  const previous = appStore.refreshActiveActivity();
  await appStore.logout();
  await appStore.setAuthenticatedSession('session', user);
  await appStore.selectActivity('B');
  beforeLogout.resolve(overview('B', 70));
  await previous;
  assert.equal(appStore.getState().overview?.eventSeq, 6);
});

it('preserves live version changes over a delayed snapshot in both budget views', async () => {
  activities = ['B'];
  await appStore.refreshActivities(true);
  const slow = deferred<ActivityOverview>();
  mock.method(apiClient, 'getActivityOverview', () => slow.promise);
  const refresh = appStore.refreshActiveActivity();
  const change = (seq: number, activeBranch: string, cap: number) =>
    TestSocket.latest.event(seq, 'version.active.changed', {
      activeBranch, activeCommit: overview('B', seq, cap).activeCommit,
    });
  change(4, 'plan-b', 300);
  slow.resolve(overview('B', 3));
  await refresh;
  assert.equal(appStore.getState().overview?.activity.budgetCap, 300);
  assert.equal(appStore.getState().activities[0]?.activity.budgetCap, 300);
  change(5, 'main', 200);
  assert.equal(appStore.getState().overview?.budgetSummary.budgetCap, 200);
  assert.equal(appStore.getState().activities[0]?.activity.budgetCap, 200);
});

it('never restores stale todos after a live update or switch to another room', async () => {
  await appStore.selectActivity('B');
  const old = deferred<Awaited<ReturnType<typeof apiClient.getTodos>>>();
  const previous = appStore.getState();
  mock.method(apiClient, 'getTodos', () => old.promise);
  const refresh = appStore.refreshTodos('B');
  TestSocket.latest.event(4, 'todo.list.synced', {
    todos: [], summary: { ...previous.todoSummary, pendingCount: 0 },
  });
  old.resolve({ todos: previous.todos, summary: previous.todoSummary });
  await refresh;
  assert.deepEqual(appStore.getState().todos, []);
  assert.equal(appStore.getState().bellBadgeCount, 0);

  const late = deferred<Awaited<ReturnType<typeof apiClient.getTodos>>>();
  mock.method(apiClient, 'getTodos', (id: string) => id === 'B' ? late.promise : {
    todos: [todo(id)], summary: previous.todoSummary,
  });
  const second = appStore.refreshTodos('B');
  await appStore.selectActivity('A');
  late.resolve({ todos: previous.todos, summary: previous.todoSummary });
  await second;
  assert.equal(appStore.getState().todos[0]?.activityId, 'A');
});

it('keeps one proposal and the latest vote when HTTP creation arrives last', async () => {
  await appStore.selectActivity('B');
  TestSocket.latest.event(4, 'consensus.proposal.updated', { proposal });
  const approved = { ...proposal, approverIds: [user.id] };
  TestSocket.latest.event(5, 'consensus.proposal.updated', { proposal: approved });
  appStore.applyProposal(proposal, 'created');
  assert.deepEqual(appStore.getState().consensus?.pendingProposals, [approved]);
});

it('clears a deleted room, stops reconnect and only cancels its own reminders', async () => {
  activities = ['B'];
  await appStore.refreshActivities(true);
  await scheduleTodoReminder(todo('B'), true, user.id);
  await scheduleTodoReminder(todo('C'), true, user.id);
  await scheduleTodoReminder(todo('B'), true, 'other');
  const socket = TestSocket.latest;
  activities = [];
  socket.event(4, 'activity.deleted', {});
  await setImmediate();
  const state = appStore.getState();
  assert.equal(socket.closed, true);
  assert.equal(state.wsStatus, 'disconnected');
  assert.equal(state.activeActivityId, null);
  assert.equal(state.group, null);
  assert.equal(state.consensus, null);
  assert.deepEqual(state.todos, []);
  assert.deepEqual(state.activities, []);
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.activityId), ['C', 'B']);
  await appStore.logout();
  assert.deepEqual([...scheduled.values()].map((r) => r.content.data.userId), ['other']);
});

it('also clears the room on a terminal close when the deletion event was missed', async () => {
  await appStore.selectActivity('B');
  TestSocket.latest.onclose?.({ code: WS_CLOSE_ACTIVITY_DELETED });
  await setImmediate();
  assert.equal(appStore.getState().wsStatus, 'disconnected');
  assert.equal(appStore.getState().activeActivityId, null);
});

it('disabling after restart cancels OS jobs absent from memory and orders cancellation after scheduling', async () => {
  scheduled.set('old', { identifier: 'old', content: { data: { userId: user.id, activityId: 'B', todoId: 'old' } } });
  scheduled.set('other', { identifier: 'other', content: { data: { userId: 'other', activityId: 'B', todoId: 'old' } } });
  scheduled.set('unrelated', { identifier: 'unrelated', content: { data: {} } });
  const inFlight = scheduleTodoReminder(todo('C'), true, user.id);
  const cleared = appStore.disableReminders(user.id);
  assert.equal((await inFlight).mode, 'native');
  assert.equal(await cleared, true);
  assert.deepEqual([...scheduled.keys()], ['other', 'unrelated']);
});
