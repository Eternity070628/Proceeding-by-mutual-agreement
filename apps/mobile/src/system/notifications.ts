import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { TodoItem } from '@agree-then-go/domain';

export type NotificationPermissionState = 'granted' | 'denied' | 'undetermined' | 'web_fallback';

export interface InAppReminderEvent {
  id: string;
  todoId: string;
  activityId: string;
  userId: string;
  title: string;
  body: string;
  createdAt: string;
}

export interface ScheduleReminderResult {
  scheduled: boolean;
  mode: 'native' | 'in_app_fallback' | 'disabled';
  notificationId?: string;
  message: string;
}

type InAppReminderListener = (event: InAppReminderEvent) => void;

// Keep cancellation ordered with in-flight schedules, including permission prompts.
let pending: Promise<void> = Promise.resolve();

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(() => undefined, () => undefined);
  return result;
}
const inAppListeners = new Set<InAppReminderListener>();

export function subscribeInAppReminders(listener: InAppReminderListener): () => void {
  inAppListeners.add(listener);
  return () => {
    inAppListeners.delete(listener);
  };
}

function emitInAppReminder(todo: TodoItem, body: string, userId: string): void {
  const event: InAppReminderEvent = {
    id: `rem_${Date.now()}_${todo.id}`,
    todoId: todo.id,
    activityId: todo.activityId,
    userId,
    title: `待办提醒：${todo.title}`,
    body,
    createdAt: new Date().toISOString(),
  };
  for (const listener of inAppListeners) {
    listener(event);
  }
}

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionState> {
  if (Platform.OS === 'web') {
    return 'web_fallback';
  }
  try {
    const perms = await Notifications.getPermissionsAsync();
    if (perms.granted) {
      return 'granted';
    }
    return perms.canAskAgain ? 'undetermined' : 'denied';
  } catch {
    return 'denied';
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (Platform.OS === 'web') {
    return 'web_fallback';
  }
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) {
      return 'granted';
    }
    const requested = await Notifications.requestPermissionsAsync();
    return requested.granted ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

function computeTriggerSeconds(todo: TodoItem): number {
  if (todo.dueAtIso) {
    const targetMs = Date.parse(todo.dueAtIso);
    if (Number.isFinite(targetMs)) {
      const offsetMinutes = todo.remindOffset.includes('1小时')
        ? 60
        : todo.remindOffset.includes('15分钟')
          ? 15
          : 30;
      const fireMs = targetMs - offsetMinutes * 60 * 1000;
      const diffSec = Math.floor((fireMs - Date.now()) / 1000);
      return Math.max(5, diffSec);
    }
  }
  return 60 * 30;
}

interface VerifiedReminder {
  permission: NotificationPermissionState;
  isCurrent: () => boolean;
}

const staleReminder: ScheduleReminderResult = {
  scheduled: false, mode: 'disabled', message: '待办或提醒设置已变化，本次未安排提醒',
};

/**
 * Schedules a local reminder for a todo item.
 * Automatically degrades to an in-app banner on Web or when notification permission is denied.
 */
export function scheduleTodoReminder(
  todo: TodoItem,
  notificationsEnabled: boolean,
  userId: string,
  verified?: VerifiedReminder,
): Promise<ScheduleReminderResult> {
  return enqueue(() => schedule(todo, notificationsEnabled, userId, verified));
}

async function schedule(
  todo: TodoItem,
  notificationsEnabled: boolean,
  userId: string,
  verified?: VerifiedReminder,
): Promise<ScheduleReminderResult> {
  if (verified && !verified.isCurrent()) return staleReminder;
  if (!notificationsEnabled) {
    return {
      scheduled: false,
      mode: 'disabled',
      message: '已在隐私中心关闭本地提醒推送',
    };
  }

  if (todo.done) {
    await cancelMatching(userId, todo.activityId, todo.id);
    return {
      scheduled: false,
      mode: 'disabled',
      message: '待办已完成，已取消提醒',
    };
  }

  const body = `${todo.dueLabel} · 负责人：${todo.assigneeName}（${todo.remindOffset}）`;

  if (Platform.OS === 'web') {
    emitInAppReminder(todo, body, userId);
    return {
      scheduled: true,
      mode: 'in_app_fallback',
      message: '当前为浏览器预览环境，已切换为应用内顶部提醒',
    };
  }

  const status = verified?.permission ?? await requestNotificationPermission();
  if (status !== 'granted') {
    emitInAppReminder(todo, body, userId);
    return {
      scheduled: true,
      mode: 'in_app_fallback',
      message: '系统通知权限未授予，已自动降级为应用内顶部提醒，可在隐私中心重新开启',
    };
  }

  try {
    await cancelMatching(userId, todo.activityId, todo.id);
    if (verified && !verified.isCurrent()) return staleReminder;
    const seconds = computeTriggerSeconds(todo);
    const notificationId = await Notifications.scheduleNotificationAsync({
      content: {
        title: `合意成行 · ${todo.title}`,
        body,
        data: { userId, todoId: todo.id, activityId: todo.activityId },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds,
      },
    });
    if (verified && !verified.isCurrent()) {
      await Notifications.cancelScheduledNotificationAsync(notificationId);
      return staleReminder;
    }
    return {
      scheduled: true,
      mode: 'native',
      notificationId,
      message: '已设置本地推送提醒',
    };
  } catch {
    if (verified && !verified.isCurrent()) return staleReminder;
    emitInAppReminder(todo, body, userId);
    return {
      scheduled: true,
      mode: 'in_app_fallback',
      message: '设备推送调度不可用，已切换为应用内提醒',
    };
  }
}

function isTodoReminder(data: Record<string, unknown> | undefined | null, userId: string):
  data is { userId: string; todoId: string; activityId: string } {
  return data?.userId === userId && typeof data.todoId === 'string' && typeof data.activityId === 'string';
}

/** Only rooms with local jobs need a todo read after a list refresh. */
export function scheduledTodoActivities(userId: string): Promise<Set<string> | null> {
  return enqueue(async () => {
    const rooms = new Set<string>();
    if (Platform.OS === 'web') return rooms;
    try {
      for (const { content } of await Notifications.getAllScheduledNotificationsAsync()) {
        if (isTodoReminder(content.data, userId)) rooms.add(content.data.activityId);
      }
      return rooms;
    } catch {
      return null;
    }
  });
}

// The OS queue survives restarts. Never cancel another account's or unrelated tasks.
async function cancelMatching(
  userId: string,
  activityId?: string,
  todoId?: string,
  keep?: ReadonlySet<string>,
): Promise<boolean> {
  if (Platform.OS === 'web') return true;
  try {
    const requests = await Notifications.getAllScheduledNotificationsAsync();
    const matches = requests.filter(({ content }) => {
      const data = content.data;
      return isTodoReminder(data, userId) &&
        (activityId === undefined || data.activityId === activityId) &&
        (todoId === undefined || data.todoId === todoId) && !keep?.has(data.todoId);
    });
    const results = await Promise.allSettled(matches.map(({ identifier }) =>
      Notifications.cancelScheduledNotificationAsync(identifier),
    ));
    return results.every((result) => result.status === 'fulfilled');
  } catch {
    return false;
  }
}

export function cancelTodoReminders(userId: string, activityId?: string, todoId?: string): Promise<boolean> {
  return enqueue(() => cancelMatching(userId, activityId, todoId));
}

/** Reconcile the OS queue even when the previous list was lost on restart. */
export function pruneTodoReminders(
  userId: string, activityId: string, pendingIds: ReadonlySet<string>,
): Promise<boolean> {
  return enqueue(() => cancelMatching(userId, activityId, undefined, pendingIds));
}
