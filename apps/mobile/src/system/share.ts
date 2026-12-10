import { Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { Activity } from '@agree-then-go/domain';

export interface ClipboardCopyResult {
  ok: boolean;
  method: 'expo-clipboard' | 'web-clipboard' | 'unavailable';
  message: string;
}

export interface ShareInviteResult {
  ok: boolean;
  action: 'shared' | 'copied_fallback' | 'dismissed' | 'failed';
  message: string;
}

export function buildInviteDeepLink(inviteCode: string): string {
  return `agreethengo://join?code=${encodeURIComponent(inviteCode)}`;
}

/**
 * Formats a clean shareable invite message containing real activity details and invite code.
 */
export function buildInviteShareText(activity: Activity): string {
  const deepLink = buildInviteDeepLink(activity.inviteCode);
  return [
    `邀请你加入「${activity.title}」群体出行规划`,
    `时间：${activity.dateLabel} · 城市：${activity.city} · 人均预算上限：¥${activity.budgetCap}`,
    `邀请码：${activity.inviteCode}`,
    `打开「合意成行」输入邀请码或访问：${deepLink}`,
  ].join('\n');
}

/**
 * Copies text to the OS clipboard with safe Web fallback and honest status feedback.
 */
export async function copyTextToClipboard(text: string): Promise<ClipboardCopyResult> {
  if (Platform.OS === 'web') {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return {
          ok: true,
          method: 'web-clipboard',
          message: '邀请文案已复制到剪贴板',
        };
      }
    } catch {
      // Fall through to expo-clipboard
    }
  }

  try {
    await Clipboard.setStringAsync(text);
    return {
      ok: true,
      method: 'expo-clipboard',
      message: '邀请文案已复制到剪贴板',
    };
  } catch {
    return {
      ok: false,
      method: 'unavailable',
      message: '当前环境暂不支持写入剪贴板，请手动长按复制邀请码',
    };
  }
}

/**
 * Invokes the native OS Share sheet (or Web Share / clipboard fallback) for an activity invite.
 */
export async function shareActivityInvite(activity: Activity): Promise<ShareInviteResult> {
  const message = buildInviteShareText(activity);

  if (Platform.OS === 'web') {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        await navigator.share({
          title: `合意成行 · ${activity.title}`,
          text: message,
        });
        return {
          ok: true,
          action: 'shared',
          message: '已调起系统分享',
        };
      }
    } catch {
      // Fall back to clipboard copy on Web
    }
    const copyRes = await copyTextToClipboard(message);
    return {
      ok: copyRes.ok,
      action: copyRes.ok ? 'copied_fallback' : 'failed',
      message: copyRes.ok
        ? '浏览器暂不支持系统分享面板，已自动复制邀请文案'
        : copyRes.message,
    };
  }

  try {
    const result = await Share.share({
      title: `邀请加入：${activity.title}`,
      message,
    });
    if (result.action === Share.sharedAction) {
      return {
        ok: true,
        action: 'shared',
        message: '邀请已分享',
      };
    }
    return {
      ok: false,
      action: 'dismissed',
      message: '已取消分享',
    };
  } catch {
    const copyRes = await copyTextToClipboard(message);
    return {
      ok: copyRes.ok,
      action: copyRes.ok ? 'copied_fallback' : 'failed',
      message: copyRes.ok
        ? '系统分享面板唤起失败，已自动复制邀请文案到剪贴板'
        : '分享失败，请手动复制邀请码发送给好友',
    };
  }
}
