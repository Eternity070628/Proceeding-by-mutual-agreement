import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TodoItem, TodoSnapshot } from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { requireActivityMember, requireAuth } from '../auth/guards';
import { queryAll, runInTransaction } from '../db/database';
import {
  computeTodoSummary,
  generateId,
  incrementActivityEventSeq,
  mapRowToTodoItem,
  type TodoRow,
} from '../db/helpers';
import { AppError, sendOk } from '../errors';

const createTodoBodySchema = z.object({
  title: z.string().optional(),
  detail: z.string().trim().max(500).optional(),
  dueLabel: z.string().trim().min(1, '请填写截止时间说明').max(60),
  dueAtIso: z.string().datetime({ offset: true }).nullable().optional(),
  remindOffset: z.string().trim().min(1).max(40).default('提前30分钟'),
  assigneeName: z.string().trim().min(1, '请指定负责人').max(40),
  isSoon: z.boolean().optional(),
});

const patchTodoBodySchema = z.object({
  title: z.string().optional(),
  detail: z.string().trim().max(500).optional(),
  dueLabel: z.string().trim().min(1).max(60).optional(),
  dueAtIso: z.string().datetime({ offset: true }).nullable().optional(),
  remindOffset: z.string().trim().min(1).max(40).optional(),
  assigneeName: z.string().trim().min(1).max(40).optional(),
  done: z.boolean().optional(),
  snooze: z.boolean().optional(),
  isSoon: z.boolean().optional(),
});

function inferIsSoon(dueLabel: string, dueAtIso: string | null): boolean {
  if (dueAtIso) {
    const targetMs = Date.parse(dueAtIso);
    if (Number.isFinite(targetMs)) {
      const diffMs = targetMs - Date.now();
      return diffMs <= 24 * 60 * 60 * 1000;
    }
  }
  return /今天|今晚|马上|临近|即将|1小时|半小时/.test(dueLabel);
}

function listActivityTodos(ctx: ServerContext, activityId: string): TodoItem[] {
  const rows = queryAll<TodoRow>(
    ctx.db,
    `SELECT * FROM todos
     WHERE activity_id = ?
     ORDER BY done ASC, is_soon DESC, created_at DESC`,
    activityId,
  );
  return rows.map(mapRowToTodoItem);
}

function formatSnoozedDueLabel(currentLabel: string, snoozeCount: number): string {
  const base = currentLabel.replace(/（已延后\d+次）$/, '').trim();
  return `${base}（已延后${snoozeCount}次）`;
}

