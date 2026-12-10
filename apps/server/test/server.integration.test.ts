import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';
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

    // Duplicate account returns 409 AUTH_ACCOUNT_CONFLICT
    const dupRes = await harness.requestJson('POST', '/api/v1/auth/register', {
      body: { account: '13800000001', password: 'password123', nickname: '重复账号' },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.payload.ok, false);
    if (!dupRes.payload.ok) {
      assert.equal(dupRes.payload.error.code, 'AUTH_ACCOUNT_CONFLICT');
    }

    // Wrong password returns 401 AUTH_INVALID_CREDENTIALS
    const badLogin = await harness.requestJson('POST', '/api/v1/auth/login', {
      body: { account: 'beta@example.com', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);
    assert.equal(badLogin.payload.ok, false);
    if (!badLogin.payload.ok) {
      assert.equal(badLogin.payload.error.code, 'AUTH_INVALID_CREDENTIALS');
    }

    // Missing token returns 401 AUTH_TOKEN_INVALID
    const unauth = await harness.requestJson('GET', '/api/v1/auth/me');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.payload.ok, false);
    if (!unauth.payload.ok) {
      assert.equal(unauth.payload.error.code, 'AUTH_TOKEN_INVALID');
    }

    // Recap creation with extractPreference appends a structured preference tag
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

  it('3. completes friend search, request flow, activity creation, direct invite, invite-link join, and 403 isolation', async () => {
    // Search registered users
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

    // Alice sends friend request to Bob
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

    // Duplicate pending request returns 409 FRIEND_REQUEST_CONFLICT
    const dupReq = await harness.requestJson('POST', '/api/v1/friends/requests', {
      token: alice.token,
      body: { targetUserId: bob.user.id },
    });
    assert.equal(dupReq.status, 409);
    if (!dupReq.payload.ok) {
      assert.equal(dupReq.payload.error.code, 'FRIEND_REQUEST_CONFLICT');
    }

    // Bob accepts friend request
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

    // Alice creates an activity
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

    // Outsider cannot access activity routes -> 403 ACTIVITY_FORBIDDEN
    const outsiderRes = await harness.requestJson(
      'GET',
      `/api/v1/activities/${activity.id}/overview`,
      { token: outsider.token },
    );
    assert.equal(outsiderRes.status, 403);
    if (!outsiderRes.payload.ok) {
      assert.equal(outsiderRes.payload.error.code, 'ACTIVITY_FORBIDDEN');
    }

    // Alice invites friend Bob directly
    const inviteRes = await harness.requestJson<{ member: ActivityMember }>(
      'POST',
      `/api/v1/activities/${activity.id}/invite-friend`,
      { token: alice.token, body: { friendUserId: bob.user.id } },
    );
    assert.equal(inviteRes.status, 201);

    // Charlie joins via full invite link containing inviteCode
    const joinRes = await harness.requestJson<{ activity: Activity; member: ActivityMember }>(
      'POST',
      '/api/v1/activities/join',
      {
        token: charlie.token,
        body: { inviteCode: `agreethengo://join?code=${activity.inviteCode}` },
      },
    );
    assert.equal(joinRes.status, 201);

    // Non-owner Bob cannot delete activity -> 403 ACTIVITY_FORBIDDEN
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
    const questions = startRes.payload.data.groupIntake.questions.map((q) => q.question);
    assert.equal(questions.length, 4);

    // Blank submission must be blocked with 400 INTAKE_EMPTY_ANSWER
    const blankRes = await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/group/intake/answer`,
      {
        token: alice.token,
        body: { questionKey: 'group_time', selectedOptions: [], customText: '   ' },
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
          body: { questionKey, ...ans },
        });
        assert.equal(res.status, 200);
        if (res.payload.ok && res.payload.data.conflicts) {
          finalConflicts = res.payload.data.conflicts;
        }
      }
    }

    // Re-answering a locked question is rejected
    const lockedRes = await harness.requestJson(
      'POST',
      `/api/v1/activities/${activity.id}/group/intake/answer`,
      {
        token: alice.token,
        body: { questionKey: 'group_time', selectedOptions: ['全天都可以'] },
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

    // Invalid optionId rejected with 400 VOTE_OPTION_INVALID
    const badVote = await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
      token: alice.token,
      body: { voteGroupId: primaryVoteGroupId, optionId: 'invalid_option_id' },
    });
    assert.equal(badVote.status, 400);
    if (!badVote.payload.ok) {
      assert.equal(badVote.payload.error.code, 'VOTE_OPTION_INVALID');
    }

    // Fire 12 concurrent requests across Alice, Bob, and Charlie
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

    // Check raw SQLite uniqueness invariant: at most 1 ballot row per user
    const rawRows = harness.built.ctx.db
      .prepare('SELECT user_id, COUNT(*) AS cnt FROM vote_ballots WHERE vote_group_id = ? GROUP BY user_id')
      .all(primaryVoteGroupId) as Array<{ user_id: string; cnt: number }>;

    for (const row of rawRows) {
      assert.equal(row.cnt, 1, 'Each user must have at most 1 ballot row');
    }

    // Deterministic switch & withdraw check for Alice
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

      // Ensure Alice is on optA, then click optA again to withdraw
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

    // Alice and Bob approve (2/3) -> must stay in staging, zero new commit written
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

    // Charlie approves (3/3) -> atomically promotes to immutable v2 commit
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

    // Verify SSOT budget matches identically across /overview and /activities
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

    // Verify v1 commit was never mutated or deleted (Immutable History)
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

    // Snooze increments snoozeCount
    const snoozeRes = await harness.requestJson<{ todo: TodoItem; summary: TodoSummary }>(
      'PATCH',
      `/api/v1/activities/${activity.id}/todos/${todoId}`,
      { token: alice.token, body: { snooze: true } },
    );
    assert.equal(snoozeRes.payload.ok, true);
    if (snoozeRes.payload.ok) {
      assert.equal(snoozeRes.payload.data.todo.snoozeCount, 1);
    }

    // Complete todo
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

    // Delete todo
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

  it('8. broadcasts strictly monotonic WebSocket events across clients and detects stale sinceSeq resync', async () => {
    // Non-member WebSocket must be rejected with 4403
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

      // 1. Group message broadcast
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

      // 2. Vote broadcast (must not leak Alice's selectedByMe=true)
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
      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/vote`, {
        token: alice.token,
        body: { voteGroupId: vg.id, optionId: vg.options[0]!.id },
      });
      const voteFrame = await votePromise;
      assert.equal(voteFrame.type, 'event');
      if (voteFrame.type === 'event' && voteFrame.event.type === 'consensus.vote.changed') {
        assert.equal(voteFrame.event.payload.voteGroup.options[0]?.selectedByMe, false);
      }

      // 3. Todo sync broadcast
      const todoPromise = clientBob.waitForFrame(
        (f) => f.type === 'event' && f.event.type === 'todo.list.synced',
      );
      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/todos`, {
        token: alice.token,
        body: { title: '带充电宝和雨伞', dueLabel: '出发前', assigneeName: '测试乙' },
      });
      const todoFrame = await todoPromise;
      assert.equal(todoFrame.type, 'event');

      // 4. Contingency branch switch -> version.active.changed broadcast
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

      // Restore main branch cleanly
      await harness.requestJson('POST', `/api/v1/activities/${activity.id}/consensus/contingency`, {
        token: alice.token,
        body: { enable: false },
      });

      // Verify all received event seq numbers on Bob are strictly increasing
      const eventSeqs = clientBob.frames
        .filter((f) => f.type === 'event')
        .map((f) => (f.type === 'event' ? f.event.seq : 0));
      assert.ok(eventSeqs.length >= 4);
      for (let i = 1; i < eventSeqs.length; i += 1) {
        assert.ok(eventSeqs[i]! > eventSeqs[i - 1]!, 'Event seq must be strictly monotonic');
      }

      // Reconnecting client with stale sinceSeq=1 receives resync_required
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
    // Verify group endpoint has messages before deletion
    const groupRes = await harness.requestJson<GroupOverview>(
      'GET',
      `/api/v1/activities/${activity.id}/group`,
      { token: alice.token },
    );
    assert.equal(groupRes.payload.ok, true);
    if (groupRes.payload.ok) {
      assert.ok(groupRes.payload.data.messages.length >= 1);
    }

    // Export privacy archive for Alice and Outsider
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
      assert.ok(aliceExport.payload.data.commits.length >= 3); // v1, v2, plan-b-v1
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

    // Owner deletes activity -> verify full SQLite cascade cleanup across all tables
    const deleteRes = await harness.requestJson<{ deletedId: string }>(
      'DELETE',
      `/api/v1/activities/${activity.id}`,
      { token: alice.token },
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.payload.ok, true);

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
});
