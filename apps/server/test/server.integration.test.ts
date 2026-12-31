import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { initializeSchema } from '../src/db/schema';
import { createGroupIntakeQuestions, WS_CLOSE_ACTIVITY_DELETED } from '@agree-then-go/domain';
import type {
  Activity,
  ActivityListItem,
  ActivityMember,
  ActivityOverview,
  BudgetSummary,
  ConflictItem,
  ConsensusOverview,
  FriendRequest,
  FriendsOverview,
  GroupIntakeState,
  GroupMessage,
  GroupOverview,
  HealthStatus,
  PendingProposal,
  PlanCommit,
  PrivacyExportArchive,
  PublicUserSummary,
  TodoItem,
  TodoSnapshot,
  TodoSummary,
  UserProfile,
  VoteGroup,
} from '@agree-then-go/domain';
import { createTestServerHarness, type TestServerHarness } from './fixtures/serverFixtures';

describe('AgreeThenGo Server & Realtime Collaboration Integration Suite', () => {
  let harness: TestServerHarness;
  let alice: { token: string; user: UserProfile };
  let bob: { token: string; user: UserProfile };
  let charlie: { token: string; user: UserProfile };
  let outsider: { token: string; user: UserProfile };
  let activity: Activity;
  let primaryVoteGroupId: string;

  before(async () => {
    harness = await createTestServerHarness();
  });

  after(async () => {
    await harness.cleanup();
  });

  it('1. serves /health with honest capability flags and zero leaked secrets', async () => {
    const res = await harness.requestJson<HealthStatus>('GET', '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.payload.ok, true);
    if (res.payload.ok) {
      assert.equal(res.payload.data.status, 'ok');
      assert.equal(res.payload.data.llmMode, 'rule-engine');
      assert.equal(res.payload.data.searchEnabled, false);
    }
    assert.doesNotMatch(JSON.stringify(res.payload), /secret|api_key|jwt/i);
  });

  it('2. enforces auth registration, login, conflicts, invalid tokens, and recap preference extraction', async () => {
    alice = await harness.registerUser({
      account: '13800000001',
      password: 'password123',
      nickname: '测试甲',
    });
    bob = await harness.registerUser({
      account: 'beta@example.com',
      password: 'password123',
      nickname: '测试乙',
    });
    charlie = await harness.registerUser({
      account: '13800000003',
      password: 'password123',
      nickname: '测试丙',
    });
    outsider = await harness.registerUser({
      account: 'outsider@example.com',
      password: 'password123',
      nickname: '局外人',
    });

    const dupRes = await harness.requestJson('POST', '/api/v1/auth/register', {
      body: { account: '13800000001', password: 'password123', nickname: '重复账号' },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.payload.ok, false);
    if (!dupRes.payload.ok) {
      assert.equal(dupRes.payload.error.code, 'AUTH_ACCOUNT_CONFLICT');
    }

    const badLogin = await harness.requestJson('POST', '/api/v1/auth/login', {
      body: { account: 'beta@example.com', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.payload.ok, false);
    if (!badLogin.payload.ok) {
      assert.equal(badLogin.payload.error.code, 'AUTH_INVALID_CREDENTIALS');
    }

    const unauth = await harness.requestJson('GET', '/api/v1/auth/me');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.payload.ok, false);
    if (!unauth.payload.ok) {
      assert.equal(unauth.payload.error.code, 'AUTH_TOKEN_INVALID');
    }

    const recapRes = await harness.requestJson<{ user: UserProfile }>(
      'POST',
      '/api/v1/auth/me/recaps',
      {
        token: alice.token,
        body: {
          activityTitle: '上一次周末郊游',
          dateLabel: '上周六',
          rating: 5,
          budgetPerPerson: 160,
          takeaway: '午后出发更轻松，吃清淡一点大家更舒服',
          extractPreference: true,
        },
      },
    );
    assert.equal(recapRes.status, 201);
    assert.equal(recapRes.payload.ok, true);
    if (recapRes.payload.ok) {
      assert.equal(recapRes.payload.data.user.recaps.length, 1);
      assert.equal(recapRes.payload.data.user.preferences.length, 1);
      assert.equal(recapRes.payload.data.user.preferences[0]?.source, 'recap_extracted');
    }
  });

  it('adds a privacy revision once without changing existing settings', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE users (id TEXT PRIMARY KEY, privacy_settings_json TEXT NOT NULL)');
      const saved = JSON.stringify({ enableLocalNotifications: false });
      db.prepare('INSERT INTO users VALUES (?, ?)').run('existing', saved);
      initializeSchema(db);
      const read = db.prepare('SELECT privacy_revision, privacy_settings_json, privacy_revisions_json FROM users');
      assert.equal(read.get()?.privacy_revision, 0);
      assert.equal(read.get()?.privacy_revisions_json, '{}');
      const revisions = JSON.stringify({ enableLocalNotifications: 2, shareScheduleWithGroup: 3 });
      db.prepare('UPDATE users SET privacy_revision = 3, privacy_revisions_json = ?').run(revisions);
      initializeSchema(db);
      assert.equal(read.get()?.privacy_revision, 3);
      assert.equal(read.get()?.privacy_revisions_json, revisions);
      assert.equal(read.get()?.privacy_settings_json, saved);
    } finally {
      db.close();
    }
  });

  it('rejects a delayed privacy write even when the newer write kept the previous value', async () => {
    const token = outsider.token;
    const read = async () => {
      const response = await harness.requestJson<{ user: UserProfile }>('GET', '/api/v1/auth/me', { token });
      assert.ok(response.payload.ok);
      return response.payload.data.user;
    };
    const save = (enableLocalNotifications: boolean, privacyRevision?: number) =>
      harness.requestJson('PATCH', '/api/v1/auth/me', {
        token, body: { privacySettings: { enableLocalNotifications }, privacyRevision },
      });
    const initial = await read();
    assert.equal((await save(false, initial.privacyRevision)).status, 200);
    const before = await read();
    assert.equal((await save(true)).status, 400);
    assert.equal((await read()).privacyRevision, before.privacyRevision);
    const profile = await harness.requestJson('PATCH', '/api/v1/auth/me', {
      token, body: { bio: '资料更新' },
    });
    assert.equal(profile.status, 200);
    assert.equal((await read()).privacyRevision, before.privacyRevision);
    assert.equal((await save(false, before.privacyRevision)).status, 200);
    const late = await save(true, before.privacyRevision);
    assert.equal(late.status, 409);
    assert.ok(!late.payload.ok);
    assert.equal(late.payload.error.field, 'privacySettings.enableLocalNotifications');
    const after = await read();
    assert.equal(after.privacySettings.enableLocalNotifications, false);
    assert.equal(after.privacyRevision, before.privacyRevision + 1);
    assert.equal((await save(true, after.privacyRevision)).status, 200);
  });

  it('checks field revisions independently and rejects mixed stale writes atomically', async () => {
    const token = outsider.token;
    const read = async () => {
      const response = await harness.requestJson<{ user: UserProfile }>('GET', '/api/v1/auth/me', { token });
      assert.ok(response.payload.ok);
      return response.payload.data.user;
    };
    const save = (privacyRevision: number, privacySettings: Partial<UserProfile['privacySettings']>) =>
      harness.requestJson('PATCH', '/api/v1/auth/me', { token, body: { privacySettings, privacyRevision } });
    const base = (await read()).privacyRevision;
    assert.equal((await save(base, { enableLocalNotifications: false })).status, 200);
    assert.equal((await save(base, { shareScheduleWithGroup: false })).status, 200);
    const both = await read();
    assert.equal(both.privacyRevisions.enableLocalNotifications, base + 1);
    assert.equal(both.privacyRevisions.shareScheduleWithGroup, base + 2);
    assert.equal(both.privacySettings.enableLocalNotifications, false);
    assert.equal(both.privacySettings.shareScheduleWithGroup, false);
    assert.equal((await save(base, {
      enableLocalNotifications: true, enableSystemCalendarSync: !both.privacySettings.enableSystemCalendarSync,
    })).status, 409);
    assert.equal((await save(base + 3, { enableLocalNotifications: true })).status, 409);
    assert.deepEqual(await read(), both);
    assert.equal((await save(base + 1, { enableLocalNotifications: true })).status, 200);
    assert.equal((await read()).privacySettings.enableLocalNotifications, true);
  });

  it('3. completes friend search, request flow, activity creation, direct invite, invite-link join, and 403 isolation', async () => {
    const searchRes = await harness.requestJson<{ users: PublicUserSummary[] }>(
      'GET',
      '/api/v1/friends/search?q=beta@example.com',
      { token: alice.token },
    );
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.payload.ok, true);
    if (searchRes.payload.ok) {
      assert.equal(searchRes.payload.data.users.length, 1);
      assert.equal(searchRes.payload.data.users[0]?.id, bob.user.id);
    }

    const reqRes = await harness.requestJson<{ request: FriendRequest }>(
      'POST',
      '/api/v1/friends/requests',
      {
        token: alice.token,
        body: { targetUserId: bob.user.id, greeting: '周末一起出行吧' },
      },
    );
    assert.equal(reqRes.status, 201);
    assert.equal(reqRes.payload.ok, true);
    const friendRequestId = reqRes.payload.ok ? reqRes.payload.data.request.id : '';

    const dupReq = await harness.requestJson('POST', '/api/v1/friends/requests', {
      token: alice.token,
      body: { targetUserId: bob.user.id },
    });
    assert.equal(dupReq.status, 409);
    if (!dupReq.payload.ok) {
      assert.equal(dupReq.payload.error.code, 'FRIEND_REQUEST_CONFLICT');
    }

    const acceptRes = await harness.requestJson('POST', `/api/v1/friends/requests/${friendRequestId}/respond`, {
      token: bob.token,
      body: { action: 'accept' },
    });
    assert.equal(acceptRes.status, 200);

    const aliceFriends = await harness.requestJson<FriendsOverview>('GET', '/api/v1/friends', {
      token: alice.token,
    });
    assert.equal(aliceFriends.payload.ok, true);
    if (aliceFriends.payload.ok) {
      assert.equal(aliceFriends.payload.data.friends.length, 1);
      assert.equal(aliceFriends.payload.data.friends[0]?.friend.id, bob.user.id);
    }

    const createRes = await harness.requestJson<{
      activity: Activity;
      initialCommit: PlanCommit;
    }>('POST', '/api/v1/activities', {
      token: alice.token,
      body: {
        title: '周末城市公园轻徒步',
        category: 'outing',
        dateLabel: '本周六',
        city: '杭州',
        budgetCap: 200,
        goalText: '三个人一起放松逛逛并吃顿好饭',
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.payload.ok, true);
    if (!createRes.payload.ok) {
      throw new Error('Activity creation failed');
    }
    activity = createRes.payload.data.activity;
    assert.match(createRes.payload.data.initialCommit.shortHash, /^[0-9a-f]{6}$/);

    const outsiderRes = await harness.requestJson(
      'GET',
      `/api/v1/activities/${activity.id}/overview`,
      { token: outsider.token },
    );
    assert.equal(outsiderRes.status, 403);
    if (!outsiderRes.payload.ok) {
      assert.equal(outsiderRes.payload.error.code, 'ACTIVITY_FORBIDDEN');
    }

    const inviteRes = await harness.requestJson<{ member: ActivityMember }>(
      'POST',
      `/api/v1/activities/${activity.id}/invite-friend`,
      { token: alice.token, body: { friendUserId: bob.user.id } },
    );
    assert.equal(inviteRes.status, 201);

    const joinRes = await harness.requestJson<{ activity: Activity; member: ActivityMember }>(
      'POST',
      '/api/v1/activities/join',
      {
        token: charlie.token,
        body: { inviteCode: `agreethengo://join?code=${activity.inviteCode}` },
      },
    );
    assert.equal(joinRes.status, 201);

    const bobDelete = await harness.requestJson('DELETE', `/api/v1/activities/${activity.id}`, {
      token: bob.token,
    });
    assert.equal(bobDelete.status, 403);
    if (!bobDelete.payload.ok) {
      assert.equal(bobDelete.payload.error.code, 'ACTIVITY_FORBIDDEN');
    }
  });

  it('4. runs collaborative group intake with empty-answer guard, locking, and conflict classification', async () => {
    const startRes = await harness.requestJson<{ groupIntake: GroupIntakeState }>(
      'POST',
      `/api/v1/activities/${activity.id}/group/intake/start`,
      { token: alice.token, body: {} },
    );
    assert.equal(startRes.status, 201);
    assert.equal(startRes.payload.ok, true);
    if (!startRes.payload.ok) {
      throw new Error('Start intake failed');
    }
    const { id: intakeId } = startRes.payload.data.groupIntake;
    const questions = startRes.payload.data.groupIntake.questions.map((q) => q.question);
    assert.equal(questions.length, 4);

    const blankRes = await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/group/intake/answer`,
      {
        token: alice.token,
        body: { intakeId, questionKey: 'group_time', selectedOptions: [], customText: '   ' },
      },
    );
    assert.equal(blankRes.status, 400);
    if (!blankRes.payload.ok) {
      assert.equal(blankRes.payload.error.code, 'INTAKE_EMPTY_ANSWER');
    }

    const answerPlan: Array<{
      token: string;
      answers: Record<string, { selectedOptions: string[]; customText?: string }>;
    }> = [
      {
        token: alice.token,
        answers: {
          group_time: { selectedOptions: ['上午出发（09:00-12:00）'] },
          group_activity: { selectedOptions: ['轻松散步拍照'] },
          group_food: { selectedOptions: ['清淡不吃辣'], customText: '不吃香菜' },
          group_budget: { selectedOptions: ['100-200元'] },
        },
      },
      {
        token: bob.token,
        answers: {
          group_time: { selectedOptions: ['午后出发（13:30-18:00）'] },
          group_activity: { selectedOptions: ['户外徒步高强度'] },
          group_food: { selectedOptions: ['爱甜品饮品'] },
          group_budget: { selectedOptions: ['100-200元'] },
        },
      },
      {
        token: charlie.token,
        answers: {
          group_time: { selectedOptions: ['傍晚夜场（18:00-22:00）'] },
          group_activity: { selectedOptions: ['室内展馆手作'] },
          group_food: { selectedOptions: ['微辣皆可'] },
          group_budget: { selectedOptions: ['100-200元'] },
        },
      },
    ];

    let finalConflicts: ConflictItem[] | undefined;
    for (const participant of answerPlan) {
      for (const [questionKey, ans] of Object.entries(participant.answers)) {
        const res = await harness.requestJson<{
          groupIntake: GroupIntakeState;
          conflicts?: ConflictItem[];
        }>('POST', `/api/v1/activities/${activity.id}/group/intake/answer`, {
          token: participant.token,
          body: { intakeId, questionKey, ...ans },
        });
        assert.equal(res.status, 200);
        if (res.payload.ok && res.payload.data.conflicts) {
          finalConflicts = res.payload.data.conflicts;
        }
      }
    }

    const lockedRes = await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/group/intake/answer`,
      {
        token: alice.token,
        body: { intakeId, questionKey: 'group_time', selectedOptions: ['全天都可以'] },
      },
    );
    assert.equal(lockedRes.status, 409);

    assert.ok(finalConflicts && finalConflicts.length === 4);
    const byDim = new Map(finalConflicts.map((c) => [c.dimension, c]));
    assert.equal(byDim.get('time')?.severity, 'hard_conflict');
    assert.equal(byDim.get('activity')?.severity, 'hard_conflict');
    assert.equal(byDim.get('food')?.severity, 'compatible_diff');
    assert.equal(byDim.get('budget')?.severity, 'compatible_diff');

    const consensusRes = await harness.requestJson<ConsensusOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/consensus`,
      { token: alice.token },
    );
    assert.equal(consensusRes.payload.ok, true);
    if (!consensusRes.payload.ok) {
      throw new Error('Failed to load consensus');
    }
    assert.equal(consensusRes.payload.data.voteGroups.length, 2);
    primaryVoteGroupId = consensusRes.payload.data.voteGroups[0]!.id;
  });

  it('5. guarantees atomic single-ballot mutual exclusion under concurrent vote storms', async () => {
    const consensusRes = await harness.requestJson<ConsensusOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/consensus`,
      { token: alice.token },
    );
    assert.equal(consensusRes.payload.ok, true);
    if (!consensusRes.payload.ok) {
      throw new Error('Consensus fetch failed');
    }
    const vg = consensusRes.payload.data.voteGroups.find((g) => g.id === primaryVoteGroupId)!;
    const optA = vg.options[0]!.id;
    const optB = vg.options[1]!.id;

    const badVote = await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
      token: alice.token,
      body: { voteGroupId: primaryVoteGroupId, optionId: 'invalid_option_id' },
    });
    assert.equal(badVote.status, 400);
    if (!badVote.payload.ok) {
      assert.equal(badVote.payload.error.code, 'VOTE_OPTION_INVALID');
    }

    await Promise.all([
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: alice.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optA },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: alice.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optB },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: alice.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optA },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: bob.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optB },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: bob.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optA },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: bob.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optB },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: charlie.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optA },
      }),
      harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: charlie.token,
        body: { voteGroupId: primaryVoteGroupId, optionId: optB },
      }),
    ]);

    const rawRows = harness.built.ctx.db
      .prepare('SELECT user_id, COUNT(*) AS cnt FROM vote_ballots WHERE vote_group_id = ? GROUP BY user_id')
      .all(primaryVoteGroupId) as Array<{ user_id: string; cnt: number }>;

    for (const row of rawRows) {
      assert.equal(row.cnt, 1, 'Each user must have at most 1 ballot row');
    }

    const afterStorm = await harness.requestJson<ConsensusOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/consensus`,
      { token: alice.token },
    );
    assert.equal(afterStorm.payload.ok, true);
    if (afterStorm.payload.ok) {
      const latestVg = afterStorm.payload.data.voteGroups.find(
        (g) => g.id === primaryVoteGroupId,
      )!;
      const sumCounts = latestVg.options.reduce((acc, o) => acc + o.count, 0);
      assert.equal(latestVg.totalVotes, sumCounts);
      assert.equal(latestVg.totalVotes, rawRows.length);

      const aliceOnA = latestVg.options[0]!.selectedByMe;
      if (!aliceOnA) {
        await harness.requestJson<{ voteGroup: VoteGroup }>(
          'POST',
          `/api/v1/activities/${activity.id}/consensus/vote`,
          {
            token: alice.token,
            body: { voteGroupId: primaryVoteGroupId, optionId: optA },
          },
        );
      }
      const withdrawRes = await harness.requestJson<{ voteGroup: VoteGroup }>(
        'POST',
        `/api/v1/activities/${activity.id}/consensus/vote`,
        {
          token: alice.token,
          body: { voteGroupId: primaryVoteGroupId, optionId: optA },
        },
      );
      assert.equal(withdrawRes.payload.ok, true);
      if (withdrawRes.payload.ok) {
        assert.equal(withdrawRes.payload.data.voteGroup.options[0]?.selectedByMe, false);
        assert.equal(withdrawRes.payload.data.voteGroup.options[1]?.selectedByMe, false);
      }
    }
  });

  it('6. promotes staging proposal into immutable commit only upon full approval and syncs SSOT budget', async () => {
    const propRes = await harness.requestJson<{ proposal: PendingProposal }>(
      'POST',
      `/api/v1/activities/${activity.id}/consensus/proposals`,
      {
        token: alice.token,
        body: {
          title: '确定午餐与门票分项预算',
          summary: '午餐 75 元 + 展馆门票 35 元 + 地铁往返 10 元',
          snapshotPatch: {
            budgetCap: 180,
            budgetLines: [
              { category: 'food', label: '午餐', amount: 75 },
              { category: 'ticket', label: '展馆门票', amount: 35 },
              { category: 'transport', label: '地铁往返', amount: 10 },
            ],
          },
        },
      },
    );
    assert.equal(propRes.status, 201);
    assert.equal(propRes.payload.ok, true);
    if (!propRes.payload.ok) {
      throw new Error('Proposal creation failed');
    }
    const proposalId = propRes.payload.data.proposal.id;

    await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/consensus/proposals/${proposalId}/respond`,
      { token: alice.token, body: { decision: 'approve' } },
    );
    const partialRes = await harness.requestJson<{
      proposal: PendingProposal;
      mergedCommit?: PlanCommit;
    }>(
      'POST',
      `/api/v1/activities/${activity.id}/consensus/proposals/${proposalId}/respond`,
      { token: bob.token, body: { decision: 'approve' } },
    );
    assert.equal(partialRes.payload.ok, true);
    if (partialRes.payload.ok) {
      assert.equal(partialRes.payload.data.proposal.status, 'pending');
      assert.equal(partialRes.payload.data.mergedCommit, undefined);
    }

    const commitCountBefore = harness.built.ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM plan_commits WHERE activity_id = ?')
      .get(activity.id) as { cnt: number };
    assert.equal(commitCountBefore.cnt, 1);

    const finalRes = await harness.requestJson<{
      proposal: PendingProposal;
      mergedCommit?: PlanCommit;
      budgetSummary?: BudgetSummary;
    }>(
      'POST',
      `/api/v1/activities/${activity.id}/consensus/proposals/${proposalId}/respond`,
      { token: charlie.token, body: { decision: 'approve' } },
    );
    assert.equal(finalRes.payload.ok, true);
    if (!finalRes.payload.ok) {
      throw new Error('Proposal promotion failed');
    }
    assert.equal(finalRes.payload.data.proposal.status, 'merged');
    assert.ok(finalRes.payload.data.mergedCommit);
    assert.equal(finalRes.payload.data.mergedCommit?.versionLabel, 'v2');
    assert.equal(finalRes.payload.data.budgetSummary?.perPersonTotal, 120);
    assert.equal(finalRes.payload.data.budgetSummary?.remaining, 60);

    const [overviewRes, listRes] = await Promise.all([
      harness.requestJson<ActivityOverview>(
        'GET',
        `/api/v1/activities/${activity.id}/overview`,
        { token: alice.token },
      ),
      harness.requestJson<{ activities: ActivityListItem[] }>('GET', '/api/v1/activities', {
        token: bob.token,
      }),
    ]);

    assert.equal(overviewRes.payload.ok, true);
    assert.equal(listRes.payload.ok, true);
    if (overviewRes.payload.ok && listRes.payload.ok) {
      assert.deepEqual(
        overviewRes.payload.data.budgetSummary,
        finalRes.payload.data.budgetSummary,
      );
      const listItem = listRes.payload.data.activities.find((a) => a.activity.id === activity.id);
      assert.deepEqual(listItem?.budgetSummary, finalRes.payload.data.budgetSummary);
    }

    const commitCountAfter = harness.built.ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM plan_commits WHERE activity_id = ?')
      .get(activity.id) as { cnt: number };
    assert.equal(commitCountAfter.cnt, 2);
  });

  it('7. manages todo CRUD, empty-title guard, snooze, and keeps /todos and /overview synced', async () => {
    const emptyTitleRes = await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/todos`,
      {
        token: alice.token,
        body: { title: '   ', dueLabel: '明天 10:00', assigneeName: '测试甲' },
      },
    );
    assert.equal(emptyTitleRes.status, 400);
    if (!emptyTitleRes.payload.ok) {
      assert.equal(emptyTitleRes.payload.error.code, 'TODO_EMPTY_TITLE');
    }

    const createRes = await harness.requestJson<{ todo: TodoItem; summary: TodoSummary }>(
      'POST',
      `/api/v1/activities/${activity.id}/todos`,
      {
        token: alice.token,
        body: {
          title: '提前预约展馆团体票',
          detail: '在官方小程序确认余票',
          dueLabel: '今天 18:00 前',
          dueAtIso: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
          remindOffset: '提前30分钟',
          assigneeName: '测试甲',
        },
      },
    );
    assert.equal(createRes.status, 201);
    assert.equal(createRes.payload.ok, true);
    if (!createRes.payload.ok) {
      throw new Error('Todo create failed');
    }
    const todoId = createRes.payload.data.todo.id;
    assert.equal(createRes.payload.data.summary.pendingCount, 1);
    assert.equal(createRes.payload.data.summary.soonCount, 1);

    const snoozeRes = await harness.requestJson<{ todo: TodoItem; summary: TodoSummary }>(
      'PATCH',
      `/api/v1/activities/${activity.id}/todos/${todoId}`,
      { token: alice.token, body: { snooze: true } },
    );
    assert.equal(snoozeRes.payload.ok, true);
    if (snoozeRes.payload.ok) {
      assert.equal(snoozeRes.payload.data.todo.snoozeCount, 1);
    }

    const doneRes = await harness.requestJson<{ todo: TodoItem; summary: TodoSummary }>(
      'PATCH',
      `/api/v1/activities/${activity.id}/todos/${todoId}`,
      { token: bob.token, body: { done: true } },
    );
    assert.equal(doneRes.payload.ok, true);
    if (doneRes.payload.ok) {
      assert.equal(doneRes.payload.data.summary.pendingCount, 0);
      assert.equal(doneRes.payload.data.summary.doneCount, 1);
    }

    const overviewRes = await harness.requestJson<ActivityOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/overview`,
      { token: charlie.token },
    );
    assert.equal(overviewRes.payload.ok, true);
    if (overviewRes.payload.ok) {
      assert.equal(overviewRes.payload.data.todoSummary.pendingCount, 0);
      assert.equal(overviewRes.payload.data.todoSummary.doneCount, 1);
    }

    const delRes = await harness.requestJson<{ deletedId: string; summary: TodoSummary }>(
      'DELETE',
      `/api/v1/activities/${activity.id}/todos/${todoId}`,
      { token: alice.token },
    );
    assert.equal(delRes.payload.ok, true);
    if (delRes.payload.ok) {
      assert.equal(delRes.payload.data.deletedId, todoId);
      assert.equal(delRes.payload.data.summary.doneCount, 0);
    }
  });

  it('sends opt-outs only to this account, including on reconnect without a room gap', async () => {
    const connect = (token: string) => harness.connectWs({ token, activityId: activity.id });
    const first = await connect(alice.token);
    const second = await connect(alice.token);
    const peer = await connect(bob.token);
    try {
      const hello = await first.waitForFrame((f) => f.type === 'connected');
      assert.ok(hello.type === 'connected');
      await second.waitForFrame((f) => f.type === 'connected');
      await peer.waitForFrame((f) => f.type === 'connected');
      const read = await harness.requestJson<{ user: UserProfile }>(
        'GET', '/api/v1/auth/me', { token: alice.token },
      );
      assert.ok(read.payload.ok);
      const privacyRevision = read.payload.data.user.privacyRevision;
      const write = await harness.requestJson('PATCH', '/api/v1/auth/me', {
        token: alice.token, body: { privacyRevision, privacySettings: { enableLocalNotifications: false } },
      });
      assert.equal(write.status, 200);
      const expected = { type: 'notifications.disabled', revision: privacyRevision + 1 };
      for (const client of [first, second]) {
        assert.deepEqual(await client.waitForFrame((f) =>
          f.type === 'notifications.disabled' && f.revision === expected.revision), expected);
      }
      peer.ws.send(JSON.stringify({ type: 'ping' }));
      await peer.waitForFrame((f) => f.type === 'pong');
      assert.ok(!peer.frames.some((f) => f.type === 'notifications.disabled'));
      const reconnect = await harness.connectWs({
        token: alice.token, activityId: activity.id, sinceSeq: hello.currentSeq,
      });
      try {
        assert.deepEqual(await reconnect.waitForFrame((f) => f.type === 'connected'), hello);
        assert.deepEqual(await reconnect.waitForFrame((f) => f.type === 'notifications.disabled'), expected);
      } finally {
        await reconnect.close();
      }
    } finally {
      await Promise.all([first.close(), second.close(), peer.close()]);
    }
  });

  it('8. broadcasts strictly monotonic WebSocket events across clients and detects stale sinceSeq resync', async () => {
    const outsiderCloseCode = await new Promise<number>((resolve) => {
      const badWs = new WebSocket(
        `${harness.wsBaseUrl}/ws?token=${encodeURIComponent(outsider.token)}&activityId=${encodeURIComponent(activity.id)}`,
      );
      badWs.on('close', (code) => resolve(code));
    });
    assert.equal(outsiderCloseCode, 4403);

    const clientAlice = await harness.connectWs({ token: alice.token, activityId: activity.id });
    const clientBob = await harness.connectWs({ token: bob.token, activityId: activity.id });

    try {
      await clientAlice.waitForFrame((f) => f.type === 'connected');
      await clientBob.waitForFrame((f) => f.type === 'connected');

      const msgPromise = clientBob.waitForFrame(
        (f) => f.type === 'event' && f.event.type === 'group.message.created',
      );
      await harness.requestJson<{ message: GroupMessage }>(
        'POST',
        `/api/v1/activities/${activity.id}/group/messages`,
        { token: alice.token, body: { content: '大家确认一下集合出口位置' } },
      );
      const msgFrame = await msgPromise;
      assert.equal(msgFrame.type, 'event');

      const consensusRes = await harness.requestJson<ConsensusOverview>(
        'GET',
        `/api/v1/activities/${activity.id}/consensus`,
        { token: alice.token },
      );
      const vg = consensusRes.payload.ok ? consensusRes.payload.data.voteGroups[0]! : null;
      assert.ok(vg);

      const votePromise = clientBob.waitForFrame(
        (f) => f.type === 'event' && f.event.type === 'consensus.vote.changed',
      );
      const voteResponse = await harness.requestJson<{ eventSeq: number }>(
        'POST', `/api/v1/activities/${activity.id}/consensus/vote`,
        { token: alice.token, body: { voteGroupId: vg.id, optionId: vg.options[0]!.id } },
      );
      assert.ok(voteResponse.payload.ok);
      const voteFrame = await votePromise;
      assert.equal(voteFrame.type, 'event');
      if (voteFrame.type === 'event' && voteFrame.event.type === 'consensus.vote.changed') {
        assert.equal(voteResponse.payload.data.eventSeq, voteFrame.event.seq);
        assert.equal(voteFrame.event.payload.voteGroup.options[0]?.selectedByMe, false);
      }

      const todoPromise = clientBob.waitForFrame(
        (f) => f.type === 'event' && f.event.type === 'todo.list.synced',
      );
      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/todos`, {
        token: alice.token,
        body: { title: '带充电宝和雨伞', dueLabel: '出发前', assigneeName: '测试乙' },
      });
      const todoFrame = await todoPromise;
      assert.equal(todoFrame.type, 'event');
      assert.equal(todoFrame.event.type, 'todo.list.synced');
      const todoRead = await harness.requestJson<TodoSnapshot>(
        'GET', `/api/v1/activities/${activity.id}/todos`, { token: bob.token },
      );
      assert.ok(todoRead.payload.ok);
      assert.deepEqual(todoRead.payload.data, {
        ...todoFrame.event.payload, eventSeq: todoFrame.event.seq,
      });

      const verPromise = clientBob.waitForFrame(
        (f) => f.type === 'event' && f.event.type === 'version.active.changed',
      );
      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/contingency`, {
        token: alice.token,
        body: { enable: true },
      });
      const verFrame = await verPromise;
      assert.equal(verFrame.type, 'event');
      if (verFrame.type === 'event' && verFrame.event.type === 'version.active.changed') {
        assert.equal(verFrame.event.payload.activeBranch, 'plan-b');
      }

      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/contingency`, {
        token: alice.token,
        body: { enable: false },
      });

      const eventSeqs = clientBob.frames
        .filter((f) => f.type === 'event')
        .map((f) => (f.type === 'event' ? f.event.seq : 0));
      assert.ok(eventSeqs.length >= 4);
      for (let i = 1; i < eventSeqs.length; i += 1) {
        assert.ok(eventSeqs[i]! > eventSeqs[i - 1]!, 'Event seq must be strictly monotonic');
      }

      const staleClient = await harness.connectWs({
        token: charlie.token,
        activityId: activity.id,
        sinceSeq: 1,
      });
      try {
        const resyncFrame = await staleClient.waitForFrame((f) => f.type === 'resync_required');
        assert.equal(resyncFrame.type, 'resync_required');
        if (resyncFrame.type === 'resync_required') {
          assert.equal(resyncFrame.sinceSeq, 1);
          assert.ok(resyncFrame.currentSeq > 1);
        }
      } finally {
        await staleClient.close();
      }
    } finally {
      await clientAlice.close();
      await clientBob.close();
    }
  });

  it('9. exports clean user-scoped privacy JSON archive and cascade-deletes all child rows on activity removal', async () => {
    const groupRes = await harness.requestJson<GroupOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/group`,
      { token: alice.token },
    );
    assert.equal(groupRes.payload.ok, true);
    if (groupRes.payload.ok) {
      assert.ok(groupRes.payload.data.messages.length >= 1);
    }

    const aliceExport = await harness.requestJson<PrivacyExportArchive>(
      'GET',
      '/api/v1/privacy/export',
      { token: alice.token },
    );
    assert.equal(aliceExport.status, 200);
    assert.equal(aliceExport.payload.ok, true);
    const serializedAlice = JSON.stringify(aliceExport.payload);
    assert.doesNotMatch(serializedAlice, /password_hash|passwordHash|scrypt\$/);
    if (aliceExport.payload.ok) {
      assert.equal(aliceExport.payload.data.activities.length, 1);
      assert.ok(aliceExport.payload.data.commits.length >= 3);
      assert.ok(aliceExport.payload.data.todos.length >= 1);
    }

    const outsiderExport = await harness.requestJson<PrivacyExportArchive>(
      'GET',
      '/api/v1/privacy/export',
      { token: outsider.token },
    );
    assert.equal(outsiderExport.payload.ok, true);
    if (outsiderExport.payload.ok) {
      assert.equal(outsiderExport.payload.data.activities.length, 0);
      assert.equal(outsiderExport.payload.data.commits.length, 0);
      assert.equal(outsiderExport.payload.data.todos.length, 0);
    }

    const clients = await Promise.all([alice, bob].map(({ token }) =>
      harness.connectWs({ token, activityId: activity.id }),
    ));
    const closed = clients.map(({ ws }) => once(ws, 'close', { signal: AbortSignal.timeout(3000) }));
    const deleteRes = await harness.requestJson<{ deletedId: string }>(
      'DELETE',
      `/api/v1/activities/${activity.id}`,
      { token: alice.token },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.payload.ok, true);

    try {
      for (const client of clients) {
        await client.waitForFrame((f) => f.type === 'event' && f.event.type === 'activity.deleted');
      }
      for (const [code] of await Promise.all(closed)) assert.equal(code, WS_CLOSE_ACTIVITY_DELETED);
      assert.equal(harness.built.ctx.hub.getRoomSize(activity.id), 0);
    } finally {
      await Promise.all(clients.map((client) => client.close()));
    }

    const tablesToCheck = [
      'activities',
      'activity_members',
      'plan_commits',
      'pending_proposals',
      'group_messages',
      'group_intakes',
      'group_answers',
      'conflicts',
      'vote_groups',
      'todos',
    ] as const;

    for (const table of tablesToCheck) {
      const col = table === 'activities' ? 'id' : 'activity_id';
      const row = harness.built.ctx.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${col} = ?`)
        .get(activity.id) as { cnt: number };
      assert.equal(row.cnt, 0, `Table ${table} must have 0 residual rows after cascade delete`);
    }

    const residualBallots = harness.built.ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM vote_ballots')
      .get() as { cnt: number };
    assert.equal(residualBallots.cnt, 0, 'vote_ballots must be cascade cleared');
  });
  it('updates pending approvals on both join paths and restores branch budgets online and on reload', async () => {
    const base = '/api/v1/activities';
    const created = await harness.requestJson<{ activity: Activity }>('POST', base, {
      token: alice.token,
      body: { title: '预算测试', category: 'outing', dateLabel: '周六', city: '杭州', budgetCap: 200 },
    });
    assert.ok(created.payload.ok);
    const { id, inviteCode } = created.payload.data.activity;
    const path = base + '/' + id;
    const toggle = (enable: boolean) => harness.requestJson('POST', path + '/consensus/contingency', {
      token: alice.token, body: { enable },
    });
    assert.equal((await toggle(true)).status, 200);
    const proposals = path + '/consensus/proposals';
    const stale = await harness.requestJson('POST', proposals, {
      token: alice.token,
      body: {
        title: '主干预算', summary: '调整预算', snapshotPatch: { budgetCap: 250 },
        baseCommitId: created.payload.data.activity.activeCommitId,
      },
    });
    assert.equal(stale.status, 409);
    const createdProposal = await harness.requestJson<{ proposal: PendingProposal }>('POST', proposals, {
      token: alice.token,
      body: { title: '雨备预算', summary: '调整预算', snapshotPatch: { budgetCap: 300 } },
    });
    assert.ok(createdProposal.payload.ok);
    assert.equal(createdProposal.payload.data.proposal.targetBranch, 'plan-b');
    assert.ok(createdProposal.payload.data.proposal.baseCommitId);
    const pid = createdProposal.payload.data.proposal.id;
    const approve = async (token: string) => {
      const res = await harness.requestJson<{ proposal: PendingProposal }>(
        'POST', proposals + '/' + pid + '/respond', { token, body: { decision: 'approve' } },
      );
      assert.ok(res.payload.ok);
      return res.payload.data.proposal;
    };

    const owner = await harness.connectWs({ token: alice.token, activityId: id });
    try {
      await harness.requestJson('POST', base + '/join', { token: charlie.token, body: { inviteCode } });
      await owner.waitForFrame((f) => f.type === 'event' && f.event.type === 'consensus.proposal.updated'
        && f.event.payload.proposal.requiredMemberIds.includes(charlie.user.id));
      assert.equal((await approve(alice.token)).status, 'pending');
      await harness.requestJson('POST', path + '/invite-friend', {
        token: alice.token, body: { friendUserId: bob.user.id },
      });
      await owner.waitForFrame((f) => f.type === 'event' && f.event.type === 'consensus.proposal.updated'
        && f.event.payload.proposal.requiredMemberIds.includes(bob.user.id)
        && f.event.payload.proposal.approverIds.includes(alice.user.id));
      // Simulate a pending record from before the membership fix.
      harness.built.ctx.db.prepare('UPDATE pending_proposals SET required_member_ids_json = ? WHERE id = ?')
        .run(JSON.stringify([alice.user.id, charlie.user.id]), pid);
      assert.equal((await approve(charlie.token)).status, 'pending');
      assert.equal((await toggle(false)).status, 200);
      const wrongBranch = await harness.requestJson('POST', proposals + '/' + pid + '/respond', {
        token: bob.token, body: { decision: 'approve' },
      });
      assert.equal(wrongBranch.status, 409);
      const main = await harness.requestJson<ActivityOverview>('GET', path + '/overview', {
        token: alice.token,
      });
      assert.ok(main.payload.ok);
      assert.ok(main.payload.data.activeCommit);
      assert.equal(main.payload.data.activeCommit.snapshot.budgetCap, 200);
      assert.equal(main.payload.data.negotiationSummary.pendingProposalCount, 1);
      assert.equal((await toggle(true)).status, 200);
      assert.equal((await approve(bob.token)).status, 'merged');
    } finally {
      await owner.close();
    }

    const peer = await harness.connectWs({ token: bob.token, activityId: id });
    try {
      for (const enable of [false, true]) {
        const cap = enable ? 300 : 200;
        assert.equal((await toggle(enable)).status, 200);
        const frame = await peer.waitForFrame((f) => f.type === 'event'
          && f.event.type === 'version.active.changed' && f.event.payload.activeBranch === (enable ? 'plan-b' : 'main'));
        assert.ok(frame.type === 'event' && frame.event.type === 'version.active.changed');
        assert.equal(frame.event.payload.activeCommit.snapshot.budgetCap, cap);
        assert.equal(frame.event.payload.budgetSummary.budgetCap, cap);
        const opts = { token: bob.token };
        const overview = await harness.requestJson<ActivityOverview>('GET', path + '/overview', opts);
        assert.ok(overview.payload.ok);
        assert.equal(overview.payload.data.activity.budgetCap, cap);
        assert.ok(overview.payload.data.budgetSummary);
        assert.equal(overview.payload.data.budgetSummary.budgetCap, cap);
        const list = await harness.requestJson<{ activities: ActivityListItem[] }>('GET', base, opts);
        assert.ok(list.payload.ok);
        assert.equal(list.payload.data.activities.find((item) => item.activity.id === id)?.activity.budgetCap, cap);
        assert.equal(harness.built.ctx.db.prepare('SELECT budget_cap FROM activities WHERE id = ?').get(id)?.budget_cap, cap);
      }
    } finally {
      await peer.close();
    }
  });
  it('rejects approvals on superseded or unknown bases but allows retiring stale proposals', async () => {
    const created = await harness.requestJson<{ activity: Activity }>('POST', '/api/v1/activities', {
      token: alice.token,
      body: { title: '版本检查', category: 'outing', dateLabel: '周日', city: '杭州', budgetCap: 200 },
    });
    assert.ok(created.payload.ok);
    const { id, activeCommitId } = created.payload.data.activity;
    const path = '/api/v1/activities/' + id + '/consensus/proposals';
    const create = async (budgetCap: number) => {
      const res = await harness.requestJson<{ proposal: PendingProposal }>('POST', path, {
        token: alice.token,
        body: { title: '预算', summary: '调整上限', snapshotPatch: { budgetCap }, baseCommitId: activeCommitId },
      });
      assert.ok(res.payload.ok);
      return res.payload.data.proposal.id;
    };
    const respond = (pid: string, decision: 'approve' | 'reject') =>
      harness.requestJson('POST', path + '/' + pid + '/respond', {
        token: alice.token, body: { decision },
      });
    const first = await create(190);
    const second = await create(210);
    const legacy = await create(220);
    harness.built.ctx.db.prepare(
      'UPDATE pending_proposals SET base_commit_id = NULL, target_branch = NULL WHERE id = ?',
    ).run(legacy);
    assert.equal((await respond(legacy, 'approve')).status, 409);
    assert.equal((await respond(first, 'approve')).status, 200);
    assert.equal((await respond(second, 'approve')).status, 409);
    assert.equal((await respond(second, 'reject')).status, 200);
    assert.equal((await respond(legacy, 'reject')).status, 200);
    const read = await harness.requestJson<ActivityOverview>('GET', '/api/v1/activities/' + id + '/overview', {
      token: alice.token,
    });
    assert.ok(read.payload.ok);
    assert.ok(read.payload.data.activeCommit);
    assert.equal(read.payload.data.activeCommit.snapshot.budgetCap, 190);
    assert.equal(read.payload.data.negotiationSummary.pendingProposalCount, 0);
  });

  it('rejects stale and invalid answers without locking the new round or advancing its sequence', async () => {
    const token = alice.token;
    const created = await harness.requestJson<{ activity: Activity }>('POST', '/api/v1/activities', {
      token, body: { title: '问答换轮', category: 'outing', dateLabel: '周六', city: '杭州', budgetCap: 200 },
    });
    assert.ok(created.payload.ok);
    const path = '/api/v1/activities/' + created.payload.data.activity.id + '/group';
    const question = createGroupIntakeQuestions('outing')[0]!;
    const start = async (options: string[]) => {
      const res = await harness.requestJson<{ groupIntake: GroupIntakeState; eventSeq: number }>(
        'POST', path + '/intake/start', {
          token, body: { questions: [{ ...question, options, multiSelect: false, allowCustomText: false }] },
        },
      );
      assert.ok(res.payload.ok);
      return res.payload.data;
    };
    const old = await start(['上午', '下午']);
    const duplicate = await harness.requestJson('POST', path + '/intake/start', {
      token, body: { questions: [question, question] },
    });
    assert.equal(duplicate.status, 400);
    const current = await start(['下午', '晚上']);
    const answer = (intakeId: string | undefined, selectedOptions: string[], customText?: string) =>
      harness.requestJson('POST', path + '/intake/answer', {
        token, body: { intakeId, questionKey: question.key, selectedOptions, customText },
      });
    const id = current.groupIntake.id;
    assert.equal((await answer(old.groupIntake.id, ['上午'])).status, 409);
    assert.equal((await answer(old.groupIntake.id, ['下午'])).status, 409);
    assert.equal((await answer(undefined, ['下午'])).status, 400);
    assert.equal((await answer(id, ['上午'])).status, 400);
    assert.equal((await answer(id, ['下午', '晚上'])).status, 400);
    assert.equal((await answer(id, [], '自填')).status, 400);
    const read = await harness.requestJson<GroupOverview>('GET', path, { token });
    assert.ok(read.payload.ok);
    assert.equal(read.payload.data.eventSeq, current.eventSeq);
    assert.deepEqual(read.payload.data.groupIntake, current.groupIntake);
    assert.equal((await answer(id, ['晚上'])).status, 200);
  });

  it('locks completed intake rounds and preserves ballots when a new member joins', async () => {
    const base = '/api/v1/activities';
    const created = await harness.requestJson<{ activity: Activity }>('POST', base, {
      token: alice.token,
      body: { title: '问答锁定', category: 'outing', dateLabel: '周六', city: '杭州', budgetCap: 200 },
    });
    assert.ok(created.payload.ok);
    const { id, inviteCode } = created.payload.data.activity;
    const path = base + '/' + id;
    const join = (token: string) => harness.requestJson('POST', base + '/join', {
      token, body: { inviteCode },
    });
    const question = createGroupIntakeQuestions('outing')[0]!;
    const start = await harness.requestJson<{ eventSeq: number; groupIntake: GroupIntakeState }>(
      'POST', path + '/group/intake/start', {
        token: alice.token, body: { questions: [question] },
      },
    );
    assert.ok(start.payload.ok);
    const intakeId = start.payload.data.groupIntake.id;
    const owner = await harness.connectWs({ token: alice.token, activityId: id });
    try {
      assert.equal((await join(bob.token)).status, 201);
      const frame = await owner.waitForFrame((f) =>
        f.type === 'event' && f.event.type === 'group.intake.updated');
      assert.ok(frame.type === 'event' && frame.event.type === 'group.intake.updated');
      const read = await harness.requestJson<GroupOverview>('GET', path + '/group', {
        token: bob.token,
      });
      assert.ok(read.payload.ok);
      assert.equal(read.payload.data.eventSeq, frame.event.seq);
      assert.deepEqual(read.payload.data.groupIntake, frame.event.payload.groupIntake);
      assert.ok(frame.event.payload.groupIntake.requiredMemberIds.includes(bob.user.id));
    } finally {
      await owner.close();
    }
    const answer = (token: string, index: number) => harness.requestJson<{
      eventSeq: number; groupIntake: GroupIntakeState;
    }>('POST', path + '/group/intake/answer', {
      token, body: { intakeId, questionKey: question.key, selectedOptions: [question.options[index]] },
    });
    const first = await answer(alice.token, 0);
    assert.ok(first.payload.ok);
    assert.equal(first.payload.data.groupIntake.status, 'active');
    const last = await answer(bob.token, 1);
    assert.ok(last.payload.ok);
    assert.equal(last.payload.data.groupIntake.status, 'completed');
    assert.ok(last.payload.data.eventSeq > first.payload.data.eventSeq);
    assert.ok(first.payload.data.eventSeq > start.payload.data.eventSeq);
    const getVotes = async () => {
      const read = await harness.requestJson<ConsensusOverview>('GET', path + '/consensus', {
        token: alice.token,
      });
      assert.ok(read.payload.ok);
      return read.payload.data;
    };
    const before = await getVotes();
    assert.equal(before.eventSeq, last.payload.data.eventSeq + 1);
    const group = before.voteGroups[0]!;
    const vote = await harness.requestJson('POST', path + '/consensus/vote', {
      token: alice.token, body: { voteGroupId: group.id, optionId: group.options[0]!.id },
    });
    assert.equal(vote.status, 200);
    assert.equal((await join(charlie.token)).status, 201);
    const voted = await getVotes();
    assert.equal(voted.voteGroups[0]?.totalVotes, 1);
    assert.equal((await answer(charlie.token, 0)).status, 409);
    assert.deepEqual(await getVotes(), voted);
  });

  it('matches proposal HTTP sequence numbers to broadcasts, including the separate merge event', async () => {
    const base = '/api/v1/activities';
    const created = await harness.requestJson<{ activity: Activity }>('POST', base, {
      token: alice.token,
      body: { title: '协商序号', category: 'outing', dateLabel: '周日', city: '杭州', budgetCap: 200 },
    });
    assert.ok(created.payload.ok);
    const { id, inviteCode } = created.payload.data.activity;
    const joined = await harness.requestJson('POST', base + '/join', {
      token: bob.token, body: { inviteCode },
    });
    assert.equal(joined.status, 201);
    const peer = await harness.connectWs({ token: bob.token, activityId: id });
    const path = base + '/' + id + '/consensus';
    try {
      let previous = 0;
      let pid = '';
      for (const [token, expectedApprovals] of [[alice.token, 0], [alice.token, 1], [bob.token, 2]] as const) {
        const route = path + '/proposals' + (pid ? '/' + pid + '/respond' : '');
        const body = pid
          ? { decision: 'approve' }
          : { title: '调整预算', summary: '下调预算上限', snapshotPatch: { budgetCap: 180 } };
        const res = await harness.requestJson<{ eventSeq: number; proposal: PendingProposal }>(
          'POST', route, { token, body },
        );
        assert.ok(res.payload.ok);
        const { proposal, eventSeq } = res.payload.data;
        pid = proposal.id;
        const frame = await peer.waitForFrame((f) => f.type === 'event'
          && f.event.type === 'consensus.proposal.updated'
          && f.event.payload.proposal.approverIds.length === expectedApprovals);
        assert.ok(frame.type === 'event' && frame.event.type === 'consensus.proposal.updated');
        assert.deepEqual(frame.event.payload.proposal, proposal);
        assert.equal(eventSeq, frame.event.seq);
        assert.ok(eventSeq > previous);
        previous = eventSeq;
      }
      const version = await peer.waitForFrame((f) => f.type === 'event' && f.event.type === 'version.active.changed');
      assert.ok(version.type === 'event');
      assert.equal(version.event.seq, previous + 1);
      const snapshot = await harness.requestJson<ConsensusOverview>('GET', path, { token: bob.token });
      assert.ok(snapshot.payload.ok);
      assert.equal(snapshot.payload.data.eventSeq, version.event.seq);
    } finally {
      await peer.close();
    }
  });
});
