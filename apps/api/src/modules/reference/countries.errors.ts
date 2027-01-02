import { HttpException } from '@nestjs/common';

/**
 * Every refusal of the country settings that is not about messages, its HTTP status and the params the web fills into `errors.<code>`.
 * The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * countries.errors.test.ts checks that each code has an en and an ar text carrying every param.
 */
export const COUNTRY_ERRORS = {
  country_code_exists: { status: 409, params: ['code'] },
  country_currency_fixed: { status: 409, params: ['currency'] },
  staff_intake_off: { status: 409, params: ['countryName'] },
  usd_not_allowed: { status: 422, params: ['countryName', 'currency'] },
  program_in_use: { status: 409, params: ['programName', 'families', 'distributions'] },
  program_schedule_on: { status: 409, params: ['programName'] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type CountryErrorCode = keyof typeof COUNTRY_ERRORS;

export class CountryError extends HttpException {
  constructor(readonly code: CountryErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, COUNTRY_ERRORS[code].status);
  }
}
