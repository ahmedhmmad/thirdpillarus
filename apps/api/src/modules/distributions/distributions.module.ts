import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { PermissionsService } from '../identity/permissions.service';
import { MoneyModule } from '../money/money.module';
import { AllocationService } from './allocation.service';
import { CloseController } from './close.controller';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';
import { DistributionsController } from './distributions.controller';
import { DistributionsService } from './distributions.service';
import { LocationsController } from './locations.controller';
import { LocationsService } from './locations.service';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';
import { ScanController } from './scan.controller';
import { ScanService } from './scan.service';
import { SheetsController } from './sheets.controller';
import { SheetsService } from './sheets.service';
import { TokensController } from './tokens.controller';
import { TokensService } from './tokens.service';
import { RecipientsService } from './recipients.service';

/** Phase 3b distributions. */
@Module({
  imports: [MoneyModule, FamiliesModule],
  controllers: [LocationsController, PartnersController, DistributionsController, TokensController, CollectionsController, ScanController, SheetsController, CloseController, ReviewController],
  providers: [LocationsService, PartnersService, DistributionsService, RecipientsService, TokensService, CollectionsService, ScanService, SheetsService, AllocationService, ReviewService, PermissionsService],
  exports: [CollectionsService],
})
export class DistributionsModule {}
