/**
 * Pure, zero-dependency domain derivation utilities for Single Source of Truth budgets
 * and immutable plan commit snapshots. Shared across server and mobile without framework dependencies.
 */

import type { DataProvenance } from './common';
import type {
  BudgetSummary,
  DiffLine,
  PlanBranchName,
  PlanCommit,
  PlanSnapshot,
  PlanSnapshotPatch,
} from './itinerary';

function roundTwo(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 100) / 100;
}

function clampNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

/**
 * Single Source of Truth budget calculator derived solely from an immutable PlanSnapshot.
 */
export function deriveBudgetSummary(snapshot: PlanSnapshot): BudgetSummary {
  const budgetCap = roundTwo(clampNonNegative(snapshot.budgetCap));
  let foodRaw = 0;
  let ticketRaw = 0;
  let transportRaw = 0;

  for (const line of snapshot.budgetLines) {
    const amount = clampNonNegative(line.amount);
    if (line.category === 'food') {
      foodRaw += amount;
    } else if (line.category === 'ticket') {
      ticketRaw += amount;
    } else if (line.category === 'transport') {
      transportRaw += amount;
    }
  }

  const foodTotal = roundTwo(foodRaw);
  const ticketTotal = roundTwo(ticketRaw);
  const transportTotal = roundTwo(transportRaw);
  const perPersonTotal = roundTwo(foodTotal + ticketTotal + transportTotal);
  const remaining = roundTwo(budgetCap - perPersonTotal);
  const isOverBudget = remaining < 0;

  const denominator = isOverBudget
    ? perPersonTotal
    : budgetCap > 0
      ? budgetCap
      : perPersonTotal;

  if (denominator <= 0) {
    return {
      budgetCap,
      foodTotal,
      ticketTotal,
      transportTotal,
      perPersonTotal,
      remaining,
      isOverBudget,
      ratios: {
        foodPct: 0,
        ticketPct: 0,
        transportPct: 0,
        bufferPct: budgetCap > 0 ? 100 : 0,
      },
    };
  }

  const foodPct = roundTwo((foodTotal / denominator) * 100);
  const ticketPct = roundTwo((ticketTotal / denominator) * 100);
  const transportPct = roundTwo((transportTotal / denominator) * 100);
  const bufferPct = isOverBudget
    ? 0
    : roundTwo(clampNonNegative(100 - foodPct - ticketPct - transportPct));

  return {
    budgetCap,
    foodTotal,
    ticketTotal,
    transportTotal,
    perPersonTotal,
    remaining,
    isOverBudget,
    ratios: {
      foodPct,
      ticketPct,
      transportPct,
      bufferPct,
    },
  };
}

/**
 * Pure deterministic 6-character lowercase hex short hash (FNV-1a 32-bit, zero Node dependency).
 */
export function computeShortHash(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  return unsigned.toString(16).padStart(8, '0').slice(0, 6);
}

/**
 * Computes human-readable structured field-level diff lines between two immutable snapshots.
 */
export function computeSnapshotDiffLines(
  previous: PlanSnapshot | null,
  next: PlanSnapshot,
): DiffLine[] {
  if (!previous) {
    const lines: DiffLine[] = [
      { kind: 'add', text: `初始化方案：${next.title}（人均上限 ¥${next.budgetCap}）` },
    ];
    for (const stop of next.stops) {
      lines.push({ kind: 'add', text: `新增站点：${stop.startTime} ${stop.title}` });
    }
    return lines;
  }

  const diffs: DiffLine[] = [];

  if (previous.title !== next.title) {
    diffs.push({ kind: 'del', text: `方案标题：${previous.title}` });
    diffs.push({ kind: 'add', text: `方案标题：${next.title}` });
  }
  if (previous.dateLabel !== next.dateLabel) {
    diffs.push({ kind: 'del', text: `日期：${previous.dateLabel}` });
    diffs.push({ kind: 'add', text: `日期：${next.dateLabel}` });
  }
  if (previous.budgetCap !== next.budgetCap) {
    diffs.push({ kind: 'del', text: `人均预算上限：¥${previous.budgetCap}` });
    diffs.push({ kind: 'add', text: `人均预算上限：¥${next.budgetCap}` });
  }
  if (previous.weatherSummary !== next.weatherSummary) {
    diffs.push({ kind: 'del', text: `天气说明：${previous.weatherSummary}` });
    diffs.push({ kind: 'add', text: `天气说明：${next.weatherSummary}` });
  }

  const prevStopMap = new Map(previous.stops.map((s) => [s.id, s]));
  const nextStopMap = new Map(next.stops.map((s) => [s.id, s]));

  for (const [id, prevStop] of prevStopMap) {
    if (!nextStopMap.has(id)) {
      diffs.push({ kind: 'del', text: `移除站点：${prevStop.startTime} ${prevStop.title}` });
    }
  }
  for (const [id, nextStop] of nextStopMap) {
    const prevStop = prevStopMap.get(id);
    if (!prevStop) {
      diffs.push({ kind: 'add', text: `新增站点：${nextStop.startTime} ${nextStop.title}` });
    } else if (
      prevStop.title !== nextStop.title ||
      prevStop.startTime !== nextStop.startTime ||
      prevStop.costPerPerson !== nextStop.costPerPerson
    ) {
      diffs.push({
        kind: 'del',
        text: `调整前：${prevStop.startTime} ${prevStop.title}（¥${prevStop.costPerPerson}）`,
      });
      diffs.push({
        kind: 'add',
        text: `调整后：${nextStop.startTime} ${nextStop.title}（¥${nextStop.costPerPerson}）`,
      });
    }
  }

  const prevSummary = deriveBudgetSummary(previous);
  const nextSummary = deriveBudgetSummary(next);
  if (prevSummary.perPersonTotal !== nextSummary.perPersonTotal) {
    diffs.push({
      kind: 'del',
      text: `人均预计总花费：¥${prevSummary.perPersonTotal}`,
    });
    diffs.push({
      kind: 'add',
      text: `人均预计总花费：¥${nextSummary.perPersonTotal}`,
    });
  }

  const prevNotes = new Set(previous.customNotes);
  const nextNotes = new Set(next.customNotes);
  for (const note of previous.customNotes) {
    if (!nextNotes.has(note)) {
      diffs.push({ kind: 'del', text: `移除备注：${note}` });
    }
  }
  for (const note of next.customNotes) {
    if (!prevNotes.has(note)) {
      diffs.push({ kind: 'add', text: `新增备注：${note}` });
    }
  }

  if (diffs.length === 0) {
    diffs.push({ kind: 'same', text: '方案内容无结构化字段变动' });
  }
  return diffs;
}

