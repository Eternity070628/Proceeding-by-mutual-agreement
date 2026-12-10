/**
 * Shared read-only UI component Props contracts (UI_DESIGN_SPEC.md)
 * and extensible device bridge interface contracts.
 */

import type { DataProvenance } from './common';
import type { ConflictItem, VoteGroup } from './consensus';
import type {
  BudgetLineItem,
  BudgetSummary,
  ItineraryStop,
  PlanBranchName,
  PlanCommit,
} from './itinerary';

export interface ProvenanceBadgeProps {
  provenance: DataProvenance;
  compact?: boolean;
}

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'brand' | 'coral' | 'amber';
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export interface BudgetGaugeCardProps {
  summary: BudgetSummary;
  budgetLines: BudgetLineItem[];
  versionLabel: string;
}

export interface RouteTopologyMapProps {
  stops: ItineraryStop[];
  totalDistanceKm: number;
  amapJsKey?: string;
  onNavigateExternal: (stop: ItineraryStop, provider: 'amap' | 'baidu' | 'system') => void;
}

export interface GitCommitGraphProps {
  activeBranch: PlanBranchName;
  activeCommitId: string;
  latestMainCommitId: string;
  commits: PlanCommit[];
  onRequestRollback: (commit: PlanCommit) => void;
  onRestoreLatest: () => void;
  onSwitchBranch: (branch: PlanBranchName) => void;
}

export interface ConflictVoteCardProps {
  conflict: ConflictItem;
  voteGroup?: VoteGroup;
  submitting?: boolean;
  onVote: (voteGroupId: string, optionId: string) => void;
}

export type DeviceCapabilityId =
  | 'nfc_tap_join'
  | 'wearable_health_context'
  | 'cross_device_handoff';

export interface DeviceCapabilityStatus {
  id: DeviceCapabilityId;
  label: string;
  available: boolean;
  platformSupported: boolean;
  providerName: string | null;
  reason: string;
}

export interface DeviceBridgeResult<T = unknown> {
  ok: boolean;
  capability: DeviceCapabilityId;
  available: boolean;
  message: string;
  data?: T;
}

export interface DeviceBridgeAdapter {
  getCapabilities(): Promise<DeviceCapabilityStatus[]>;
  probeCapability(id: DeviceCapabilityId): Promise<DeviceCapabilityStatus>;
  invokeCapability<T = unknown>(
    id: DeviceCapabilityId,
    payload?: Record<string, unknown>,
  ): Promise<DeviceBridgeResult<T>>;
}
