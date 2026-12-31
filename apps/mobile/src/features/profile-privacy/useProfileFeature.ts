import { useCallback, useState } from 'react';
import type {
  ActivityRecap,
  ScheduleBusySlot,
  UserPreferenceTag,
  UserProfile,
} from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';

export interface CreateRecapInput {
  activityTitle: string;
  dateLabel: string;
  rating: number;
  budgetPerPerson: number;
  takeaway: string;
  extractPreference?: boolean;
}

export interface ProfileFeatureState {
  user: UserProfile | null;
  schedule: ScheduleBusySlot[];
  preferences: UserPreferenceTag[];
  recaps: ActivityRecap[];
  saving: boolean;
  error: string | null;
  feedback: string | null;
  updateBasicInfo: (input: { nickname?: string; bio?: string }) => Promise<boolean>;
  addScheduleSlot: (slot: Omit<ScheduleBusySlot, 'id'>) => Promise<boolean>;
  removeScheduleSlot: (slotId: string) => Promise<boolean>;
  addPreferenceTag: (label: string, category?: UserPreferenceTag['category']) => Promise<boolean>;
  removePreferenceTag: (tagId: string) => Promise<boolean>;
  addRecap: (input: CreateRecapInput) => Promise<boolean>;
}

export function useProfileFeature(): ProfileFeatureState {
  const user = useAppStore((s) => s.user);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const updateBasicInfo = useCallback(
    async (input: { nickname?: string; bio?: string }): Promise<boolean> => {
      if (input.nickname !== undefined && input.nickname.trim().length === 0) {
        setError('昵称不能为空');
        return false;
      }

      setSaving(true);
      setError(null);
      setFeedback(null);
      try {
        const { user: updated } = await apiClient.updateMe({
          ...(input.nickname !== undefined ? { nickname: input.nickname.trim() } : {}),
          ...(input.bio !== undefined ? { bio: input.bio.trim() } : {}),
        });
        await appStore.setUser(updated);
        setFeedback('个人资料已保存');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '保存个人资料失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  const addScheduleSlot = useCallback(
    async (slot: Omit<ScheduleBusySlot, 'id'>): Promise<boolean> => {
      if (!user) {
        return false;
      }
      if (!slot.title.trim() || !slot.dateLabel.trim()) {
        setError('请填写日程事项和日期');
        return false;
      }

      const nextSlot: ScheduleBusySlot = {
        ...slot,
        id: `sch_${Date.now()}`,
        title: slot.title.trim(),
        dateLabel: slot.dateLabel.trim(),
      };

      setSaving(true);
      setError(null);
      try {
        const { user: updated } = await apiClient.updateMe({
          schedule: [nextSlot, ...user.schedule],
        });
        await appStore.setUser(updated);
        setFeedback('已添加个人日程，后续规划将自动避撞');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '添加个人日程失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [user],
  );

  const removeScheduleSlot = useCallback(
    async (slotId: string): Promise<boolean> => {
      if (!user) {
        return false;
      }
      setSaving(true);
      setError(null);
      try {
        const { user: updated } = await apiClient.updateMe({
          schedule: user.schedule.filter((item) => item.id !== slotId),
        });
        await appStore.setUser(updated);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '删除个人日程失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [user],
  );

  const addPreferenceTag = useCallback(
    async (
      label: string,
      category: UserPreferenceTag['category'] = 'general',
    ): Promise<boolean> => {
      if (!user) {
        return false;
      }
      const trimmed = label.trim();
      if (!trimmed) {
        setError('请输入偏好标签内容');
        return false;
      }

      const nextTag: UserPreferenceTag = {
        id: `pref_${Date.now()}`,
        label: trimmed,
        category,
        source: 'manual',
        createdAt: new Date().toISOString(),
      };

      setSaving(true);
      setError(null);
      try {
        const { user: updated } = await apiClient.updateMe({
          preferences: [nextTag, ...user.preferences],
        });
        await appStore.setUser(updated);
        setFeedback('已保存个人偏好');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '保存偏好标签失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [user],
  );

  const removePreferenceTag = useCallback(
    async (tagId: string): Promise<boolean> => {
      if (!user) {
        return false;
      }
      setSaving(true);
      setError(null);
      try {
        const { user: updated } = await apiClient.updateMe({
          preferences: user.preferences.filter((item) => item.id !== tagId),
        });
        await appStore.setUser(updated);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '删除偏好标签失败');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [user],
  );

  const addRecap = useCallback(async (input: CreateRecapInput): Promise<boolean> => {
    if (!input.activityTitle.trim() || !input.takeaway.trim()) {
      setError('请填写活动名称和复盘总结');
      return false;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const { user: updated } = await apiClient.createRecap({
        ...input,
        activityTitle: input.activityTitle.trim(),
        takeaway: input.takeaway.trim(),
      });
      await appStore.setUser(updated);
      setFeedback(
        input.extractPreference ? '已保存活动复盘并提炼至个人偏好库' : '已保存活动复盘记录',
      );
      return true;
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '保存活动复盘失败');
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  return {
    user,
    schedule: user?.schedule ?? [],
    preferences: user?.preferences ?? [],
    recaps: user?.recaps ?? [],
    saving,
    error,
    feedback,
    updateBasicInfo,
    addScheduleSlot,
    removeScheduleSlot,
    addPreferenceTag,
    removePreferenceTag,
    addRecap,
  };
}
