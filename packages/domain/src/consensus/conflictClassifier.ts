import type {
  ConflictDimension,
  ConflictItem,
  IntakeDimension,
  MemberPosition,
  VoteGroupSeed,
} from '../types';
import {
  buildVoteOptionsFromPositions,
  extractActivityPoles,
  extractTimeBuckets,
  hasCommonToken,
  hasExactIntersection,
  hasFoodHardConflict,
  parseBudgetRanges,
  rangesOverlap,
} from './dimensionAnalyzers';

export interface GroupParticipant {
  userId: string;
  displayName: string;
}

export interface GroupDimensionAnswer {
  userId: string;
  displayName: string;
  dimension: IntakeDimension;
  selectedOptions: string[];
  customText: string;
}

export interface ClassifyGroupConflictsInput {
  members: readonly GroupParticipant[];
  answers: readonly GroupDimensionAnswer[];
  dimensions?: readonly ConflictDimension[];
}

export interface ConflictClassificationResult {
  conflicts: ConflictItem[];
  voteGroupSeeds: VoteGroupSeed[];
}

const DEFAULT_DIMENSIONS: readonly ConflictDimension[] = ['time', 'activity', 'food', 'budget'];

const DIMENSION_LABELS: Record<ConflictDimension, string> = {
  time: '集合与活动时段',
  activity: '活动玩法与节奏',
  food: '餐饮口味与忌口',
  budget: '人均预算预期',
};

