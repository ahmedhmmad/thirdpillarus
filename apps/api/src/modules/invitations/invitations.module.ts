import { Module, type DynamicModule } from '@nestjs/common';
import { MESSAGING_BASE_URL } from '../messaging/hooks.service';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';

export interface InvitationsOptions {
  /** The messaging module instance the app registered (it exports the outbox): passed in so there is one outbox, not two. */
  messaging: DynamicModule;
  /** The origin links are built on (APP_BASE_URL). */
  appBaseUrl: string;
}

/** Staff invitations. The public side (opening a link, the form) lives in the public module. */
@Module({})
export class InvitationsModule {
  static register(opts: InvitationsOptions): DynamicModule {
    return {
      module: InvitationsModule,
      imports: [opts.messaging],
      controllers: [InvitationsController],
      providers: [{ provide: MESSAGING_BASE_URL, useValue: opts.appBaseUrl }, InvitationsService],
    };
  }
}
