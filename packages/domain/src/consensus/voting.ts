import type { VoteGroup, VoteOption, VoteOptionDefinition } from '../types';
import { ConsensusDomainError } from './errors';

export interface BallotRecord {
  userId: string;
  displayName: string;
  optionId: string;
  updatedAt: string;
}

export interface VoteGroupDefinition {
  id: string;
  title: string;
  options: readonly VoteOptionDefinition[];
}

export interface ApplyExclusiveBallotInput {
  userId: string;
  displayName: string;
  optionId: string;
  nowIso: string;
}

export interface ApplyExclusiveBallotResult {
  action: 'added' | 'switched' | 'removed';
  previousOptionId: string | null;
  nextOptionId: string | null;
  ballots: BallotRecord[];
}

/**
 * Purely reduces an exclusive single-choice vote action for one user:
 * - First vote: adds ballot (+1)
 * - Same option clicked again: removes ballot (-1, toggle withdraw)
 * - Different option clicked: atomically switches ballot (-1 old, +1 new)
 */
export function applyExclusiveBallot(
  existingBallots: readonly BallotRecord[],
  input: ApplyExclusiveBallotInput,
  validOptionIds: readonly string[],
): ApplyExclusiveBallotResult {
  if (!validOptionIds.includes(input.optionId)) {
    throw new ConsensusDomainError(
      'VOTE_OPTION_INVALID',
      '所选投票项不存在或不属于当前互斥投票组',
      'optionId',
    );
  }

  // Enforce at most 1 ballot per user even if caller passes noisy input
  const byUser = new Map<string, BallotRecord>();
  for (const ballot of existingBallots) {
    if (validOptionIds.includes(ballot.optionId)) {
      byUser.set(ballot.userId, { ...ballot });
    }
  }

  const previous = byUser.get(input.userId);

  if (!previous) {
    byUser.set(input.userId, {
      userId: input.userId,
      displayName: input.displayName,
      optionId: input.optionId,
      updatedAt: input.nowIso,
    });
    return {
      action: 'added',
      previousOptionId: null,
      nextOptionId: input.optionId,
      ballots: [...byUser.values()],
    };
  }

  if (previous.optionId === input.optionId) {
    byUser.delete(input.userId);
    return {
      action: 'removed',
      previousOptionId: previous.optionId,
      nextOptionId: null,
      ballots: [...byUser.values()],
    };
  }

  byUser.set(input.userId, {
    userId: input.userId,
    displayName: input.displayName,
    optionId: input.optionId,
    updatedAt: input.nowIso,
  });
  return {
    action: 'switched',
    previousOptionId: previous.optionId,
    nextOptionId: input.optionId,
    ballots: [...byUser.values()],
  };
}

/**
 * Derives a complete VoteGroup projection from authoritative deduplicated ballot rows.
 * Invariant: totalVotes always equals the exact number of unique voters.
 */
export function deriveVoteGroup(
  definition: VoteGroupDefinition,
  ballots: readonly BallotRecord[],
  viewerUserId?: string,
): VoteGroup {
  const validOptionIds = new Set(definition.options.map((o) => o.id));
  const dedupedByUser = new Map<string, BallotRecord>();

  for (const ballot of ballots) {
    if (validOptionIds.has(ballot.optionId)) {
      dedupedByUser.set(ballot.userId, ballot);
    }
  }

  const options: VoteOption[] = definition.options.map((opt) => {
    const voters: BallotRecord[] = [];
    for (const ballot of dedupedByUser.values()) {
      if (ballot.optionId === opt.id) {
        voters.push(ballot);
      }
    }
    voters.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.userId.localeCompare(b.userId));
    const voterIds = voters.map((v) => v.userId);
    const voterNames = voters.map((v) => v.displayName);

    return {
      id: opt.id,
      label: opt.label,
      description: opt.description,
      count: voterIds.length,
      voterIds,
      voterNames,
      selectedByMe: viewerUserId ? voterIds.includes(viewerUserId) : false,
    };
  });

  return {
    id: definition.id,
    title: definition.title,
    exclusive: true,
    totalVotes: dedupedByUser.size,
    options,
  };
}
