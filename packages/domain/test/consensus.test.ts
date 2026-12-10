import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyExclusiveBallot,
  applyProposalResponse,
  assertProposalMergeable,
  classifyGroupConflicts,
  ConsensusDomainError,
  createGroupIntakeQuestions,
  deriveVoteGroup,
  evaluateProposalConsensus,
  validateIntakeAnswer,
  type ActivityCategory,
  type BallotRecord,
} from '../src';
import {
  FIXTURE_CONFLICT_ANSWERS,
  FIXTURE_MEMBERS,
  FIXTURE_PROPOSAL,
  FIXTURE_VOTE_DEF,
} from './fixtures/consensusFixtures';

describe('Intake validation and question generation', () => {
  it('rejects empty selectedOptions and blank customText with INTAKE_EMPTY_ANSWER', () => {
    assert.throws(
      () => validateIntakeAnswer([], '   '),
      (err: unknown) =>
        err instanceof ConsensusDomainError && err.code === 'INTAKE_EMPTY_ANSWER',
    );
  });

  it('merges selected options and custom text while deduplicating whitespace', () => {
    const result = validateIntakeAnswer([' 清淡不吃辣 ', '清淡不吃辣'], '  不吃香菜  ');
    assert.deepEqual(result.selectedOptions, ['清淡不吃辣']);
    assert.equal(result.customText, '不吃香菜');
    assert.deepEqual(result.combinedAnswers, ['清淡不吃辣', '不吃香菜']);
  });

  it('accepts custom-text-only submissions', () => {
    const result = validateIntakeAnswer([], '尽量靠近地铁口');
    assert.deepEqual(result.selectedOptions, []);
    assert.deepEqual(result.combinedAnswers, ['尽量靠近地铁口']);
  });

  it('generates structured 4-dimension questions for every ActivityCategory', () => {
    const categories: ActivityCategory[] = [
      'outing',
      'dining',
      'team_building',
      'short_trip',
      'study',
    ];
    for (const category of categories) {
      const questions = createGroupIntakeQuestions(category);
      assert.equal(questions.length, 4);
      assert.deepEqual(
        questions.map((q) => q.dimension),
        ['time', 'activity', 'food', 'budget'],
      );
      questions.forEach((q, idx) => {
        assert.equal(q.stepIndex, idx);
        assert.equal(q.totalSteps, 4);
        assert.ok(q.options.length >= 3);
      });
    }
  });
});

describe('Conflict classification precision', () => {
  it('accurately separates hard_conflict from compatible_diff and generates vote seeds', () => {
    const result = classifyGroupConflicts({
      members: FIXTURE_MEMBERS,
      answers: FIXTURE_CONFLICT_ANSWERS,
    });

    const byDim = new Map(result.conflicts.map((c) => [c.dimension, c]));
    assert.equal(byDim.get('time')?.severity, 'hard_conflict');
    assert.equal(byDim.get('activity')?.severity, 'hard_conflict');
    assert.equal(byDim.get('food')?.severity, 'compatible_diff');
    assert.equal(byDim.get('budget')?.severity, 'hard_conflict');

    const seedDims = result.voteGroupSeeds.map((s) => s.conflictDimension);
    assert.deepEqual(seedDims, ['time', 'activity', 'budget']);
    for (const seed of result.voteGroupSeeds) {
      assert.equal(seed.options.length, 2);
    }
  });

  it('classifies overlapping time windows and overlapping budgets as compatible_diff', () => {
    const result = classifyGroupConflicts({
      members: FIXTURE_MEMBERS.slice(0, 2),
      answers: [
        {
          userId: 'u_alpha',
          displayName: '成员甲',
          dimension: 'time',
          selectedOptions: ['上午出发（09:00-12:00）'],
          customText: '',
        },
        {
          userId: 'u_beta',
          displayName: '成员乙',
          dimension: 'time',
          selectedOptions: ['全天都可以'],
          customText: '',
        },
        {
          userId: 'u_alpha',
          displayName: '成员甲',
          dimension: 'budget',
          selectedOptions: ['100-200元'],
          customText: '',
        },
        {
          userId: 'u_beta',
          displayName: '成员乙',
          dimension: 'budget',
          selectedOptions: ['150-250元'],
          customText: '',
        },
      ],
      dimensions: ['time', 'budget'],
    });

    assert.equal(result.voteGroupSeeds.length, 0);
    for (const conflict of result.conflicts) {
      assert.equal(conflict.severity, 'compatible_diff');
    }
  });

  it('marks unanswered members as missing_info', () => {
    const result = classifyGroupConflicts({
      members: FIXTURE_MEMBERS,
      answers: [
        {
          userId: 'u_alpha',
          displayName: '成员甲',
          dimension: 'time',
          selectedOptions: ['上午出发（09:00-12:00）'],
          customText: '',
        },
      ],
      dimensions: ['time'],
    });

    assert.equal(result.conflicts.length, 1);
    assert.equal(result.conflicts[0]?.severity, 'missing_info');
    assert.match(result.conflicts[0]?.resolutionNote ?? '', /成员乙/);
    assert.match(result.conflicts[0]?.resolutionNote ?? '', /成员丙/);
  });
});

