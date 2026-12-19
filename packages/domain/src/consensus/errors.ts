import type { ErrorCode } from '../types/common';

/**
 * Domain-level error thrown by pure consensus rules when an invariant or validation fails.
 */
export class ConsensusDomainError extends Error {
  public readonly code: ErrorCode;
  public readonly field?: string;

  constructor(code: ErrorCode, message: string, field?: string) {
    super(message);
    this.name = 'ConsensusDomainError';
    this.code = code;
    this.field = field;
  }
}
