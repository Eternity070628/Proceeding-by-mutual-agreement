import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_PRIVACY_SETTINGS,
  type Activity,
  type ConfirmSheetProps,
  type DeviceCapabilityStatus,
  type PrivacyExportArchive,
  type PrivacySettings,
} from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';
import { deviceBridge } from '../../system/deviceBridge';
import {
  getNotificationPermissionStatus,
  requestNotificationPermission,
  type NotificationPermissionState,
} from '../../system/notifications';
import { copyTextToClipboard } from '../../system/share';

export interface PrivacyFeatureState {
  privacySettings: PrivacySettings;
  notificationPermission: NotificationPermissionState;
  deviceCapabilities: DeviceCapabilityStatus[];
  ownedActivities: Activity[];
  exportedArchive: PrivacyExportArchive | null;
  exportedJsonText: string | null;
  updatingSetting: boolean;
  exporting: boolean;
  deleting: boolean;
  error: string | null;
  feedback: string | null;
  deleteConfirmSheet: ConfirmSheetProps;
  toggleSetting: (key: keyof PrivacySettings, value: boolean) => Promise<boolean>;
  exportAllData: () => Promise<PrivacyExportArchive | null>;
  copyExportedJson: () => Promise<boolean>;
  requestDeleteActivity: (activity: Activity) => void;
  logout: () => Promise<void>;
}

export function usePrivacyFeature(): PrivacyFeatureState {
  const user = useAppStore((s) => s.user);
  const activities = useAppStore((s) => s.activities);

  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>('undetermined');
  const [deviceCapabilities, setDeviceCapabilities] = useState<DeviceCapabilityStatus[]>([]);
  const [exportedArchive, setExportedArchive] = useState<PrivacyExportArchive | null>(null);
  const [exportedJsonText, setExportedJsonText] = useState<string | null>(null);
  const [updatingSetting, setUpdatingSetting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [activityPendingDelete, setActivityPendingDelete] = useState<Activity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      getNotificationPermissionStatus(),
      deviceBridge.getCapabilities(),
    ]).then(([perm, caps]) => {
      if (active) {
        setNotificationPermission(perm);
        setDeviceCapabilities(caps);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const privacySettings = user?.privacySettings ?? DEFAULT_PRIVACY_SETTINGS;
  const ownedActivities = activities
    .map((item) => item.activity)
    .filter((act) => user !== null && act.ownerId === user.id);

  const toggleSetting = useCallback(
    async (key: keyof PrivacySettings, value: boolean): Promise<boolean> => {
      setUpdatingSetting(true);
      setError(null);
      setFeedback(null);
      try {
        const askPermission = key === 'enableLocalNotifications' && value
          ? async () => setNotificationPermission(await requestNotificationPermission())
          : undefined;
        const result = await appStore.updatePrivacySetting(key, value, askPermission);
        if (result === 'superseded') return false;
        if (result === 'unverified') {
          setError('开启请求已提交，暂时无法核实最新通知设置，请联网后刷新确认。');
          return false;
        }
        if (result === 'conflict') {
          setError(value
            ? '此开关已在其他会话中关闭，已同步最新设置。如需开启，请再次确认。'
            : '此开关已在其他会话中开启，已同步最新设置。如需关闭，请再次确认。');
          return false;
        }
        if (result === 'cleanupFailed') {
          setError('推送已关闭，部分系统提醒未能撤销，请重试');
          return false;
        }
        setFeedback('隐私与权限设置已更新');
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '更新隐私设置失败');
        return false;
      } finally {
        setUpdatingSetting(false);
      }
    },
    [],
  );

  const exportAllData = useCallback(async (): Promise<PrivacyExportArchive | null> => {
    setExporting(true);
    setError(null);
    setFeedback(null);
    try {
      const archive = await apiClient.exportPrivacyArchive();
      setExportedArchive(archive);
      setExportedJsonText(JSON.stringify(archive, null, 2));
      setFeedback('已导出全部个人与活动结构化 JSON 档案');
      return archive;
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '导出数据档案失败，请重试');
      return null;
    } finally {
      setExporting(false);
    }
  }, []);

  const copyExportedJson = useCallback(async (): Promise<boolean> => {
    if (!exportedJsonText) {
      setError('请先点击导出生成 JSON 档案');
      return false;
    }
    const res = await copyTextToClipboard(exportedJsonText);
    if (res.ok) {
      setFeedback('导出的 JSON 档案已复制到剪贴板');
      return true;
    }
    setError(res.message);
    return false;
  }, [exportedJsonText]);

  const requestDeleteActivity = useCallback((activity: Activity) => {
    setActivityPendingDelete(activity);
  }, []);

  const confirmDeleteActivity = useCallback(async () => {
    if (!activityPendingDelete) {
      return;
    }
    setDeleting(true);
    setError(null);
    setFeedback(null);
    try {
      const token = appStore.getState().token;
      await apiClient.deleteActivity(activityPendingDelete.id);
      if (token === appStore.getState().token) {
        await appStore.handleActivityDeleted(activityPendingDelete.id);
      }
      setFeedback(`已永久删除活动「${activityPendingDelete.title}」及全部关联记录`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '删除活动失败，请重试');
    } finally {
      setDeleting(false);
      setActivityPendingDelete(null);
    }
  }, [activityPendingDelete]);

  const logout = useCallback(async () => {
    await appStore.logout();
  }, []);

  const deleteConfirmSheet: ConfirmSheetProps = {
    visible: activityPendingDelete !== null,
    title: '永久删除该活动及关联数据？',
    description: activityPendingDelete
      ? `将彻底清除「${activityPendingDelete.title}」的所有版本快照、群聊记录、投票选票与待办事项，此操作不可恢复。`
      : '',
    confirmLabel: '确认永久删除',
    cancelLabel: '取消',
    tone: 'coral',
    loading: deleting,
    onConfirm: () => {
      void confirmDeleteActivity();
    },
    onCancel: () => setActivityPendingDelete(null),
  };

  return {
    privacySettings,
    notificationPermission,
    deviceCapabilities,
    ownedActivities,
    exportedArchive,
    exportedJsonText,
    updatingSetting,
    exporting,
    deleting,
    error,
    feedback,
    deleteConfirmSheet,
    toggleSetting,
    exportAllData,
    copyExportedJson,
    requestDeleteActivity,
    logout,
  };
}
