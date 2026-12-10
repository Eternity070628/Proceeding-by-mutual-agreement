import { useCallback, useState } from 'react';
import type { TodoItem, TodoSummary } from '@agree-then-go/domain';
import { apiClient, ApiClientError, appStore, useAppStore } from '../../services';
import {
  cancelTodoReminder,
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

export function useTodosFeature(): TodosFeatureState {
  const activityId = useAppStore((s) => s.activeActivityId);
  const todos = useAppStore((s) => s.todos);
  const summary = useAppStore((s) => s.todoSummary);
  const bellBadgeCount = useAppStore((s) => s.bellBadgeCount);
  const notificationsEnabled = useAppStore(
    (s) => s.user?.privacySettings.enableLocalNotifications ?? true,
  );

  const [submitting, setSubmitting] = useState(false);
  const [mutatingTodoId, setMutatingTodoId] = useState<string | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastReminderFeedback, setLastReminderFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!activityId) {
      return;
    }
    setError(null);
    try {
      const res = await apiClient.getTodos(activityId);
      appStore.applyTodosSnapshot(res.todos, res.summary);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '加载待办清单失败，请重试');
    }
  }, [activityId]);

  const createTodo = useCallback(
    async (input: CreateTodoFormInput): Promise<ScheduleReminderResult | null> => {
      if (!activityId) {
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
        const res = await apiClient.createTodo(activityId, {
          ...input,
          title: trimmedTitle,
        });
        const listRes = await apiClient.getTodos(activityId);
        appStore.applyTodosSnapshot(listRes.todos, listRes.summary);

        const reminder = await scheduleTodoReminder(res.todo, notificationsEnabled);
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
    [activityId, notificationsEnabled],
  );

  const toggleTodoDone = useCallback(
    async (todo: TodoItem): Promise<boolean> => {
      if (!activityId) {
        return false;
      }
      setMutatingTodoId(todo.id);
      setError(null);
      try {
        const nextDone = !todo.done;
        const res = await apiClient.updateTodo(activityId, todo.id, { done: nextDone });
        const listRes = await apiClient.getTodos(activityId);
        appStore.applyTodosSnapshot(listRes.todos, listRes.summary);

        if (nextDone) {
          await cancelTodoReminder(todo.id);
        } else {
          const reminder = await scheduleTodoReminder(res.todo, notificationsEnabled);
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
    [activityId, notificationsEnabled],
  );

  const snoozeTodo = useCallback(
    async (todo: TodoItem): Promise<boolean> => {
      if (!activityId) {
        return false;
      }
      setMutatingTodoId(todo.id);
      setError(null);
      try {
        const res = await apiClient.updateTodo(activityId, todo.id, { snooze: true });
        const listRes = await apiClient.getTodos(activityId);
        appStore.applyTodosSnapshot(listRes.todos, listRes.summary);

        const reminder = await scheduleTodoReminder(res.todo, notificationsEnabled);
        setLastReminderFeedback(`已延后提醒：${reminder.message}`);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '延后提醒失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId, notificationsEnabled],
  );

  const updateTodoDetails = useCallback(
    async (todoId: string, patch: Partial<CreateTodoFormInput>): Promise<boolean> => {
      if (!activityId) {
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
        await apiClient.updateTodo(activityId, todoId, patch);
        const listRes = await apiClient.getTodos(activityId);
        appStore.applyTodosSnapshot(listRes.todos, listRes.summary);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '修改待办失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId],
  );

  const deleteTodo = useCallback(
    async (todoId: string): Promise<boolean> => {
      if (!activityId) {
        return false;
      }
      setMutatingTodoId(todoId);
      setError(null);
      try {
        await apiClient.deleteTodo(activityId, todoId);
        await cancelTodoReminder(todoId);
        const listRes = await apiClient.getTodos(activityId);
        appStore.applyTodosSnapshot(listRes.todos, listRes.summary);
        return true;
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : '删除待办失败');
        return false;
      } finally {
        setMutatingTodoId(null);
      }
    },
    [activityId],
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
