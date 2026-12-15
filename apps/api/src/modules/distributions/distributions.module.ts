import { Module } from '@nestjs/common';
import { PermissionsService } from '../identity/permissions.service';
import { MoneyModule } from '../money/money.module';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';
import { DistributionsController } from './distributions.controller';
import { DistributionsService } from './distributions.service';
import { DistributionsStubsController } from './distributions.stubs.controller';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';
import { ScanController } from './scan.controller';
import { ScanService } from './scan.service';
import { TokensController } from './tokens.controller';
import { TokensService } from './tokens.service';
import { RecipientsService } from './recipients.service';

/** Phase 3b distributions. */
@Module({
  imports: [MoneyModule],
  controllers: [LocationsController, PartnersController, DistributionsController, TokensController, CollectionsController, ScanController, DistributionsStubsController],
  providers: [LocationsService, PartnersService, DistributionsService, RecipientsService, TokensService, CollectionsService, ScanService, PermissionsService],
})
export class DistributionsModule {}
