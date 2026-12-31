import { useCallback, useMemo, useState } from 'react';
import type {
  ActivityMember,
  ConfirmSheetProps,
  ConflictItem,
  ConflictVoteCardProps,
  ContingencyStatus,
  PendingProposal,
  PlanSnapshotPatch,
  VoteGroup,
} from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';

export interface ConsensusFeatureState {
  activityId: string | null;
  members: ActivityMember[];
  hardConflicts: ConflictItem[];
  compatibleDiffs: ConflictItem[];
  missingInfos: ConflictItem[];
  voteGroups: VoteGroup[];
  conflictVoteCards: ConflictVoteCardProps[];
  pendingProposals: PendingProposal[];
  contingencyStatus: ContingencyStatus | null;
  submittingVoteGroupId: string | null;
  submittingProposalId: string | null;
  togglingContingency: boolean;
  error: string | null;
  contingencyConfirmSheet: ConfirmSheetProps;
  markAsRead: () => void;
  refresh: () => Promise<void>;
  castVote: (voteGroupId: string, optionId: string) => Promise<boolean>;
  createProposal: (input: {
    title: string;
    summary: string;
    snapshotPatch: PlanSnapshotPatch;
  }) => Promise<boolean>;
  respondProposal: (proposalId: string, decision: 'approve' | 'reject') => Promise<boolean>;
  requestContingencyToggle: (enable: boolean) => void;
}

export function useConsensusFeature(): ConsensusFeatureState {
  const activityId = useAppStore((s) => s.activeActivityId);
  const baseCommitId = useAppStore((s) => s.overview?.activeCommit?.id);
  const consensus = useAppStore((s) => s.consensus);

  const [submittingVoteGroupId, setSubmittingVoteGroupId] = useState<string | null>(null);
  const [submittingProposalId, setSubmittingProposalId] = useState<string | null>(null);
  const [togglingContingency, setTogglingContingency] = useState(false);
  const [pendingContingencyTarget, setPendingContingencyTarget] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const markAsRead = useCallback(() => {
    appStore.markAgreeRead();
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      await appStore.refreshActiveActivity();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加载协商数据失败，请重试');
    }
  }, []);

  const castVote = useCallback(
    async (voteGroupId: string, optionId: string): Promise<boolean> => {
      if (!activityId) {
        setError('请先选择一个活动');
        return false;
      }

      setSubmittingVoteGroupId(voteGroupId);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const result = await apiClient.castVote(activityId, voteGroupId, optionId);
        if (!current()) return false;
        appStore.applyConsensusResponse(result);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '投票提交失败，请重试');
        return false;
      } finally {
        setSubmittingVoteGroupId(null);
      }
    },
    [activityId],
  );

  const createProposal = useCallback(
    async (input: {
      title: string;
      summary: string;
      snapshotPatch: PlanSnapshotPatch;
    }): Promise<boolean> => {
      if (!activityId || !baseCommitId) {
        setError('请先加载活动方案');
        return false;
      }
      if (!input.title.trim() || !input.summary.trim()) {
        setError('请填写提案标题与变更说明');
        return false;
      }

      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const result = await apiClient.createProposal(activityId, {
          baseCommitId,
          title: input.title.trim(),
          summary: input.summary.trim(),
          snapshotPatch: input.snapshotPatch,
        });
        if (!current()) return false;
        appStore.applyConsensusResponse(result);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '提交暂存提案失败');
        return false;
      }
    },
    [activityId, baseCommitId],
  );

  const respondProposal = useCallback(
    async (proposalId: string, decision: 'approve' | 'reject'): Promise<boolean> => {
      if (!activityId) {
        setError('请先选择一个活动');
        return false;
      }

      setSubmittingProposalId(proposalId);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const res = await apiClient.respondProposal(activityId, proposalId, decision);
        if (!current()) return false;
        appStore.applyConsensusResponse({ proposal: res.proposal, eventSeq: res.eventSeq });
        if (res.mergedCommit) {
          await appStore.refreshActiveActivity();
        }
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '提案表态失败，请重试');
        return false;
      } finally {
        setSubmittingProposalId(null);
      }
    },
    [activityId],
  );

  const requestContingencyToggle = useCallback((enable: boolean) => {
    setPendingContingencyTarget(enable);
  }, []);

  const confirmContingencyToggle = useCallback(async () => {
    if (!activityId || pendingContingencyTarget === null) {
      setPendingContingencyTarget(null);
      return;
    }

    setTogglingContingency(true);
    setError(null);
    try {
      await apiClient.toggleContingency(activityId, pendingContingencyTarget);
      await appStore.refreshActiveActivity();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '切换应急分支失败，请重试');
    } finally {
      setTogglingContingency(false);
      setPendingContingencyTarget(null);
    }
  }, [activityId, pendingContingencyTarget]);

  const conflicts = consensus?.conflicts ?? [];
  const voteGroups = consensus?.voteGroups ?? [];

  const hardConflicts = useMemo(
    () => conflicts.filter((c) => c.severity === 'hard_conflict'),
    [conflicts],
  );
  const compatibleDiffs = useMemo(
    () => conflicts.filter((c) => c.severity === 'compatible_diff'),
    [conflicts],
  );
  const missingInfos = useMemo(
    () => conflicts.filter((c) => c.severity === 'missing_info'),
    [conflicts],
  );

  const conflictVoteCards = useMemo<ConflictVoteCardProps[]>(() => {
    const groupById = new Map(voteGroups.map((g) => [g.id, g]));
    return conflicts.map((conflict) => ({
      conflict,
      voteGroup: conflict.voteGroupId ? groupById.get(conflict.voteGroupId) : undefined,
      submitting:
        Boolean(conflict.voteGroupId) && submittingVoteGroupId === conflict.voteGroupId,
      onVote: (vgId, optId) => {
        void castVote(vgId, optId);
      },
    }));
  }, [conflicts, voteGroups, submittingVoteGroupId, castVote]);

  const contingencyConfirmSheet: ConfirmSheetProps = {
    visible: pendingContingencyTarget !== null,
    title: pendingContingencyTarget ? '切换到应急备选分支（Plan B）？' : '切回主干方案（main）？',
    description: pendingContingencyTarget
      ? '切换后全群行程与预算视图将同步更新为 Plan B，原 main 主干历史提交将完整保留，随时可切回。'
      : '切回主干将恢复至 main 分支最新提交，Plan B 历史记录同样保留不丢失。',
    confirmLabel: pendingContingencyTarget ? '确认启用 Plan B' : '确认切回 main',
    cancelLabel: '暂不切换',
    tone: pendingContingencyTarget ? 'amber' : 'brand',
    loading: togglingContingency,
    onConfirm: () => {
      void confirmContingencyToggle();
    },
    onCancel: () => setPendingContingencyTarget(null),
  };

  return {
    activityId,
    members: consensus?.members ?? [],
    hardConflicts,
    compatibleDiffs,
    missingInfos,
    voteGroups,
    conflictVoteCards,
    pendingProposals: consensus?.pendingProposals ?? [],
    contingencyStatus: consensus?.contingencyStatus ?? null,
    submittingVoteGroupId,
    submittingProposalId,
    togglingContingency,
    error,
    contingencyConfirmSheet,
    markAsRead,
    refresh,
    castVote,
    createProposal,
    respondProposal,
    requestContingencyToggle,
  };
}