export function registerTodoRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/activities/:id/todos', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const snapshot = runInTransaction(ctx.db, (): TodoSnapshot => {
      const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);
      const todos = listActivityTodos(ctx, activity.id);
      return { eventSeq: activity.eventSeq, todos, summary: computeTodoSummary(todos) };
    });
    return sendOk(reply, snapshot);
  });

  app.post('/api/v1/activities/:id/todos', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string };
    const body = createTodoBodySchema.parse(request.body ?? {});
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const trimmedTitle = (body.title ?? '').trim();
    if (trimmedTitle.length === 0) {
      throw new AppError(400, 'TODO_EMPTY_TITLE', '待办标题不能为空，请填写具体事项', {
        field: 'title',
      });
    }

    const nowIso = new Date().toISOString();
    const dueAtIso = body.dueAtIso ?? null;
    const isSoon = body.isSoon ?? inferIsSoon(body.dueLabel, dueAtIso);

    const result = runInTransaction(ctx.db, () => {
      const todoId = generateId('td');
      ctx.db
        .prepare(
          `INSERT INTO todos (
            id, activity_id, title, detail, due_label, due_at_iso,
            remind_offset, assignee_name, is_soon, done, snooze_count, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
        )
        .run(
          todoId,
          activity.id,
          trimmedTitle,
          body.detail ?? '',
          body.dueLabel,
          dueAtIso,
          body.remindOffset,
          body.assigneeName,
          isSoon ? 1 : 0,
          nowIso,
          nowIso,
        );

      const seq = incrementActivityEventSeq(ctx.db, activity.id);
      const todos = listActivityTodos(ctx, activity.id);
      const todo = todos.find((t) => t.id === todoId)!;
      const summary = computeTodoSummary(todos);

      return { todo, todos, summary, seq };
    });

    ctx.hub.broadcast(activity.id, result.seq, 'todo.list.synced', authUser.id, {
      todos: result.todos,
      summary: result.summary,
    });

    return sendOk(reply, { todo: result.todo, summary: result.summary }, undefined, 201);
  });

  app.patch('/api/v1/activities/:id/todos/:todoId', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string; todoId: string };
    const body = patchTodoBodySchema.parse(request.body ?? {});
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    if (body.title !== undefined && body.title.trim().length === 0) {
      throw new AppError(400, 'TODO_EMPTY_TITLE', '待办标题不能为空，请填写具体事项', {
        field: 'title',
      });
    }

    const nowIso = new Date().toISOString();

    const result = runInTransaction(ctx.db, () => {
      const existingRow = ctx.db
        .prepare('SELECT * FROM todos WHERE id = ? AND activity_id = ?')
        .get(params.todoId, activity.id) as TodoRow | undefined;

      if (!existingRow) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的待办事项');
      }

      const current = mapRowToTodoItem(existingRow);
      const nextSnoozeCount = body.snooze ? current.snoozeCount + 1 : current.snoozeCount;

      let nextDueAtIso = body.dueAtIso !== undefined ? body.dueAtIso : current.dueAtIso;
      if (body.snooze && nextDueAtIso) {
        const parsedMs = Date.parse(nextDueAtIso);
        if (Number.isFinite(parsedMs)) {
          nextDueAtIso = new Date(parsedMs + 30 * 60 * 1000).toISOString();
        }
      }

      const baseDueLabel = body.dueLabel ?? current.dueLabel;
      const nextDueLabel = body.snooze
        ? formatSnoozedDueLabel(baseDueLabel, nextSnoozeCount)
        : baseDueLabel;

      const nextTitle = body.title !== undefined ? body.title.trim() : current.title;
      const nextDetail = body.detail !== undefined ? body.detail : current.detail;
      const nextRemindOffset = body.remindOffset ?? current.remindOffset;
      const nextAssigneeName = body.assigneeName ?? current.assigneeName;
      const nextDone = body.done !== undefined ? body.done : current.done;
      const nextIsSoon =
        body.isSoon !== undefined
          ? body.isSoon
          : body.snooze
            ? false
            : current.isSoon;

      ctx.db
        .prepare(
          `UPDATE todos
           SET title = ?, detail = ?, due_label = ?, due_at_iso = ?,
               remind_offset = ?, assignee_name = ?, is_soon = ?, done = ?,
               snooze_count = ?, updated_at = ?
           WHERE id = ? AND activity_id = ?`,
        )
        .run(
          nextTitle,
          nextDetail,
          nextDueLabel,
          nextDueAtIso,
          nextRemindOffset,
          nextAssigneeName,
          nextIsSoon ? 1 : 0,
          nextDone ? 1 : 0,
          nextSnoozeCount,
          nowIso,
          current.id,
          activity.id,
        );

      const seq = incrementActivityEventSeq(ctx.db, activity.id);
      const todos = listActivityTodos(ctx, activity.id);
      const todo = todos.find((t) => t.id === current.id)!;
      const summary = computeTodoSummary(todos);

      return { todo, todos, summary, seq };
    });

    ctx.hub.broadcast(activity.id, result.seq, 'todo.list.synced', authUser.id, {
      todos: result.todos,
      summary: result.summary,
    });

    return sendOk(reply, { todo: result.todo, summary: result.summary });
  });

  app.delete('/api/v1/activities/:id/todos/:todoId', async (request, reply) => {
    const authUser = requireAuth(ctx.db, ctx.config.jwtSecret, request);
    const params = request.params as { id: string; todoId: string };
    const { activity } = requireActivityMember(ctx.db, params.id, authUser.id);

    const result = runInTransaction(ctx.db, () => {
      const existing = ctx.db
        .prepare('SELECT id FROM todos WHERE id = ? AND activity_id = ?')
        .get(params.todoId, activity.id) as { id: string } | undefined;

      if (!existing) {
        throw new AppError(404, 'RESOURCE_NOT_FOUND', '未找到对应的待办事项');
      }

      ctx.db
        .prepare('DELETE FROM todos WHERE id = ? AND activity_id = ?')
        .run(params.todoId, activity.id);

      const seq = incrementActivityEventSeq(ctx.db, activity.id);
      const todos = listActivityTodos(ctx, activity.id);
      const summary = computeTodoSummary(todos);

      return { deletedId: params.todoId, todos, summary, seq };
    });

    ctx.hub.broadcast(activity.id, result.seq, 'todo.list.synced', authUser.id, {
      todos: result.todos,
      summary: result.summary,
    });

    return sendOk(reply, { deletedId: result.deletedId, summary: result.summary });
  });
}