describe('Exclusive atomic voting reduction', () => {
  const validOptionIds = FIXTURE_VOTE_DEF.options.map((o) => o.id);

  it('handles first vote (+1), switch (-1/+1), withdraw (-1), and unique multi-user totals', () => {
    let ballots: BallotRecord[] = [];

    // User A first vote
    const step1 = applyExclusiveBallot(
      ballots,
      {
        userId: 'u_alpha',
        displayName: '成员甲',
        optionId: 'opt_morning',
        nowIso: '2026-12-10T02:00:00.000Z',
      },
      validOptionIds,
    );
    assert.equal(step1.action, 'added');
    ballots = step1.ballots;

    let vg = deriveVoteGroup(FIXTURE_VOTE_DEF, ballots, 'u_alpha');
    assert.equal(vg.totalVotes, 1);
    assert.equal(vg.options[0]?.count, 1);
    assert.equal(vg.options[0]?.selectedByMe, true);
    assert.equal(vg.options[1]?.count, 0);

    // User A switches option -> old -1, new +1
    const step2 = applyExclusiveBallot(
      ballots,
      {
        userId: 'u_alpha',
        displayName: '成员甲',
        optionId: 'opt_afternoon',
        nowIso: '2026-12-10T02:01:00.000Z',
      },
      validOptionIds,
    );
    assert.equal(step2.action, 'switched');
    ballots = step2.ballots;

    vg = deriveVoteGroup(FIXTURE_VOTE_DEF, ballots, 'u_alpha');
    assert.equal(vg.totalVotes, 1);
    assert.equal(vg.options[0]?.count, 0);
    assert.equal(vg.options[0]?.selectedByMe, false);
    assert.equal(vg.options[1]?.count, 1);
    assert.equal(vg.options[1]?.selectedByMe, true);

    // User B votes morning
    const step3 = applyExclusiveBallot(
      ballots,
      {
        userId: 'u_beta',
        displayName: '成员乙',
        optionId: 'opt_morning',
        nowIso: '2026-12-10T02:02:00.000Z',
      },
      validOptionIds,
    );
    ballots = step3.ballots;
    vg = deriveVoteGroup(FIXTURE_VOTE_DEF, ballots, 'u_beta');
    assert.equal(vg.totalVotes, 2);
    assert.equal(vg.options[0]?.count, 1);
    assert.equal(vg.options[0]?.selectedByMe, true);
    assert.equal(vg.options[1]?.count, 1);
    assert.equal(vg.options[1]?.selectedByMe, false);

    // User A clicks same option again -> withdraws vote (-1)
    const step4 = applyExclusiveBallot(
      ballots,
      {
        userId: 'u_alpha',
        displayName: '成员甲',
        optionId: 'opt_afternoon',
        nowIso: '2026-12-10T02:03:00.000Z',
      },
      validOptionIds,
    );
    assert.equal(step4.action, 'removed');
    ballots = step4.ballots;

    vg = deriveVoteGroup(FIXTURE_VOTE_DEF, ballots, 'u_alpha');
    assert.equal(vg.totalVotes, 1);
    assert.equal(vg.options[0]?.count, 1);
    assert.equal(vg.options[1]?.count, 0);
    assert.equal(vg.options[1]?.selectedByMe, false);
  });

  it('rejects unknown optionId with VOTE_OPTION_INVALID', () => {
    assert.throws(
      () =>
        applyExclusiveBallot(
          [],
          {
            userId: 'u_alpha',
            displayName: '成员甲',
            optionId: 'opt_nonexistent',
            nowIso: '2026-12-10T02:00:00.000Z',
          },
          validOptionIds,
        ),
      (err: unknown) =>
        err instanceof ConsensusDomainError && err.code === 'VOTE_OPTION_INVALID',
    );
  });
});

describe('Staging proposal consensus gate', () => {
  it('blocks merge until every required member approves', () => {
    assert.throws(
      () => assertProposalMergeable(FIXTURE_PROPOSAL),
      (err: unknown) =>
        err instanceof ConsensusDomainError && err.code === 'PROPOSAL_UNCONFIRMED',
    );

    const r1 = applyProposalResponse(
      FIXTURE_PROPOSAL,
      'u_alpha',
      'approve',
      '2026-12-10T02:10:00.000Z',
    );
    assert.equal(r1.readyToMerge, false);
    assert.equal(evaluateProposalConsensus(r1.proposal).pendingMemberIds.length, 2);

    const r2 = applyProposalResponse(
      r1.proposal,
      'u_beta',
      'approve',
      '2026-12-10T02:11:00.000Z',
    );
    assert.equal(r2.readyToMerge, false);

    const r3 = applyProposalResponse(
      r2.proposal,
      'u_gamma',
      'approve',
      '2026-12-10T02:12:00.000Z',
    );
    assert.equal(r3.readyToMerge, true);
    assert.doesNotThrow(() => assertProposalMergeable(r3.proposal));
  });

  it('marks proposal rejected and prevents merge when any member rejects', () => {
    const res = applyProposalResponse(
      FIXTURE_PROPOSAL,
      'u_beta',
      'reject',
      '2026-12-10T02:15:00.000Z',
    );
    assert.equal(res.readyToMerge, false);
    assert.equal(res.proposal.status, 'rejected');
    assert.throws(
      () => assertProposalMergeable(res.proposal),
      (err: unknown) =>
        err instanceof ConsensusDomainError && err.code === 'PROPOSAL_UNCONFIRMED',
    );
  });
});
