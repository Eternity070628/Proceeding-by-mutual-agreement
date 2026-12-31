import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActivityListItem, ActivityOverview, PrivacyExportArchive } from '@agree-then-go/domain';
import { createTestServerHarness } from './fixtures/serverFixtures';
import { activitiesPath, appendVersion, createActivity, registerPair } from './fixtures/laneD';

test('列表、概览和导出逐条隔离异常快照，保留合法零预算、非零预算和历史指针', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner, peer } = await registerPair(server);
  const { token } = owner;
  const zero = await createActivity(server, token, 0);
  const paid = await createActivity(server, token);
  const paidId = appendVersion(server, paid);
  const broken = await createActivity(server, token);
  const badId = appendVersion(server, broken, '{"private-marker":');
  const hidden = await createActivity(server, peer.token);
  const hiddenId = appendVersion(server, hidden, '{"title":"private-marker"}');
  const db = server.built.ctx.db;
  const history = () => ({
    rows: db.prepare('SELECT * FROM plan_commits ORDER BY id').all(),
    pointers: db.prepare('SELECT * FROM activities ORDER BY id').all(),
  });
  const before = history();
  const list = await server.requestJson<{ activities: ActivityListItem[] }>(
    'GET', activitiesPath, { token },
  );
  assert.ok(list.payload.ok);
  const items = list.payload.data.activities;
  assert.equal(items.length, 3);
  const item = items.find((i) => i.activity.id === broken.id);
  assert.ok(item);
  assert.equal(item.budgetSummary, null);
  assert.equal(item.commitError?.commitId, badId);
  assert.equal(item.commitError?.activityId, broken.id);
  assert.match(item.commitError.reason, /快照/);
  assert.equal(item.activity.budgetCap, broken.budgetCap);
  for (const [activity, amount] of [[zero, 0], [paid, 48], [broken, null]] as const) {
    const summary = items.find((i) => i.activity.id === activity.id);
    assert.ok(summary);
    const res = await server.requestJson<ActivityOverview>(
      'GET', activitiesPath + '/' + activity.id + '/overview', { token },
    );
    assert.ok(res.payload.ok);
    const overview = res.payload.data;
    assert.deepEqual(overview.budgetSummary, summary.budgetSummary);
    assert.deepEqual(overview.commitError, summary.commitError);
    if (amount === null) {
      assert.equal(overview.activeCommit, null);
      assert.equal(overview.activity.activeCommitId, badId);
      assert.equal(overview.members.length, 1);
    } else {
      assert.equal(summary.commitError, undefined);
      assert.equal(overview.budgetSummary?.perPersonTotal, amount);
      assert.equal(overview.budgetSummary?.budgetCap, activity.budgetCap);
    }
    assert.ok(!JSON.stringify(overview).includes('private-marker'));
  }
  const archive = async (auth: string) => {
    const res = await server.requestJson<PrivacyExportArchive>('GET', '/api/v1/privacy/export', {
      token: auth,
    });
    assert.ok(res.payload.ok);
    assert.ok(!JSON.stringify(res.payload.data).includes('private-marker'));
    return res.payload.data;
  };
  const exported = await archive(token);
  assert.deepEqual(exported.commitErrors, [item.commitError]);
  assert.deepEqual(exported.commits.map((c) => c.id).sort(),
    [zero.activeCommitId, paid.activeCommitId, paidId, broken.activeCommitId].sort());
  const other = await archive(peer.token);
  assert.deepEqual(other.commitErrors?.map((e) => e.commitId), [hiddenId]);
  assert.deepEqual(other.commits.map((c) => c.id), [hidden.activeCommitId]);
  assert.equal((await server.requestJson('GET', activitiesPath + '/' + broken.id + '/overview',
    { token: peer.token })).status, 403);
  const path = activitiesPath + '/' + broken.id + '/consensus';
  assert.equal((await server.requestJson('GET', path, { token })).status, 200);
  const broadcast = t.mock.method(server.built.ctx.hub, 'broadcast');
  for (const enable of [true, false]) {
    const switchBranch = await server.requestJson('POST', path + '/contingency', {
      token, body: { enable },
    });
    assert.equal(switchBranch.status, 409);
  }
  assert.equal(broadcast.mock.callCount(), 0);
  assert.deepEqual(history(), before);
});

