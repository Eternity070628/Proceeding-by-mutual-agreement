/**
 * Conflict classification, mutually exclusive voting, and contingency contracts.
 */

import type { PlanBranchName } from './itinerary';

export type ConflictDimension = 'time' | 'activity' | 'food' | 'budget';

export type ConflictSeverity = 'hard_conflict' | 'compatible_diff' | 'missing_info';

export interface MemberPosition {
  userId: string;
  displayName: string;
  answers: string[];
}

export interface ConflictItem {
  id: string;
  dimension: ConflictDimension;
  title: string;
  severity: ConflictSeverity;
  memberPositions: MemberPosition[];
  resolutionNote: string;
  voteGroupId?: string;
}

export interface VoteOptionDefinition {
  id: string;
  label: string;
  description?: string;
}

export interface VoteOption extends VoteOptionDefinition {
  count: number;
  voterIds: string[];
  voterNames: string[];
  selectedByMe: boolean;
}

export interface VoteGroup {
  id: string;
  title: string;
  exclusive: true;
  totalVotes: number;
  options: VoteOption[];
}

export interface VoteGroupSeed {
  conflictDimension: ConflictDimension;
  title: string;
  options: VoteOptionDefinition[];
}

export interface ContingencyStatus {
  activeBranch: PlanBranchName;
  hasPlanB: boolean;
  planBLatestCommitId: string | null;
  rainAlert: boolean;
  weatherSummary: string;
}
