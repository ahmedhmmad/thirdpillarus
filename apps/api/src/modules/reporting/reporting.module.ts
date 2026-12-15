import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { PermissionsService } from '../identity/permissions.service';
import { MoneyModule } from '../money/money.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { ReportingStubsController } from './reporting.stubs.controller';

/** Phase 4a dashboard and PDF exports. */
@Module({
  imports: [FamiliesModule, MoneyModule],
  controllers: [DashboardController, ReportingStubsController],
  providers: [DashboardService, PermissionsService],
})
export class ReportingModule {}