test('无当前指针沿用初始化逻辑，非当前坏版本只在导出中标记', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner: { token } } = await registerPair(server);
  const initial = await createActivity(server, token, 150);
  const healthy = await createActivity(server, token);
  const oldId = appendVersion(server, healthy, '{}');
  const db = server.built.ctx.db;
  db.prepare('UPDATE activities SET active_commit_id = NULL WHERE id = ?').run(initial.id);
  db.prepare('UPDATE activities SET active_commit_id = ? WHERE id = ?')
    .run(healthy.activeCommitId, healthy.id);
  const list = await server.requestJson<{ activities: ActivityListItem[] }>(
    'GET', activitiesPath, { token },
  );
  assert.ok(list.payload.ok);
  assert.equal(list.payload.data.activities.length, 2);
  for (const item of list.payload.data.activities) {
    assert.equal(item.commitError, undefined);
    assert.equal(item.budgetSummary?.budgetCap, item.activity.budgetCap);
    const read = await server.requestJson<ActivityOverview>(
      'GET', activitiesPath + '/' + item.activity.id + '/overview', { token },
    );
    assert.ok(read.payload.ok);
    assert.equal(read.payload.data.commitError, undefined);
    assert.deepEqual(read.payload.data.budgetSummary, item.budgetSummary);
  }
  const result = await server.requestJson<PrivacyExportArchive>('GET', '/api/v1/privacy/export', { token });
  assert.ok(result.payload.ok);
  assert.deepEqual(result.payload.data.commitErrors?.map((err) => err.commitId), [oldId]);
});

test('悬空指针和跨活动指针不能退回零预算或读取其他活动的版本', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner, peer } = await registerPair(server);
  const { token } = owner;
  const own = await createActivity(server, token);
  const other = await createActivity(server, peer.token);
  const db = server.built.ctx.db;
  const path = activitiesPath + '/' + own.id;
  for (const pointer of ['missing', other.activeCommitId]) {
    db.prepare('UPDATE activities SET active_commit_id = ? WHERE id = ?').run(pointer, own.id);
    const list = await server.requestJson<{ activities: ActivityListItem[] }>(
      'GET', activitiesPath, { token },
    );
    const read = await server.requestJson<ActivityOverview>('GET', path + '/overview', { token });
    assert.ok(list.payload.ok && read.payload.ok);
    const item = list.payload.data.activities[0];
    assert.equal(item?.budgetSummary, null);
    assert.equal(item.commitError?.commitId, pointer);
    assert.deepEqual(read.payload.data.commitError, item.commitError);
    assert.equal(read.payload.data.activeCommit, null);
    assert.equal(read.payload.data.budgetSummary, null);
    const fork = await server.requestJson('POST', path + '/consensus/contingency', {
      token, body: { enable: true },
    });
    assert.equal(fork.status, 404);
  }
});

test('异常基准不能创建或批准提案，既有提案仍可驳回', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner: { token } } = await registerPair(server);
  const activity = await createActivity(server, token);
  const path = activitiesPath + '/' + activity.id + '/consensus/proposals';
  const body = { title: '预算', summary: '调整上限', snapshotPatch: { budgetCap: 150 } };
  const created = await server.requestJson<{ proposal: { id: string } }>('POST', path, {
    token, body: { ...body, baseCommitId: activity.activeCommitId },
  });
  assert.ok(created.payload.ok);
  const { db, hub } = server.built.ctx;
  const id = created.payload.data.proposal.id;
  const baseCommitId = appendVersion(server, activity, '{}');
  // Simulate a legacy proposal referencing an unreadable snapshot without editing history.
  db.prepare('UPDATE pending_proposals SET base_commit_id = ? WHERE id = ?').run(baseCommitId, id);
  const state = () => ({
    activities: db.prepare('SELECT * FROM activities').all(),
    commits: db.prepare('SELECT * FROM plan_commits').all(),
    proposals: db.prepare('SELECT * FROM pending_proposals').all(),
  });
  const before = state();
  const broadcast = t.mock.method(hub, 'broadcast');
  for (const input of [body, { ...body, baseCommitId }]) {
    const attempt = await server.requestJson('POST', path, { token, body: input });
    assert.equal(attempt.status, 409);
  }
  const respond = path + '/' + id + '/respond';
  const response = await server.requestJson('POST', respond, {
    token, body: { decision: 'approve' },
  });
  assert.equal(response.status, 409);
  assert.equal(broadcast.mock.callCount(), 0);
  assert.deepEqual(state(), before);
  const rejected = await server.requestJson('POST', respond, { token, body: { decision: 'reject' } });
  assert.equal(rejected.status, 200);
  assert.equal(state().proposals[0]?.status, 'rejected');
  assert.equal(broadcast.mock.callCount(), 1);
});
