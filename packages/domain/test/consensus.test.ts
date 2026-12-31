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
  validateGroupTimeAnswer,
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
  it('checks time choices and custom permissions without discarding notes', () => {
    const time = createGroupIntakeQuestions('outing')[0]!;
    const single = { ...time, multiSelect: false, allowCustomText: false };
    const options = time.options.slice(0, 2);
    const first = options.slice(0, 1);
    validateGroupTimeAnswer(single, validateIntakeAnswer(first));
    validateGroupTimeAnswer(time, validateIntakeAnswer(options, '希望靠近地铁站'));
    validateGroupTimeAnswer(time, validateIntakeAnswer(first, '10:00-11:00 忙'));
    validateGroupTimeAnswer(time, validateIntakeAnswer([], '午后'));
    assert.throws(() => validateGroupTimeAnswer(single, validateIntakeAnswer(options)));
    assert.throws(() => validateGroupTimeAnswer(single, validateIntakeAnswer(first, '上午')));
    for (const text of ['上午 09:60-11:00', '09:00-25:00', '15:00-15:00']) {
      assert.throws(() => validateGroupTimeAnswer(time, validateIntakeAnswer(first, text)));
    }
  });

  it('accepts a meeting time as a note without treating it as an availability window', () => {
    const time = createGroupIntakeQuestions('outing')[0]!;
    const morning = time.options.slice(0, 1);
    for (const text of ['10:00 集合', '10：00 集合', '06:30 集合', '9:05 到站，10:00 集合']) {
      const answer = validateIntakeAnswer(morning, text);
      validateGroupTimeAnswer(time, answer);
      assert.equal(answer.customText, text);
      assert.deepEqual(answer.selectedOptions, morning);
    }
    for (const text of ['10:00 集合', '10：00 集合']) {
      assert.throws(() => validateGroupTimeAnswer(time, validateIntakeAnswer([], text)));
    }
    validateGroupTimeAnswer(time, validateIntakeAnswer([], '09:00-12:00，10:00 集合'));
    const custom = { ...time, options: ['第一场'] };
    validateGroupTimeAnswer(custom, validateIntakeAnswer(custom.options, '06:30 集合'));
    assert.throws(() => validateGroupTimeAnswer(custom, validateIntakeAnswer(custom.options, '25:00')));
  });

  it('rejects invalid clocks even alongside a valid time, keyword or interval', () => {
    const time = createGroupIntakeQuestions('outing')[0]!;
    const selected = time.options.slice(0, 1);
    for (const text of [
      '10:99 集合', '上午 24：00', '10:00 集合，25:00 返回',
      '09:00-11:00，10：60 集合', '10:00 集合，11:00-09:00', '10:00-11:5',
    ]) {
      assert.throws(
        () => validateGroupTimeAnswer(time, validateIntakeAnswer(selected, text)),
        (err: unknown) => err instanceof ConsensusDomainError &&
          err.code === 'VALIDATION_ERROR' && err.field === 'customText',
        text,
      );
    }
  });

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
  function classify(dimension: 'time' | 'budget', selections: string[][]) {
    const members = FIXTURE_MEMBERS.slice(0, selections.length);
    return classifyGroupConflicts({
      members,
      dimensions: [dimension],
      answers: members.map((member, i) => ({
        ...member, dimension, selectedOptions: selections[i]!, customText: '',
      })),
    });
  }

  it('uses full time windows before labels and requires a positive overlap', () => {
    const times = createGroupIntakeQuestions('outing').find((q) => q.dimension === 'time')!.options;
    for (const pair of [[times[0]!, times[1]!], [times[1]!, times[2]!], ['上午 09:00-10:00', '上午 10:30-11:30']]) {
      const result = classify('time', pair.map((option) => [option]));
      assert.equal(result.conflicts[0]?.severity, 'hard_conflict');
      assert.equal(result.voteGroupSeeds[0]?.conflictDimension, 'time');
    }
    assert.equal(classify('time', [[times[0]!, '周六'], [times[1]!, '周六']]).voteGroupSeeds.length, 1);
    assert.equal(classify('time', [[times[0]!, times[1]!], ['14:00-15:00'], ['下午']]).voteGroupSeeds.length, 0);
  });

  it('narrows a member’s choices without adding notes or busy periods as availability', () => {
    const members = FIXTURE_MEMBERS.slice(0, 2);
    const choices = createGroupIntakeQuestions('outing')[0]!.options.slice(0, 2);
    const compare = (customText: string, other: string) => classifyGroupConflicts({
      members,
      dimensions: ['time'],
      answers: [
        { ...members[0]!, dimension: 'time', selectedOptions: choices, customText },
        { ...members[1]!, dimension: 'time', selectedOptions: [other], customText: '' },
      ],
    }).conflicts[0]?.severity;
    assert.equal(compare('只限上午', '下午'), 'hard_conflict');
    assert.equal(compare('只限上午', '09:30-10:00'), 'compatible_diff');
    assert.equal(compare('只限上午，10:00-11:00 忙', '10:00-11:00'), 'hard_conflict');
    assert.equal(compare('10:00-11:00 忙', '11:00-12:00'), 'compatible_diff');
    assert.equal(compare('10:00-11:00 忙', '下午'), 'compatible_diff');
    assert.equal(compare('晚上再联系', '晚上'), 'hard_conflict');
    assert.equal(compare('19:00 集合', '晚上'), 'hard_conflict');
    assert.equal(compare('10：00 集合', '下午'), 'compatible_diff');
    assert.equal(compare('只限上午，10:00 集合', '下午'), 'hard_conflict');
  });

  it('parses custom currency ranges with units on either endpoint and decimal amounts', () => {
    const members = FIXTURE_MEMBERS.slice(0, 2);
    for (const [first, second, overlaps] of [
      ['100元-200元', '180元-250元', true],
      ['100.50元-200.50元', '180.50元-250.50元', true],
      ['100.50 元 至 200.50 元', '200.50元以上', true],
      ['100.50元-200.50元', '200.51元-250元', false],
      ['￥100.50 ～ ￥200.50', '¥200.51以上', false],
      ['200.49元以内', '200.50元以上', false],
    ] as const) {
      const result = classifyGroupConflicts({
        members,
        dimensions: ['budget'],
        answers: members.map((member, i) => ({
          ...member, dimension: 'budget', selectedOptions: [], customText: i === 0 ? first : second,
        })),
      });
      assert.equal(result.conflicts[0]?.severity, overlaps ? 'compatible_diff' : 'hard_conflict', first);
      assert.equal(result.voteGroupSeeds.length, overlaps ? 0 : 1);
    }
  });

  it('intersects all budget unions, preserving gaps and shared endpoints', () => {
    const prices = createGroupIntakeQuestions('outing').find((q) => q.dimension === 'budget')!.options;
    const result = classify('budget', [[prices[0]!, prices[3]!], [prices[1]!], [prices[2]!]]);
    assert.equal(result.conflicts[0]?.severity, 'hard_conflict');
    assert.equal(result.voteGroupSeeds[0]?.conflictDimension, 'budget');
    assert.equal(classify('budget', [[prices[1]!], [prices[2]!], [prices[0]!, prices[1]!]]).voteGroupSeeds.length, 0);
  });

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
