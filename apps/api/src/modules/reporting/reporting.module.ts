import { Module } from '@nestjs/common';
import { ReportingStubsController } from './reporting.stubs.controller';

/** Phase 4a dashboard and PDF exports. */
@Module({ controllers: [ReportingStubsController] })
export class ReportingModule {}
