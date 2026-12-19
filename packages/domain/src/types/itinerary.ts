import type { DataProvenance } from './common';

export type ActivityCategory = 'outing' | 'dining' | 'team_building' | 'short_trip' | 'study';

export type PlanBranchName = 'main' | 'plan-b';

export interface ConstraintSet {
  category: ActivityCategory;
  city: string;
  dateLabel: string;
  memberCount: number;
  budgetCap: number;
  mustHave: string[];
  niceToHave: string[];
  dietaryNotes: string[];
  pacePreference: 'relaxed' | 'balanced' | 'packed';
  timeWindow: { earliestStart: string; latestEnd: string };
  customNotes: string[];
}

export interface BudgetLineItem {
  category: 'food' | 'ticket' | 'transport';
  label: string;
  amount: number;
  note?: string;
}

export interface BudgetSummary {
  budgetCap: number;
  foodTotal: number;
  ticketTotal: number;
  transportTotal: number;
  perPersonTotal: number;
  remaining: number;
  isOverBudget: boolean;
  ratios: {
    foodPct: number;
    ticketPct: number;
    transportPct: number;
    bufferPct: number;
  };
}

export interface TransitSegment {
  time: string;
  mode: 'subway' | 'bus' | 'walk' | 'bike' | 'taxi';
  title: string;
  directionHint: string;
  description: string;
  costPerPerson: number;
  badges: string[];
}

export interface ItineraryStop {
  id: string;
  startTime: string;
  tag: string;
  title: string;
  description: string;
  durationLabel: string;
  costPerPerson: number;
  highlightTag?: string;
  location: { name: string; address: string; lat: number; lng: number };
  transitBefore?: TransitSegment;
}

export interface PlanSnapshot {
  title: string;
  dateLabel: string;
  memberCount: number;
  budgetCap: number;
  totalDistanceKm: number;
  intensityLabel: string;
  weatherSummary: string;
  stops: ItineraryStop[];
  budgetLines: BudgetLineItem[];
  customNotes: string[];
}

export interface PlanSnapshotPatch {
  title?: string;
  dateLabel?: string;
  memberCount?: number;
  budgetCap?: number;
  totalDistanceKm?: number;
  intensityLabel?: string;
  weatherSummary?: string;
  stops?: ItineraryStop[];
  budgetLines?: BudgetLineItem[];
  customNotes?: string[];
}

export interface DiffLine {
  kind: 'add' | 'del' | 'same';
  text: string;
}

export interface PlanCommit {
  id: string;
  versionLabel: string;
  shortHash: string;
  parentId: string | null;
  branchName: PlanBranchName;
  authorId: string;
  authorName: string;
  createdAt: string;
  message: string;
  diffLines: DiffLine[];
  snapshot: PlanSnapshot;
  provenance: DataProvenance;
}

export interface OrchestratorTraceStep {
  agent: 'planner' | 'route' | 'budget' | 'preference' | 'weather' | 'validator';
  status: 'running' | 'done' | 'degraded' | 'repaired';
  summary: string;
  durationMs: number;
}

export interface WeatherForecast {
  city: string;
  dateLabel: string;
  condition: string;
  tempMinC: number | null;
  tempMaxC: number | null;
  precipitationProbability: number | null;
  hasRainAlert: boolean;
  advisory: string;
  provenance: DataProvenance;
}

export type PendingProposalStatus = 'pending' | 'merged' | 'rejected';

export interface PendingProposal {
  id: string;
  activityId: string;
  /** Null only for records created before proposals tracked their base. */
  targetBranch: PlanBranchName | null;
  baseCommitId: string | null;
  title: string;
  summary: string;
  proposedPatch: PlanSnapshotPatch;
  approverIds: string[];
  rejectedIds: string[];
  requiredMemberIds: string[];
  status: PendingProposalStatus;
  mergedCommitId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
