import { Module } from '@nestjs/common';
import { FamiliesModule } from '../families/families.module';
import { PermissionsService } from '../identity/permissions.service';
import { MoneyModule } from '../money/money.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';

/** Phase 4a dashboard and PDF exports. */
@Module({
  imports: [FamiliesModule, MoneyModule],
  controllers: [DashboardController, ExportsController],
  providers: [DashboardService, ExportsService, PermissionsService],
})
export class ReportingModule {}
