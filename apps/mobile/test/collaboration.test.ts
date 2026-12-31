import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { WS_CLOSE_ACTIVITY_DELETED, type ActivityOverview, type VoteWrite } from '@agree-then-go/domain';
import { createElement, type ReactElement } from 'react';
import {
  chat, deferred, listItem, overview, proposal, scheduled, TestSocket, todo, todoSnapshot, user, voteGroup,
} from './fixtures/mobile';
import { apiClient } from '../src/services/apiClient';
import { appStore } from '../src/services/appStore';
import { scheduleTodoReminder } from '../src/system/notifications';
import { useConsensusFeature } from '../src/features/collab-todo/useConsensusFeature';

// Exercise the same callbacks as the screen without mounting a native view.
function consensusActions() {
  const { renderToStaticMarkup } = require('react-dom/server') as {
    renderToStaticMarkup(element: ReactElement): string;
  };
  let actions!: ReturnType<typeof useConsensusFeature>;
  function Probe() {
    actions = useConsensusFeature();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return actions;
}

let activities: string[];
beforeEach(async () => {
  activities = [];
  scheduled.clear();
  mock.method(apiClient, 'getMe', async () => ({ user }));
  mock.method(apiClient, 'getFriends', async () => ({}));
  mock.method(apiClient, 'listActivities', async () => ({ activities: activities.map(listItem) }));
  mock.method(apiClient, 'getActivityOverview', async (id: string) => overview(id, 3));
  mock.method(apiClient, 'getGroup', async (id: string) => ({ messages: [{ activityId: id }] }));
  mock.method(apiClient, 'getConsensus', async () => ({
    eventSeq: 3, voteGroups: [], pendingProposals: [], contingencyStatus: {},
  }));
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

it('keeps unreadable budgets null across refresh and clears the error on a healthy version', async () => {
  activities = ['B'];
  const commitError = { activityId: 'B', commitId: 'commit-B', reason: '版本快照不可用' };
  const broken = { ...overview('B', 3), activeCommit: null, budgetSummary: null, commitError };
  mock.method(apiClient, 'getActivityOverview', async () => broken);
  await appStore.refreshActivities(true);
  await appStore.refreshActiveActivity();
  const check = () => {
    const state = appStore.getState();
    for (const view of [state.overview, state.activities[0]]) {
      assert.equal(view?.budgetSummary, null);
      assert.deepEqual(view?.commitError, commitError);
    }
  };
  check();
  // Even if an older endpoint includes a placeholder, an explicit failure wins.
  mock.method(apiClient, 'getActivityOverview', async () => ({
    ...broken, activeCommit: overview('B', 3, 0).activeCommit,
  }));
  await appStore.refreshActivities();
  check();
  assert.equal(appStore.getState().overview?.activeCommit, null);
  const healthy = overview('B', 4, 0);
  TestSocket.latest.event(4, 'version.active.changed', {
    activeBranch: 'main', activeCommit: { ...healthy.activeCommit, id: 'restored' },
  });
  const state = appStore.getState();
  for (const view of [state.overview, state.activities[0]]) {
    assert.equal(view?.commitError, undefined);
    assert.deepEqual(view?.budgetSummary, healthy.budgetSummary);
  }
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
  assert.equal(appStore.getState().overview?.budgetSummary?.budgetCap, 200);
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
  old.resolve({ eventSeq: 3, todos: previous.todos, summary: previous.todoSummary });
  await refresh;
  assert.deepEqual(appStore.getState().todos, []);
  assert.equal(appStore.getState().bellBadgeCount, 0);

  const late = deferred<Awaited<ReturnType<typeof apiClient.getTodos>>>();
  mock.method(apiClient, 'getTodos', (id: string) => id === 'B' ? late.promise : {
    todos: [todo(id)], summary: previous.todoSummary,
  });
  const second = appStore.refreshTodos('B');
  await appStore.selectActivity('A');
  late.resolve({ eventSeq: 5, todos: previous.todos, summary: previous.todoSummary });
  await second;
  assert.equal(appStore.getState().todos[0]?.activityId, 'A');
});

for (const first of ['standalone', 'room', 'unversioned standalone']) {
  it(`keeps both todos across overlapping reads (${first} returns first)`, async () => {
    activities = ['B'];
    await appStore.refreshActivities(true);
    const socket = TestSocket.latest;
    const full = deferred<ReturnType<typeof todoSnapshot>>();
    const single = deferred<ReturnType<typeof todoSnapshot>>();
    const latest = todoSnapshot('B', 5, 'one', 'two');
    mock.method(apiClient, 'getActivityOverview', async () => ({
      ...overview('B', 5), todoSummary: latest.summary,
    }));
    const reads = [full.promise, single.promise];
    mock.method(apiClient, 'getTodos', async () => {
      const result = await reads.shift();
      if (first !== 'unversioned standalone' || !result) return result;
      return { todos: result.todos, summary: result.summary };
    });
    const room = appStore.refreshActiveActivity();
    await setImmediate();
    const standalone = appStore.refreshTodos('B');
    socket.event(4, 'todo.list.synced', todoSnapshot('B', 4, 'one'));
    if (first !== 'room') {
      single.resolve(latest);
      await standalone;
      if (first === 'unversioned standalone') assert.equal(appStore.getState().todos.length, 1);
      full.resolve(latest);
    } else {
      full.resolve(latest);
      await room;
      assert.deepEqual(appStore.getState().todos, latest.todos);
      single.resolve(latest);
    }
    await Promise.all([room, standalone]);
    const checkTodos = () => {
      const state = appStore.getState();
      assert.deepEqual(state.todos, latest.todos);
      assert.deepEqual(state.todoSummary, latest.summary);
      assert.deepEqual(state.overview?.todoSummary, latest.summary);
      assert.equal(state.activities[0]?.pendingTodoCount, 2);
      assert.equal(state.bellBadgeCount, 2);
    };
    assert.equal(appStore.getState().overview?.eventSeq, 5);
    checkTodos();
    socket.event(5, 'todo.list.synced', latest);
    socket.event(6, 'group.message.created', { message: chat(6).messages[0] });
    assert.equal(appStore.getState().group?.messages.at(-1)?.id, '6');
    assert.equal(appStore.getState().overview?.eventSeq, 6);
    checkTodos();
  });
}

it('keeps a newer todo read through replay without skipping chat or later todo events', async () => {
  await appStore.selectActivity('B');
  const socket = TestSocket.latest;
  const full = deferred<ReturnType<typeof todoSnapshot>>();
  const latest = todoSnapshot('B', 6, 'one', 'two');
  const reads = [full.promise, latest];
  mock.method(apiClient, 'getTodos', () => reads.shift());
  const room = appStore.refreshActiveActivity();
  await setImmediate();
  await appStore.refreshTodos('B');
  assert.equal(appStore.getState().overview?.eventSeq, 3);
  socket.event(4, 'todo.list.synced', todoSnapshot('B', 4, 'one'));
  assert.deepEqual(appStore.getState().todos, latest.todos);
  assert.equal(appStore.getState().overview?.eventSeq, 4);
  full.resolve(todoSnapshot('B', 3, 'old'));
  await room;
  assert.deepEqual(appStore.getState().todos, latest.todos);
  socket.event(5, 'group.message.created', { message: chat(5).messages[0] });
  assert.equal(appStore.getState().group?.messages.at(-1)?.id, '5');
  socket.event(6, 'todo.list.synced', latest);
  socket.event(7, 'todo.list.synced', todoSnapshot('B', 7));
  assert.deepEqual(appStore.getState().todos, []);
  assert.equal(appStore.getState().bellBadgeCount, 0);
});

it('does not advance the room cursor if no todo read covers the overview', async () => {
  await appStore.selectActivity('B');
  mock.method(apiClient, 'getActivityOverview', async () => overview('B', 5));
  mock.method(apiClient, 'getTodos', async () => todoSnapshot('B', 4, 'one'));
  await assert.rejects(appStore.refreshActiveActivity(), /待办清单落后/);
  assert.equal(appStore.getState().overview?.eventSeq, 3);
  TestSocket.latest.event(4, 'group.message.created', { message: chat(4).messages[0] });
  assert.equal(appStore.getState().group?.messages.at(-1)?.id, '4');
});

it('recovers the gap from 3 to 6 even when 7 arrives before the snapshot returns', async () => {
  await appStore.selectActivity('B');
  const slow = deferred<ReturnType<typeof chat>>();
  mock.method(apiClient, 'getActivityOverview', async () => overview('B', 6));
  mock.method(apiClient, 'getGroup', () => slow.promise);
  const socket = TestSocket.latest;
  socket.event(6, 'group.message.created', { message: chat(6).messages[0] });
  await setImmediate();
  socket.event(7, 'group.message.created', { message: chat(7).messages[0] });
  slow.resolve(chat(4, 5, 6));
  await setImmediate();
  const state = appStore.getState();
  assert.deepEqual(state.group?.messages.map((m) => m.id), ['4', '5', '6', '7']);
  assert.equal(state.overview?.eventSeq, 7);
  assert.equal(state.unreadGroupCount, 2);
});

it('replays only events after the overview and deduplicates messages already in the group read', async () => {
  await appStore.selectActivity('B');
  const slow = deferred<ActivityOverview>();
  mock.method(apiClient, 'getActivityOverview', () => slow.promise);
  mock.method(apiClient, 'getGroup', async () => chat(4, 5, 6, 7, 8));
  const socket = TestSocket.latest;
  for (const seq of [6, 7, 8]) {
    socket.event(seq, 'group.message.created', { message: chat(seq).messages[0] });
  }
  appStore.markGroupRead();
  slow.resolve(overview('B', 7));
  await setImmediate();
  const state = appStore.getState();
  assert.deepEqual(state.group?.messages.map((m) => m.id), ['4', '5', '6', '7', '8']);
  assert.equal(state.overview?.eventSeq, 8);
  assert.equal(state.unreadGroupCount, 0);
});

it('discards a gap recovery and its buffered events after switching rooms', async () => {
  await appStore.selectActivity('B');
  const slow = deferred<ReturnType<typeof chat>>();
  mock.method(apiClient, 'getActivityOverview', async (id: string) => overview(id, id === 'B' ? 6 : 3));
  mock.method(apiClient, 'getGroup', (id: string) => id === 'B' ? slow.promise : { messages: [] });
  TestSocket.latest.event(6, 'group.message.created', { message: chat(6).messages[0] });
  await setImmediate();
  TestSocket.latest.event(7, 'group.message.created', { message: chat(7).messages[0] });
  await appStore.selectActivity('A');
  slow.resolve(chat(4, 5, 6));
  await setImmediate();
  const state = appStore.getState();
  assert.equal(state.overview?.activity.id, 'A');
  assert.equal(state.overview?.eventSeq, 3);
  assert.deepEqual(state.group?.messages, []);
});

it('does not replace two live ballots with a delayed one-ballot HTTP result', async () => {
  await appStore.selectActivity('B');
  const slow = deferred<VoteWrite>();
  mock.method(apiClient, 'castVote', () => slow.promise);
  const casting = consensusActions().castVote('group', 'am');
  const own = voteGroup([user.id]);
  TestSocket.latest.event(4, 'consensus.vote.changed', { voteGroup: own }, 'B', user.id);
  TestSocket.latest.event(5, 'consensus.vote.changed', { voteGroup: voteGroup([user.id, 'peer']) });
  slow.resolve({ voteGroup: own, eventSeq: 4 });
  assert.equal(await casting, true);
  const state = appStore.getState();
  assert.equal(state.consensus?.voteGroups[0]?.totalVotes, 2);
  assert.equal(state.consensus?.voteGroups[0]?.options[0]?.selectedByMe, true);
  assert.equal(state.overview?.eventSeq, 5);
});

it('orders HTTP votes per group without advancing the WebSocket cursor', async () => {
  await appStore.selectActivity('B');
  const actions = consensusActions();
  const results = [
    { voteGroup: voteGroup([user.id, 'peer']), eventSeq: 6 },
    { voteGroup: voteGroup([user.id], 'other'), eventSeq: 5 },
    { voteGroup: voteGroup([user.id]), eventSeq: 4 },
  ];
  mock.method(apiClient, 'castVote', async () => results.shift());
  for (const id of ['group', 'other', 'group']) assert.ok(await actions.castVote(id, 'am'));
  const state = appStore.getState();
  assert.deepEqual(state.consensus?.voteGroups.map((g) => g.totalVotes), [2, 1]);
  assert.equal(state.overview?.eventSeq, 3);
  TestSocket.latest.event(4, 'consensus.vote.changed', { voteGroup: voteGroup([user.id]) });
  assert.equal(appStore.getState().consensus?.voteGroups[0]?.totalVotes, 2);
  assert.equal(appStore.getState().overview?.eventSeq, 4);
});

it('preserves newer HTTP votes during refresh and rejects writes covered by a fresh snapshot', async () => {
  await appStore.selectActivity('B');
  const slow = deferred<ActivityOverview>();
  mock.method(apiClient, 'getActivityOverview', () => slow.promise);
  const refresh = appStore.refreshActiveActivity();
  appStore.applyConsensusResponse({ voteGroup: voteGroup([user.id]), eventSeq: 4 });
  slow.resolve(overview('B', 3));
  await refresh;
  assert.equal(appStore.getState().consensus?.voteGroups[0]?.totalVotes, 1);

  mock.method(apiClient, 'getConsensus', async () => ({
    eventSeq: 5, voteGroups: [voteGroup([user.id, 'peer'])], pendingProposals: [],
  }));
  await appStore.refreshActiveActivity();
  appStore.applyConsensusResponse({ voteGroup: voteGroup([user.id]), eventSeq: 4 });
  assert.equal(appStore.getState().consensus?.voteGroups[0]?.totalVotes, 2);
  assert.equal(appStore.getState().overview?.eventSeq, 3);
});

it('accepts same-millisecond proposal approval over HTTP and ignores a late older response', async () => {
  await appStore.selectActivity('B');
  TestSocket.latest.onclose?.({ code: 1006 });
  const actions = consensusActions();
  mock.method(apiClient, 'createProposal', async () => ({ proposal, eventSeq: 4 }));
  const approved = { ...proposal, approverIds: [user.id] };
  const merged = { ...approved, status: 'merged', approverIds: [user.id, 'peer'], mergedCommitId: 'new' };
  const results = [
    { proposal: approved, eventSeq: 5 },
    { proposal: merged, eventSeq: 6 },
    { proposal: approved, eventSeq: 5 },
  ];
  mock.method(apiClient, 'respondProposal', async () => results.shift());
  assert.ok(await actions.createProposal({
    title: proposal.title, summary: proposal.summary, snapshotPatch: proposal.proposedPatch,
  }));
  assert.ok(await actions.respondProposal(proposal.id, 'approve'));
  assert.deepEqual(appStore.getState().consensus?.pendingProposals, [approved]);
  assert.ok(await actions.respondProposal(proposal.id, 'approve'));
  assert.ok(await actions.respondProposal(proposal.id, 'approve'));
  assert.deepEqual(appStore.getState().consensus?.pendingProposals, [merged]);
  assert.equal(appStore.getState().overview?.negotiationSummary.pendingProposalCount, 0);
});

it('keeps one proposal and the latest vote when HTTP creation arrives last', async () => {
  await appStore.selectActivity('B');
  TestSocket.latest.event(4, 'consensus.proposal.updated', { proposal });
  const approved = { ...proposal, approverIds: [user.id] };
  TestSocket.latest.event(5, 'consensus.proposal.updated', { proposal: approved });
  appStore.applyConsensusResponse({ proposal, eventSeq: 4 });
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
