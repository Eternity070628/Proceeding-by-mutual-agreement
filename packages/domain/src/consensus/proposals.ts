import type { PendingProposal } from '../types';
import { ConsensusDomainError } from './errors';

export interface ProposalConsensusEvaluation {
  approvedCount: number;
  requiredCount: number;
  pendingMemberIds: string[];
  rejectedIds: string[];
  canMerge: boolean;
}

/**
 * Evaluates whether a staged PendingProposal has reached full required member approval.
 */
export function evaluateProposalConsensus(
  proposal: PendingProposal,
): ProposalConsensusEvaluation {
  const approverSet = new Set(proposal.approverIds);
  const requiredUnique = [...new Set(proposal.requiredMemberIds)];
  const pendingMemberIds = requiredUnique.filter((id) => !approverSet.has(id));
  const approvedCount = requiredUnique.length - pendingMemberIds.length;
  const canMerge =
    proposal.status === 'pending' &&
    requiredUnique.length > 0 &&
    pendingMemberIds.length === 0 &&
    proposal.rejectedIds.length === 0;

  return {
    approvedCount,
    requiredCount: requiredUnique.length,
    pendingMemberIds,
    rejectedIds: [...proposal.rejectedIds],
    canMerge,
  };
}

/**
 * Enforces the merge gate: a proposal cannot become an immutable PlanCommit until all required members approve.
 */
export function assertProposalMergeable(proposal: PendingProposal): void {
  const evaluation = evaluateProposalConsensus(proposal);
  if (!evaluation.canMerge) {
    throw new ConsensusDomainError(
      'PROPOSAL_UNCONFIRMED',
      `提案尚未满足全员确认条件（还差 ${evaluation.pendingMemberIds.length} 人确认），无法转正为正式提交`,
    );
  }
}

export interface ApplyProposalResponseResult {
  proposal: PendingProposal;
  readyToMerge: boolean;
}

/**
 * Applies a member's approve/reject decision to a staged proposal without mutating the input.
 */
export function applyProposalResponse(
  proposal: PendingProposal,
  userId: string,
  decision: 'approve' | 'reject',
  nowIso: string,
): ApplyProposalResponseResult {
  if (proposal.status !== 'pending') {
    throw new ConsensusDomainError(
      'PROPOSAL_UNCONFIRMED',
      proposal.status === 'merged' ? '该提案已转正为正式版本' : '该提案已被驳回，无法继续表态',
    );
  }

  if (!proposal.requiredMemberIds.includes(userId)) {
    throw new ConsensusDomainError(
      'ACTIVITY_FORBIDDEN',
      '当前用户不在该提案的确认成员范围内',
    );
  }

  if (decision === 'reject') {
    const rejectedIds = proposal.rejectedIds.includes(userId)
      ? [...proposal.rejectedIds]
      : [...proposal.rejectedIds, userId];
    const approverIds = proposal.approverIds.filter((id) => id !== userId);

    return {
      proposal: {
        ...proposal,
        approverIds,
        rejectedIds,
        status: 'rejected',
        updatedAt: nowIso,
      },
      readyToMerge: false,
    };
  }

  const approverIds = proposal.approverIds.includes(userId)
    ? [...proposal.approverIds]
    : [...proposal.approverIds, userId];

  const updated: PendingProposal = {
    ...proposal,
    approverIds,
    updatedAt: nowIso,
  };

  const evaluation = evaluateProposalConsensus(updated);
  return {
    proposal: updated,
    readyToMerge: evaluation.canMerge,
  };
}
