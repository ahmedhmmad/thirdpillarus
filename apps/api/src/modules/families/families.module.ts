import { Module } from '@nestjs/common';
import { ZakatModule } from '../zakat/zakat.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { HouseholdsController } from './households.controller';
import { HouseholdsService } from './households.service';
import { IntakeController } from './intake.controller';
import { IntakeService } from './intake.service';

@Module({
  imports: [ZakatModule],
  controllers: [IntakeController, HouseholdsController, DocumentsController],
  providers: [IntakeService, HouseholdsService, DocumentsService],
  exports: [IntakeService, HouseholdsService, DocumentsService],
})
export class FamiliesModule {}
