import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import {
  MessagingCredentialsSchema, MessagingMappingsSchema, MessagingPausedSchema, MessagingRollbackSchema, MessagingTestMessageSchema,
  type MessagingCredentialsInput, type MessagingMappingsInput, type MessagingRollbackInput, type MessagingTestMessageInput,
} from '@bms/shared';
import type { SyncResult } from '@bms/messaging';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { toSchema } from '../distributions/distributions.openapi';
import { ConfigService, type ConnectionTest, type ConfigView } from './config.service';
import { MappingsService, type MappingsOverview } from './mappings.service';
import { OutboxService } from './outbox.service';
import { SyncService } from './sync.service';

type Req = { ctx: RequestCtx };

/**
 * The messaging settings page's API. Global scope, System Admin only (`messaging_settings`); the services check the permission
 * again because the database lets any API session write these tables. Secrets are write-only: no response carries one.
 * The test message goes through the outbox (OutboxService.sendTestMessage).
 */
@Controller('api/messaging/settings')
export class SettingsController {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(SyncService) private readonly sync: SyncService,
    @Inject(MappingsService) private readonly mappings: MappingsService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** The configuration (masks only), the synced senders and templates, each country's mappings, and `flags` for every mapping that needs attention. */
  @Get()
  @Permission('messaging_settings', 'global')
  async get(@Req() req: Req): Promise<ConfigView & MappingsOverview> {
    return { ...(await this.config.view(req.ctx)), ...(await this.mappings.overview(req.ctx)) };
  }

  @Put('credentials')
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessagingCredentialsSchema) })
  async saveCredentials(@Body(new ZodPipe(MessagingCredentialsSchema)) body: MessagingCredentialsInput, @Req() req: Req): Promise<ConfigView> {
    await this.config.saveCredentials(req.ctx, body);
    await this.sync.runQuietly(req.ctx); // "after each successful save"; a failure shows as last_error, the save stands
    return this.config.view(req.ctx);
  }

  @Post('test-connection')
  @HttpCode(200)
  @Permission('messaging_settings', 'global')
  testConnection(@Req() req: Req): Promise<ConnectionTest> {
    return this.config.testConnection(req.ctx);
  }

  @Post('sync')
  @HttpCode(200)
  @Permission('messaging_settings', 'global')
  runSync(@Req() req: Req): Promise<SyncResult> {
    return this.sync.run(req.ctx);
  }

  @Put('mappings')
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessagingMappingsSchema) })
  saveMappings(@Body(new ZodPipe(MessagingMappingsSchema)) body: MessagingMappingsInput, @Req() req: Req): Promise<MappingsOverview> {
    return this.mappings.save(req.ctx, body);
  }

  @Post('rollback')
  @HttpCode(200)
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessagingRollbackSchema) })
  rollback(@Body(new ZodPipe(MessagingRollbackSchema)) body: MessagingRollbackInput, @Req() req: Req): Promise<ConfigView> {
    return this.config.rollback(req.ctx, body.historyId, body.expectedConfigVersion);
  }

  /** One message through the outbox to a number the admin types. Without `confirm: true` it is refused (`confirm_required`) and nothing is written. */
  @Post('test-message')
  @HttpCode(200)
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessagingTestMessageSchema) })
  testMessage(@Body(new ZodPipe(MessagingTestMessageSchema)) body: MessagingTestMessageInput, @Req() req: Req): Promise<{ outboxId: string; held: boolean }> {
    return this.outbox.sendTestMessage(req.ctx, body);
  }

  @Put('paused')
  @Permission('messaging_settings', 'global')
  @ApiBody({ schema: toSchema(MessagingPausedSchema) })
  paused(@Body(new ZodPipe(MessagingPausedSchema)) body: { paused: boolean }, @Req() req: Req): Promise<ConfigView> {
    return this.config.setGlobalPaused(req.ctx, body.paused);
  }
}
