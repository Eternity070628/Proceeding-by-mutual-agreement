import type { FastifyInstance, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import {
  ConsensusDomainError,
  type ApiErrorResponse,
  type ApiSuccessResponse,
  type DataProvenance,
  type ErrorCode,
} from '@agree-then-go/domain';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly field?: string;
  public readonly retryable: boolean;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    options: { field?: string; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.field = options.field;
    this.retryable = options.retryable ?? false;
  }
}

export function sendOk<T>(
  reply: FastifyReply,
  data: T,
  provenance?: DataProvenance,
  statusCode = 200,
): FastifyReply {
  const body: ApiSuccessResponse<T> = provenance
    ? { ok: true, data, provenance }
    : { ok: true, data };
  return reply.code(statusCode).send(body);
}

export function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: ErrorCode,
  message: string,
  options: { field?: string; retryable?: boolean } = {},
): FastifyReply {
  const body: ApiErrorResponse = {
    ok: false,
    error: {
      code,
      message,
      ...(options.field ? { field: options.field } : {}),
      retryable: options.retryable ?? false,
    },
  };
  return reply.code(statusCode).send(body);
}

function mapDomainErrorStatus(code: ErrorCode): number {
  switch (code) {
    case 'INTAKE_EMPTY_ANSWER':
    case 'TODO_EMPTY_TITLE':
    case 'VOTE_OPTION_INVALID':
    case 'VALIDATION_ERROR':
      return 400;
    case 'AUTH_INVALID_CREDENTIALS':
    case 'AUTH_TOKEN_INVALID':
      return 401;
    case 'ACTIVITY_FORBIDDEN':
      return 403;
    case 'RESOURCE_NOT_FOUND':
      return 404;
    case 'AUTH_ACCOUNT_CONFLICT':
    case 'FRIEND_REQUEST_CONFLICT':
    case 'PROPOSAL_UNCONFIRMED':
      return 409;
    case 'PLAN_VALIDATION_FAILED':
      return 422;
  }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return sendError(reply, error.statusCode, error.code, error.message, {
        field: error.field,
        retryable: error.retryable,
      });
    }

    if (error instanceof ConsensusDomainError) {
      return sendError(reply, mapDomainErrorStatus(error.code), error.code, error.message, {
        field: error.field,
        retryable: false,
      });
    }

    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      const field = firstIssue?.path.join('.') || undefined;
      const message = firstIssue?.message || '请求参数格式不正确，请检查后重试';
      return sendError(reply, 400, 'VALIDATION_ERROR', message, {
        field,
        retryable: false,
      });
    }

    app.log.error(error);
    return sendError(reply, 500, 'VALIDATION_ERROR', '服务暂时开小差了，请稍后重试', {
      retryable: true,
    });
  });
}