function normalizeMemberAnswers(records: readonly GroupDimensionAnswer[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    for (const option of record.selectedOptions) {
      const trimmed = option.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
    const custom = record.customText.trim();
    if (custom.length > 0 && !seen.has(custom)) {
      seen.add(custom);
      result.push(custom);
    }
  }
  return result;
}

function classifySingleDimension(
  dimension: ConflictDimension,
  members: readonly GroupParticipant[],
  answers: readonly GroupDimensionAnswer[],
): { conflict: ConflictItem | null; seed: VoteGroupSeed | null } {
  const byUser = new Map<string, GroupDimensionAnswer[]>();
  for (const ans of answers) {
    if (ans.dimension !== dimension) {
      continue;
    }
    const existing = byUser.get(ans.userId) ?? [];
    existing.push(ans);
    byUser.set(ans.userId, existing);
  }

  const memberPositions: MemberPosition[] = members.map((member) => ({
    userId: member.userId,
    displayName: member.displayName,
    answers: normalizeMemberAnswers(byUser.get(member.userId) ?? []),
  }));

  const missingMembers = memberPositions.filter((pos) => pos.answers.length === 0);
  if (missingMembers.length > 0) {
    const missingNames = missingMembers.map((m) => m.displayName).join('、');
    return {
      conflict: {
        id: `cnf_${dimension}`,
        dimension,
        title: `${DIMENSION_LABELS[dimension]}待补齐`,
        severity: 'missing_info',
        memberPositions,
        resolutionNote: `还有成员尚未作答（${missingNames}），完成后将自动比对分歧。`,
      },
      seed: null,
    };
  }

  if (memberPositions.length < 2) {
    return { conflict: null, seed: null };
  }

  const answerLists = memberPositions.map((pos) => pos.answers);
  const exactOverlap = hasExactIntersection(answerLists);

  if (dimension === 'time') {
    const bucketSets = answerLists.map((list) => extractTimeBuckets(list));
    const allHaveBuckets = bucketSets.every((s) => s.size > 0);
    const bucketOverlap =
      allHaveBuckets &&
      (['morning', 'afternoon', 'evening'] as const).some((bucket) =>
        bucketSets.every((set) => set.has(bucket)),
      );

    if (exactOverlap || bucketOverlap) {
      return {
        conflict: {
          id: `cnf_${dimension}`,
          dimension,
          title: '集合时段可对齐',
          severity: 'compatible_diff',
          memberPositions,
          resolutionNote: '成员可用时间存在共同交集，可直接按重叠时段排程，无需投票。',
        },
        seed: null,
      };
    }

    return {
      conflict: {
        id: `cnf_${dimension}`,
        dimension,
        title: '集合时段存在互斥冲突',
        severity: 'hard_conflict',
        memberPositions,
        resolutionNote: '成员偏好的出发时段没有交集，需通过互斥表决确定统一时段。',
      },
      seed: {
        conflictDimension: dimension,
        title: '二选一：确定本次活动集合时段',
        options: buildVoteOptionsFromPositions(dimension, memberPositions),
      },
    };
  }

  if (dimension === 'activity') {
    const poleSets = answerLists.map((list) => extractActivityPoles(list));
    const hasRelaxedOnly = poleSets.some((s) => s.has('relaxed_indoor') && !s.has('high_outdoor'));
    const hasHighOnly = poleSets.some((s) => s.has('high_outdoor') && !s.has('relaxed_indoor'));

    if (!exactOverlap && ((hasRelaxedOnly && hasHighOnly) || !hasCommonToken(answerLists))) {
      return {
        conflict: {
          id: `cnf_${dimension}`,
          dimension,
          title: '活动玩法与强度分歧',
          severity: 'hard_conflict',
          memberPositions,
          resolutionNote: '成员对活动节奏或核心玩法诉求互斥，建议通过互斥投票敲定主方向。',
        },
        seed: {
          conflictDimension: dimension,
          title: '二选一：确定核心玩法与活动节奏',
          options: buildVoteOptionsFromPositions(dimension, memberPositions),
        },
      };
    }

    return {
      conflict: {
        id: `cnf_${dimension}`,
        dimension,
        title: '玩法偏好可组合兼顾',
        severity: 'compatible_diff',
        memberPositions,
        resolutionNote: '成员玩法偏好兼容，可在行程分段中兼顾体验，无需强行二选一。',
      },
      seed: null,
    };
  }

  if (dimension === 'food') {
    if (hasFoodHardConflict(memberPositions)) {
      return {
        conflict: {
          id: `cnf_${dimension}`,
          dimension,
          title: '餐厅类型存在互斥冲突',
          severity: 'hard_conflict',
          memberPositions,
          resolutionNote: '成员要求的餐厅形态互斥，请通过投票确定最终就餐方案。',
        },
        seed: {
          conflictDimension: dimension,
          title: '二选一：确定本次聚餐餐厅类型',
          options: buildVoteOptionsFromPositions(dimension, memberPositions),
        },
      };
    }

    return {
      conflict: {
        id: `cnf_${dimension}`,
        dimension,
        title: '饮食偏好与忌口可同时兼容',
        severity: 'compatible_diff',
        memberPositions,
        resolutionNote: '不同忌口、口味与甜品饮品偏好可在选店和点餐时同时满足，属于可兼容差异。',
      },
      seed: null,
    };
  }

  const memberRanges = answerLists.map((list) => parseBudgetRanges(list));
  const allParsed = memberRanges.every((ranges) => ranges.length > 0);
  const allPairwiseOverlap =
    allParsed &&
    memberRanges.every((rangesA, i) =>
      memberRanges.every((rangesB, j) => i === j || rangesOverlap(rangesA, rangesB)),
    );

  if (exactOverlap || allPairwiseOverlap) {
    return {
      conflict: {
        id: `cnf_${dimension}`,
        dimension,
        title: '人均预算区间兼容',
        severity: 'compatible_diff',
        memberPositions,
        resolutionNote: '各成员可接受的预算范围存在交集，按交集区间控制人均费用即可。',
      },
      seed: null,
    };
  }

  return {
    conflict: {
      id: `cnf_${dimension}`,
      dimension,
      title: '人均预算预期存在冲突',
      severity: 'hard_conflict',
      memberPositions,
      resolutionNote: '成员预算档位相差较大且无重叠，请通过表决明确统一的人均预算上限。',
    },
    seed: {
      conflictDimension: dimension,
      title: '二选一：确定本次活动人均预算档位',
      options: buildVoteOptionsFromPositions(dimension, memberPositions),
    },
  };
}

/**
 * Classifies multi-member answers across dimensions into hard_conflict, compatible_diff,
 * or missing_info, and produces mutually exclusive VoteGroupSeed definitions for hard conflicts.
 */
export function classifyGroupConflicts(
  input: ClassifyGroupConflictsInput,
): ConflictClassificationResult {
  const dimensions = input.dimensions ?? DEFAULT_DIMENSIONS;
  const conflicts: ConflictItem[] = [];
  const voteGroupSeeds: VoteGroupSeed[] = [];

  for (const dimension of dimensions) {
    const { conflict, seed } = classifySingleDimension(dimension, input.members, input.answers);
    if (conflict) {
      conflicts.push(conflict);
    }
    if (seed) {
      voteGroupSeeds.push(seed);
    }
  }

  return { conflicts, voteGroupSeeds };
}
