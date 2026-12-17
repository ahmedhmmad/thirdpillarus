import { applyDecorators, HttpException } from '@nestjs/common';
import { ApiBody, ApiResponse } from '@nestjs/swagger';
import type { ZodTypeAny } from 'zod';
import { Idempotent } from '../../platform/permission';
import { toSchema } from '../distributions/distributions.openapi';

export { toSchema };

/** The answer of every Phase 3c stub route until its task implements it. */
export const notImplemented = (): never => {
  throw new HttpException({ error: 'not_implemented', message: 'this route is not implemented yet' }, 501);
};

/**
 * Documents a route: its request body, its success body and the refusal codes it can answer (the error codes live in
 * field.errors.ts and distributions.errors.ts; the OpenAPI lists them so the app and the web know them).
 */
export function field(opts: { body?: ZodTypeAny; ok?: ZodTypeAny; status?: 200 | 201; refusals?: Record<number, string>; idempotent?: boolean; implemented?: boolean } = {}): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ...(opts.implemented ? [] : [ApiResponse({ status: 501, description: 'not_implemented (temporary stub)' })]),
    ...(opts.ok ? [ApiResponse({ status: opts.status ?? 200, schema: toSchema(opts.ok) })] : []),
    ...(opts.body ? [ApiBody({ schema: toSchema(opts.body) })] : []),
    ...Object.entries(opts.refusals ?? {}).map(([status, description]) => ApiResponse({ status: Number(status), description })),
    ...(opts.idempotent ? [Idempotent()] : []),
  );
}
