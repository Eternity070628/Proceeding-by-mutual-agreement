import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applySnapshotPatch,
  computeShortHash,
  createInitialPlanSnapshot,
  createPlanCommit,
  deriveBudgetSummary,
} from '../src';
import { BUDGET_FIXTURE_SNAPSHOTS } from './fixtures/consensusFixtures';

describe('Single Source of Truth budget derivation', () => {
  it('enforces budget identities and normalized non-negative ratios across all scenarios', () => {
    for (const [name, snapshot] of Object.entries(BUDGET_FIXTURE_SNAPSHOTS)) {
      const summary = deriveBudgetSummary(snapshot);

      assert.equal(
        Math.round((summary.foodTotal + summary.ticketTotal + summary.transportTotal) * 100) / 100,
        summary.perPersonTotal,
        `${name}: perPersonTotal must equal sum of categories`,
      );
      assert.equal(
        Math.round((summary.budgetCap - summary.perPersonTotal) * 100) / 100,
        summary.remaining,
        `${name}: remaining must equal budgetCap - perPersonTotal`,
      );
      assert.equal(
        summary.isOverBudget,
        summary.remaining < 0,
        `${name}: isOverBudget must match remaining < 0`,
      );

      const { foodPct, ticketPct, transportPct, bufferPct } = summary.ratios;
      for (const pct of [foodPct, ticketPct, transportPct, bufferPct]) {
        assert.ok(Number.isFinite(pct) && pct >= 0, `${name}: ratio must be finite non-negative`);
      }

      if (summary.isOverBudget) {
        assert.equal(bufferPct, 0, `${name}: over-budget bufferPct must be 0`);
      }
    }

    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.abundant!).isOverBudget, false);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.abundant!).perPersonTotal, 130);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.exact!).remaining, 0);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.exact!).isOverBudget, false);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.overBudget!).isOverBudget, true);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.overBudget!).remaining, -65);
    assert.equal(deriveBudgetSummary(BUDGET_FIXTURE_SNAPSHOTS.zeroItems!).perPersonTotal, 0);
  });
});

describe('Immutable snapshot commits and deterministic short hashes', () => {
  it('generates deterministic 6-char hex shortHash and field-level diffs without mutating base', () => {
    const h1 = computeShortHash('seed-alpha');
    const h2 = computeShortHash('seed-alpha');
    const h3 = computeShortHash('seed-beta');

    assert.match(h1, /^[0-9a-f]{6}$/);
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);

    const v1Snap = createInitialPlanSnapshot({
      title: '周末近郊计划',
      dateLabel: '周六',
      memberCount: 3,
      budgetCap: 200,
      goalText: '轻松一点，别太早起',
    });

    const v2Snap = applySnapshotPatch(v1Snap, {
      budgetCap: 220,
      budgetLines: [{ category: 'food', label: '午餐', amount: 80 }],
    });

    // Base snapshot remains strictly immutable
    assert.equal(v1Snap.budgetCap, 200);
    assert.equal(v1Snap.budgetLines.length, 0);

    const c1 = createPlanCommit({
      id: 'cmt_1',
      versionLabel: 'v1',
      parentId: null,
      branchName: 'main',
      authorId: 'u_alpha',
      authorName: '成员甲',
      createdAt: '2026-12-10T01:00:00.000Z',
      message: '初始提交',
      previousSnapshot: null,
      snapshot: v1Snap,
      provenance: { source: 'user', updatedAt: '2026-12-10T01:00:00.000Z' },
    });

    const c2 = createPlanCommit({
      id: 'cmt_2',
      versionLabel: 'v2',
      parentId: c1.id,
      branchName: 'main',
      authorId: 'u_beta',
      authorName: '成员乙',
      createdAt: '2026-12-10T01:05:00.000Z',
      message: '调整预算上限',
      previousSnapshot: c1.snapshot,
      snapshot: v2Snap,
      provenance: { source: 'user', updatedAt: '2026-12-10T01:05:00.000Z' },
    });

    assert.match(c1.shortHash, /^[0-9a-f]{6}$/);
    assert.match(c2.shortHash, /^[0-9a-f]{6}$/);
    assert.equal(c2.parentId, c1.id);
    assert.ok(c2.diffLines.some((d) => d.kind === 'add' && d.text.includes('220')));
    assert.ok(c2.diffLines.some((d) => d.kind === 'del' && d.text.includes('200')));
  });
});
