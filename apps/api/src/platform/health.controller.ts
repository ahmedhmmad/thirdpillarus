import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { sql, type Kysely } from 'kysely';
import { DB_TOKEN, type DB } from './db';
import { Public } from './permission';

// Deliberately outside /api: the instance's internal health check on localhost, never routed by CloudFront.
@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  /** Always 200 (it must not take the instance out of service); 'degraded' flags a dead jobs.failed-watch. */
  @Get()
  @Public()
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { status: { type: 'string', example: 'ok' }, jobWatch: { type: 'string', example: 'stale' } },
    },
  })
  async health(): Promise<{ status: 'ok' | 'degraded'; jobWatch?: 'stale' }> {
    try {
      const r = await sql<{ stale: boolean }>`
        select last_run < now() - interval '15 minutes' as stale from app.job_watch_heartbeat`.execute(this.db);
      if (r.rows[0]?.stale) return { status: 'degraded', jobWatch: 'stale' };
    } catch {
      // Heartbeat unreadable: not a reason to fail the health check.
    }
    return { status: 'ok' };
  }
}
