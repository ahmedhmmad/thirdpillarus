import { Module } from '@nestjs/common';
import { ConsentService } from '../messaging/consent.service';
import { ZakatModule } from '../zakat/zakat.module';
import { DocumentsController } from './documents.controller';
import { DocumentsService } from './documents.service';
import { HouseholdsController } from './households.controller';
import { HouseholdsService } from './households.service';
import { ImportController } from './import.controller';
import { ImportService } from './import.service';
import { IntakeController } from './intake.controller';
import { IntakeService } from './intake.service';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';

@Module({
  imports: [ZakatModule],
  controllers: [IntakeController, HouseholdsController, DocumentsController, ReviewController, ImportController],
  providers: [ConsentService, IntakeService, HouseholdsService, DocumentsService, ReviewService, ImportService],
  exports: [IntakeService, HouseholdsService, DocumentsService, ReviewService],
})
export class FamiliesModule {}
