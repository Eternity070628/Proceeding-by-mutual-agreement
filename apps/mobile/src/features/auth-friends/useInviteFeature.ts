import { useCallback, useEffect, useState } from 'react';
import type { Activity, DeviceCapabilityStatus } from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';
import { deviceBridge } from '../../system/deviceBridge';
import {
  buildInviteShareText,
  copyTextToClipboard,
  shareActivityInvite,
} from '../../system/share';
import { parseInviteCodeInput } from './validation';

export interface InviteFeatureState {
  activeActivity: Activity | null;
  inviteShareText: string;
  nfcCapability: DeviceCapabilityStatus | null;
  joining: boolean;
  feedback: string | null;
  error: string | null;
  copyInviteText: () => Promise<boolean>;
  copyInviteCodeOnly: () => Promise<boolean>;
  shareInvite: () => Promise<boolean>;
  joinByCodeOrLink: (rawInput: string) => Promise<Activity | null>;
  triggerNfcTapJoin: () => Promise<void>;
}

export function useInviteFeature(): InviteFeatureState {
  const activeActivity = useAppStore((s) => s.overview?.activity ?? null);
  const [nfcCapability, setNfcCapability] = useState<DeviceCapabilityStatus | null>(null);
  const [joining, setJoining] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void deviceBridge.probeCapability('nfc_tap_join').then((status) => {
      if (active) {
        setNfcCapability(status);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const inviteShareText = activeActivity ? buildInviteShareText(activeActivity) : '';

  const copyInviteText = useCallback(async (): Promise<boolean> => {
    if (!activeActivity) {
      setError('当前没有可分享的活动');
      return false;
    }
    setError(null);
    const result = await copyTextToClipboard(buildInviteShareText(activeActivity));
    if (result.ok) {
      setFeedback(result.message);
      return true;
    }
    setError(result.message);
    return false;
  }, [activeActivity]);

  const copyInviteCodeOnly = useCallback(async (): Promise<boolean> => {
    if (!activeActivity) {
      setError('当前没有可复制邀请码的活动');
      return false;
    }
    setError(null);
    const result = await copyTextToClipboard(activeActivity.inviteCode);
    if (result.ok) {
      setFeedback(`邀请码 ${activeActivity.inviteCode} 已复制`);
      return true;
    }
    setError(result.message);
    return false;
  }, [activeActivity]);

  const shareInvite = useCallback(async (): Promise<boolean> => {
    if (!activeActivity) {
      setError('当前没有可分享的活动');
      return false;
    }
    setError(null);
    const result = await shareActivityInvite(activeActivity);
    if (result.ok) {
      setFeedback(result.message);
      return true;
    }
    if (result.action !== 'dismissed') {
      setError(result.message);
    }
    return false;
  }, [activeActivity]);

  const joinByCodeOrLink = useCallback(async (rawInput: string): Promise<Activity | null> => {
    const code = parseInviteCodeInput(rawInput);
    if (!code) {
      setError('请输入有效的活动邀请码或完整邀请链接');
      return null;
    }

    setJoining(true);
    setError(null);
    setFeedback(null);
    try {
      const { activity } = await apiClient.joinActivityByCode(code);
      await appStore.refreshActivities(false);
      await appStore.selectActivity(activity.id);
      setFeedback(`已成功加入「${activity.title}」`);
      return activity;
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加入活动失败，请检查邀请码');
      return null;
    } finally {
      setJoining(false);
    }
  }, []);

  const triggerNfcTapJoin = useCallback(async () => {
    setError(null);
    const res = await deviceBridge.invokeCapability('nfc_tap_join', {
      inviteCode: activeActivity?.inviteCode,
    });
    if (res.ok) {
      setFeedback(res.message);
    } else {
      setError(res.message);
    }
  }, [activeActivity]);

  return {
    activeActivity,
    inviteShareText,
    nfcCapability,
    joining,
    feedback,
    error,
    copyInviteText,
    copyInviteCodeOnly,
    shareInvite,
    joinByCodeOrLink,
    triggerNfcTapJoin,
  };
}
