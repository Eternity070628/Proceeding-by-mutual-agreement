import { useCallback, useState } from 'react';
import type { TodoItem, TodoSummary } from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';
import {
  cancelTodoReminders,
  requestNotificationPermission,
  scheduleTodoReminder,
  type ScheduleReminderResult,
} from '../../system/notifications';

export interface CreateTodoFormInput {
  title: string;
  detail?: string;
  dueLabel: string;
  dueAtIso?: string | null;
  remindOffset?: string;
  assigneeName: string;
}

export interface TodosFeatureState {
  activityId: string | null;
  todos: TodoItem[];
  previewTodos: TodoItem[];
  summary: TodoSummary;
  bellBadgeCount: number;
  submitting: boolean;
  mutatingTodoId: string | null;
  titleError: string | null;
  error: string | null;
  lastReminderFeedback: string | null;
  refresh: () => Promise<void>;
  createTodo: (input: CreateTodoFormInput) => Promise<ScheduleReminderResult | null>;
  toggleTodoDone: (todo: TodoItem) => Promise<boolean>;
  snoozeTodo: (todo: TodoItem) => Promise<boolean>;
  updateTodoDetails: (
    todoId: string,
    patch: Partial<CreateTodoFormInput>,
  ) => Promise<boolean>;
  deleteTodo: (todoId: string) => Promise<boolean>;
}

// A peer may have completed or removed the item while our mutation was in flight.
async function scheduleCurrentReminder(todoId: string, userId: string): Promise<ScheduleReminderResult> {
  const { user, todos } = appStore.getState();
  const current = todos.find((item) => item.id === todoId);
  if (!current || current.done || user?.id !== userId) {
    return { scheduled: false, mode: 'disabled', message: '待办已完成或移除，无需提醒' };
  }
  if (!user.privacySettings.enableLocalNotifications) {
    return { scheduled: false, mode: 'disabled', message: '已在隐私中心关闭本地提醒推送' };
  }
  const selected = appStore.activityGuard(current.activityId);
  const stillPending = () => selected() && appStore.getState().todos.some((item) =>
    item.id === todoId && !item.done);
  // The permission dialog can outlive the activity or a remote opt-out. Check afterwards,
  // outside the native queue so checking consent can safely await cancellation.
  const permission = await requestNotificationPermission();
  if (!stillPending() || !await appStore.refreshPrivacy()) {
    return { scheduled: false, mode: 'disabled', message: '未能核实当前提醒设置，本次未安排提醒' };
  }
  const verified = appStore.getState().user;
  const isCurrent = () => stillPending() && appStore.getState().user?.privacyRevisions.enableLocalNotifications
    === verified?.privacyRevisions.enableLocalNotifications;
  return scheduleTodoReminder(current, !!verified?.privacySettings.enableLocalNotifications, userId, {
    permission, isCurrent,
  });
}

export function useTodosFeature(): TodosFeatureState {
  const activityId = useAppStore((s) => s.activeActivityId);
  const todos = useAppStore((s) => s.todos);
  const summary = useAppStore((s) => s.todoSummary);
  const bellBadgeCount = useAppStore((s) => s.bellBadgeCount);
  const userId = useAppStore((s) => s.user?.id);

  const [submitting, setSubmitting] = useState(false);
  const [mutatingTodoId, setMutatingTodoId] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastReminderFeedback, setLastReminderFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!activityId || !userId) {
      return;
    }
    setError(null);
    try {
      await appStore.refreshTodos(activityId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加载待办清单失败，请重试');
    }
  }, [activityId, userId]);

  const createTodo = useCallback(
    async (input: CreateTodoFormInput): Promise<ScheduleReminderResult | null> => {
      if (!activityId || !userId) {
        setError('请先选择一个活动');
        return null;
      }

      const trimmedTitle = input.title.trim();
      if (!trimmedTitle) {
        setTitleError('待办标题不能为空，请填写具体事项');
        return null;
      }

      setSubmitting(true);
      setTitleError(null);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const res = await apiClient.createTodo(activityId, {
          ...input,
          title: trimmedTitle,
        });
        if (!current()) return null;
        await appStore.refreshTodos(activityId);
        if (!current()) return null;

        const reminder = await scheduleCurrentReminder(res.todo.id, userId);
        setLastReminderFeedback(reminder.message);
        return reminder;
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'TODO_EMPTY_TITLE') {
          setTitleError(err.message);
        } else {
          setError(err instanceof ApiClientError ? err.message : '新建待办失败，请重试');
        }
        return null;
      } finally {
        setSubmitting(false);
      }
    },
    [activityId, userId],
  );

  const toggleTodoDone = useCallback(
    async (todo: TodoItem): Promise<boolean> => {
      if (!activityId || !userId) {
        return false;
      }
      setMutatingTodoId(todo.id);
      setError(null);
      try {
        const nextDone = !todo.done;
        const current = appStore.activityGuard(activityId);
        const res = await apiClient.updateTodo(activityId, todo.id, { done: nextDone });
        if (nextDone) await cancelTodoReminders(userId, activityId, todo.id);
        if (!current()) return false;
        await appStore.refreshTodos(activityId);
        if (!current()) return false;

        if (!nextDone) {
          const reminder = await scheduleCurrentReminder(res.todo.id, userId);
          setLastReminderFeedback(reminder.message);
        }
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '更新待办状态失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId, userId],
  );

  const snoozeTodo = useCallback(
    async (todo: TodoItem): Promise<boolean> => {
      if (!activityId || !userId) {
        return false;
      }
      setMutatingTodoId(todo.id);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        const res = await apiClient.updateTodo(activityId, todo.id, { snooze: true });
        if (!current()) return false;
        await appStore.refreshTodos(activityId);
        if (!current()) return false;

        const reminder = await scheduleCurrentReminder(res.todo.id, userId);
        setLastReminderFeedback(`已延后提醒：${reminder.message}`);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '延后提醒失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId, userId],
  );

  const updateTodoDetails = useCallback(
    async (todoId: string, patch: Partial<CreateTodoFormInput>): Promise<boolean> => {
      if (!activityId || !userId) {
        return false;
      }
      if (patch.title !== undefined && patch.title.trim().length === 0) {
        setTitleError('待办标题不能为空，请填写具体事项');
        return false;
      }

      setMutatingTodoId(todoId);
      setTitleError(null);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        await apiClient.updateTodo(activityId, todoId, patch);
        if (!current()) return false;
        await appStore.refreshTodos(activityId);
        if (!current()) return false;
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '修改待办失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId, userId],
  );

  const deleteTodo = useCallback(
    async (todoId: string): Promise<boolean> => {
      if (!activityId || !userId) {
        return false;
      }
      setMutatingTodoId(todoId);
      setError(null);
      try {
        const current = appStore.activityGuard(activityId);
        await apiClient.deleteTodo(activityId, todoId);
        await cancelTodoReminders(userId, activityId, todoId);
        if (!current()) return false;
        await appStore.refreshTodos(activityId);
        if (!current()) return false;
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '删除待办失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId, userId],
  );

  const previewTodos = todos.filter((t) => !t.done).slice(0, 3);

  return {
    activityId,
    todos,
    previewTodos,
    summary,
    bellBadgeCount,
    submitting,
    mutatingTodoId,
    titleError,
    error,
    lastReminderFeedback,
    refresh,
    createTodo,
    toggleTodoDone,
    snoozeTodo,
    updateTodoDetails,
    deleteTodo,
  };
}
