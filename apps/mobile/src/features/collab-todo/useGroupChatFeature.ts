import { useCallback, useState } from 'react';
import {
  ConsensusDomainError,
  validateIntakeAnswer,
  type ActivityMember,
  type ConflictItem,
  type GroupIntakeState,
  type GroupMessage,
  type IntakeQuestion,
} from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';

export interface GroupChatFeatureState {
  activityId: string | null;
  currentUserId: string | null;
  members: ActivityMember[];
  messages: GroupMessage[];
  groupIntake: GroupIntakeState | null;
  conflicts: ConflictItem[];
  unreadCount: number;
  sendingMessage: boolean;
  submittingQuestionKey: string | null;
  error: string | null;
  intakeError: string | null;
  markAsRead: () => void;
  refresh: () => Promise<void>;
  sendMessage: (content: string) => Promise<boolean>;
  startGroupIntake: (customQuestions?: IntakeQuestion[]) => Promise<boolean>;
  submitIntakeAnswer: (
    questionKey: string,
    selectedOptions: string[],
    customText?: string,
  ) => Promise<boolean>;
}

export function useGroupChatFeature(): GroupChatFeatureState {
  const activityId = useAppStore((s) => s.activeActivityId);
  const currentUserId = useAppStore((s) => s.user?.id ?? null);
  const group = useAppStore((s) => s.group);
  const unreadCount = useAppStore((s) => s.unreadGroupCount);

  const [sendingMessage, setSendingMessage] = useState(false);
  const [submittingQuestionKey, setSubmittingQuestionKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [intakeError, setIntakeError] = useState<string | null>(null);

  const markAsRead = useCallback(() => {
    appStore.markGroupRead();
  }, []);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      await appStore.refreshActiveActivity();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '同步群聊数据失败，请重试');
    }
  }, []);

  const sendMessage = useCallback(
    async (content: string): Promise<boolean> => {
      if (!activityId) {
        setError('请先选择一个活动');
        return false;
      }
      const trimmed = content.trim();
      if (!trimmed) {
        setError('请输入消息内容后再发送');
        return false;
      }

      setSendingMessage(true);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const { message } = await apiClient.sendGroupMessage(activityId, trimmed);
        if (!current()) return false;
        const existing = appStore.getState().group?.messages ?? [];
        if (!existing.some((m) => m.id === message.id)) {
          appStore.applyGroupPatch({ messages: [...existing, message] });
        }
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '发送消息失败，请稍后重试');
        return false;
      } finally {
        setSendingMessage(false);
      }
    },
    [activityId],
  );

  const startGroupIntake = useCallback(
    async (customQuestions?: IntakeQuestion[]): Promise<boolean> => {
      if (!activityId) {
        setIntakeError('请先选择一个活动');
        return false;
      }
      setIntakeError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const result = await apiClient.startGroupIntake(activityId, customQuestions);
        if (!current()) return false;
        if (result.eventSeq === undefined) await appStore.refreshActiveActivity();
        else appStore.applyIntakeResponse(result);
        return true;
      } catch (err) {
        setIntakeError(err instanceof ApiClientError ? err.message : '发起群内协同问答失败');
        return false;
      }
    },
    [activityId],
  );

  const intakeId = group?.groupIntake?.id;
  const submitIntakeAnswer = useCallback(
    async (
      questionKey: string,
      selectedOptions: string[],
      customText?: string,
    ): Promise<boolean> => {
      if (!activityId) {
        setIntakeError('请先选择一个活动');
        return false;
      }

      if (!intakeId || appStore.getState().group?.groupIntake?.id !== intakeId) {
        setIntakeError('问答轮次已更新，请刷新后重新作答');
        return false;
      }
      try {
        validateIntakeAnswer(selectedOptions, customText);
      } catch (err) {
        setIntakeError(
          err instanceof ConsensusDomainError
            ? err.message
            : '请至少勾选一个选项或填写补充说明后再提交',
        );
        return false;
      }

      setSubmittingQuestionKey(questionKey);
      setIntakeError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const res = await apiClient.answerGroupIntake(activityId, {
          intakeId,
          questionKey,
          selectedOptions,
          customText,
        });
        if (!current()) return false;
        appStore.applyIntakeResponse(res);
        // Conflicts have their own later broadcast and include the corresponding vote groups.
        if (res.conflicts || res.eventSeq === undefined) {
          await appStore.refreshActiveActivity();
        }
        return true;
      } catch (err) {
        setIntakeError(err instanceof ApiClientError ? err.message : '提交作答失败，请重试');
        return false;
      } finally {
        setSubmittingQuestionKey(null);
      }
    },
    [activityId, intakeId],
  );

  return {
    activityId,
    currentUserId,
    members: group?.members ?? [],
    messages: group?.messages ?? [],
    groupIntake: group?.groupIntake ?? null,
    conflicts: group?.conflicts ?? [],
    unreadCount,
    sendingMessage,
    submittingQuestionKey,
    error,
    intakeError,
    markAsRead,
    refresh,
    sendMessage,
    startGroupIntake,
    submitIntakeAnswer,
  };
}
