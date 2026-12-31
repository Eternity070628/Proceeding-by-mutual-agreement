import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGroupIntakeQuestions, type GroupIntakeState } from '@agree-then-go/domain';
import { createTestServerHarness } from './fixtures/serverFixtures';
import { activitiesPath, createActivity, registerPair } from './fixtures/laneD';

test('群时间题允许勾选后备注集合时刻，错误时刻可在同轮纠正', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner: { token } } = await registerPair(server);
  const { id } = await createActivity(server, token);
  const path = activitiesPath + '/' + id + '/group/intake';
  const question = createGroupIntakeQuestions('outing')[0]!;
  type Result = { groupIntake: GroupIntakeState; eventSeq: number };
  const start = await server.requestJson<Result>('POST', path + '/start', {
    token, body: { questions: [question] },
  });
  assert.ok(start.payload.ok);
  const { groupIntake, eventSeq } = start.payload.data;
  const selectedOptions = question.options.slice(0, 1);
  const answer = (customText: string) => server.requestJson<Result>('POST', path + '/answer', {
    token, body: { intakeId: groupIntake.id, questionKey: question.key, selectedOptions, customText },
  });
  const broadcast = t.mock.method(server.built.ctx.hub, 'broadcast');
  assert.equal((await answer('10:99 集合')).status, 400);
  assert.equal(broadcast.mock.callCount(), 0);
  const fixed = await answer('10：00 集合');
  assert.equal(fixed.status, 200);
  assert.ok(fixed.payload.ok);
  assert.equal(fixed.payload.data.eventSeq, eventSeq + 1);
  const saved = fixed.payload.data.groupIntake.questions[0]?.memberAnswers[0];
  assert.equal(saved?.customText, '10：00 集合');
  assert.deepEqual(saved.selectedOptions, selectedOptions);
  assert.equal(saved.locked, true);
  assert.equal((await answer('10:00 集合')).status, 409);
});

test('群时间题在写入前拒绝无效答案，同轮可纠正且只锁定一次', async (t) => {
  const server = await createTestServerHarness();
  t.after(server.cleanup);
  const { owner, peer } = await registerPair(server);
  const { id, inviteCode } = await createActivity(server, owner.token);
  const joined = await server.requestJson('POST', activitiesPath + '/join', {
    token: peer.token, body: { inviteCode },
  });
  assert.equal(joined.status, 201);
  const path = activitiesPath + '/' + id + '/group/intake';
  const question = { ...createGroupIntakeQuestions('outing')[0]!, key: 'availability' };
  type Result = { groupIntake: GroupIntakeState; eventSeq: number };
  const start = await server.requestJson<Result>('POST', path + '/start', {
    token: owner.token, body: { questions: [question] },
  });
  assert.ok(start.payload.ok);
  const { groupIntake, eventSeq } = start.payload.data;
  const { db, hub } = server.built.ctx;
  // Exercise the legacy roster repair path, even though joining normally adds the user.
  db.prepare('UPDATE group_intakes SET required_member_ids_json = ? WHERE id = ?')
    .run(JSON.stringify([owner.user.id]), groupIntake.id);
  const snapshot = () => ({
    round: db.prepare('SELECT * FROM group_intakes').all(),
    answers: db.prepare('SELECT * FROM group_answers').all(),
    activity: db.prepare('SELECT * FROM activities').all(),
    members: db.prepare('SELECT * FROM activity_members').all(),
    votes: db.prepare('SELECT * FROM vote_groups').all(),
    conflicts: db.prepare('SELECT * FROM conflicts').all(),
  });
  const answer = (token: string, selectedOptions: string[], customText = '') =>
    server.requestJson<Result>('POST', path + '/answer', {
      token, body: { intakeId: groupIntake.id, questionKey: question.key, selectedOptions, customText },
    });
  const broadcast = t.mock.method(hub, 'broadcast');
  const ws = await server.connectWs({ token: owner.token, activityId: id, sinceSeq: eventSeq });
  try {
    const before = snapshot();
    const [morning, afternoon] = question.options;
    for (const input of [
      { options: [morning!, '未知选项'], text: '' },
      { options: [], text: '不是时段' },
      { options: [], text: '16:00-13:00' },
      { options: [morning!], text: '09:00-25:00' },
      { options: [morning!], text: '只限下午' },
      { options: [morning!], text: '只能 12:00-13:00' },
      { options: [morning!], text: '09:00-12:00 忙' },
      { options: [], text: '10:00-11:00 忙' },
    ]) {
      const result = await answer(peer.token, input.options, input.text);
      assert.equal(result.status, 400);
      assert.ok(!result.payload.ok);
      assert.equal(result.payload.error.code, 'VALIDATION_ERROR');
      assert.match(result.payload.error.message, /时/);
      assert.deepEqual(snapshot(), before);
      assert.equal(broadcast.mock.callCount(), 0);
    }
    const fixed = await answer(peer.token, [morning!, afternoon!], '只限上午');
    assert.ok(fixed.payload.ok);
    assert.equal(fixed.payload.data.eventSeq, eventSeq + 1);
    assert.equal(fixed.payload.data.groupIntake.id, groupIntake.id);
    assert.deepEqual(fixed.payload.data.groupIntake.requiredMemberIds, [owner.user.id, peer.user.id]);
    const frame = await ws.waitForFrame((f) => f.type === 'event');
    assert.ok(frame.type === 'event' && frame.event.type === 'group.intake.updated');
    assert.deepEqual(frame.event.payload.groupIntake, fixed.payload.data.groupIntake);
    const locked = snapshot();
    assert.equal(locked.answers.length, 1);
    assert.equal(locked.answers[0]?.locked, 1);
    assert.equal((await answer(peer.token, ['未知选项'])).status, 409);
    assert.deepEqual(snapshot(), locked);
    assert.equal(broadcast.mock.callCount(), 1);
    const last = await answer(owner.token, [], '09:30-11:00');
    assert.ok(last.payload.ok);
    assert.equal(last.payload.data.groupIntake.status, 'completed');
    assert.equal(last.payload.data.eventSeq, eventSeq + 2);
    await ws.waitForFrame((f) => f.type === 'event' && f.event.seq === eventSeq + 3);
    const completed = snapshot();
    assert.equal(completed.answers.length, 2);
    assert.equal((await answer(owner.token, [], '非法')).status, 409);
    assert.deepEqual(snapshot(), completed);
    assert.equal(broadcast.mock.callCount(), 3);
  } finally {
    await ws.close();
  }
});
