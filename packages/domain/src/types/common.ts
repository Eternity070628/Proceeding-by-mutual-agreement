/**
 * Common API, provenance, and error contracts shared across mobile, server, and domain.
 */

export type ProvenanceSource =
  | 'deepseek'
  | 'qwen'
  | 'doubao'
  | 'tavily'
  | 'open-meteo'
  | 'amap'
  | 'rule-engine'
  | 'user';

export interface DataProvenance {
  source: ProvenanceSource;
  updatedAt: string;
  note?: string;
}

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INTAKE_EMPTY_ANSWER'
  | 'TODO_EMPTY_TITLE'
  | 'VOTE_OPTION_INVALID'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'AUTH_TOKEN_INVALID'
  | 'ACTIVITY_FORBIDDEN'
  | 'RESOURCE_NOT_FOUND'
  | 'AUTH_ACCOUNT_CONFLICT'
  | 'FRIEND_REQUEST_CONFLICT'
  | 'PROPOSAL_UNCONFIRMED'
  | 'PLAN_VALIDATION_FAILED';

export interface ApiErrorDetail {
  code: ErrorCode;
  message: string;
  field?: string;
  retryable: boolean;
}

export interface ApiSuccessResponse<T> {
  ok: true;
  data: T;
  provenance?: DataProvenance;
}

export interface ApiErrorResponse {
  ok: false;
  error: ApiErrorDetail;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;

export interface HealthStatus {
  status: 'ok';
  llmMode: 'external' | 'rule-engine';
  searchEnabled: boolean;
  serverTime: string;
}