/**
 * Purely applies a typed patch onto a base PlanSnapshot without mutating the original.
 */
export function applySnapshotPatch(base: PlanSnapshot, patch: PlanSnapshotPatch): PlanSnapshot {
  return {
    title: patch.title ?? base.title,
    dateLabel: patch.dateLabel ?? base.dateLabel,
    memberCount: patch.memberCount ?? base.memberCount,
    budgetCap: patch.budgetCap ?? base.budgetCap,
    totalDistanceKm: patch.totalDistanceKm ?? base.totalDistanceKm,
    intensityLabel: patch.intensityLabel ?? base.intensityLabel,
    weatherSummary: patch.weatherSummary ?? base.weatherSummary,
    stops: patch.stops ? patch.stops.map((stop) => ({ ...stop, location: { ...stop.location } })) : [...base.stops],
    budgetLines: patch.budgetLines
      ? patch.budgetLines.map((line) => ({ ...line }))
      : [...base.budgetLines],
    customNotes: patch.customNotes ? [...patch.customNotes] : [...base.customNotes],
  };
}

export interface CreateInitialSnapshotInput {
  title: string;
  dateLabel: string;
  memberCount: number;
  budgetCap: number;
  goalText?: string;
}

/**
 * Builds a clean, generic initial PlanSnapshot from real user-provided activity inputs.
 */
export function createInitialPlanSnapshot(input: CreateInitialSnapshotInput): PlanSnapshot {
  const trimmedGoal = input.goalText?.trim() ?? '';
  return {
    title: input.title.trim(),
    dateLabel: input.dateLabel.trim(),
    memberCount: Math.max(1, Math.floor(input.memberCount)),
    budgetCap: roundTwo(clampNonNegative(input.budgetCap)),
    totalDistanceKm: 0,
    intensityLabel: '待规划',
    weatherSummary: '待查询目标日天气',
    stops: [],
    budgetLines: [],
    customNotes: trimmedGoal.length > 0 ? [trimmedGoal] : [],
  };
}

export interface CreatePlanCommitInput {
  id: string;
  versionLabel: string;
  parentId: string | null;
  branchName: PlanBranchName;
  authorId: string;
  authorName: string;
  createdAt: string;
  message: string;
  previousSnapshot: PlanSnapshot | null;
  snapshot: PlanSnapshot;
  provenance: DataProvenance;
}

/**
 * Creates a new immutable PlanCommit record with deterministic shortHash and structured diffLines.
 */
export function createPlanCommit(input: CreatePlanCommitInput): PlanCommit {
  const diffLines = computeSnapshotDiffLines(input.previousSnapshot, input.snapshot);
  const hashSeed = JSON.stringify({
    parentId: input.parentId,
    branchName: input.branchName,
    versionLabel: input.versionLabel,
    authorId: input.authorId,
    createdAt: input.createdAt,
    message: input.message,
    snapshot: input.snapshot,
  });

  return {
    id: input.id,
    versionLabel: input.versionLabel,
    shortHash: computeShortHash(hashSeed),
    parentId: input.parentId,
    branchName: input.branchName,
    authorId: input.authorId,
    authorName: input.authorName,
    createdAt: input.createdAt,
    message: input.message,
    diffLines,
    snapshot: applySnapshotPatch(input.snapshot, {}),
    provenance: { ...input.provenance },
  };
}
