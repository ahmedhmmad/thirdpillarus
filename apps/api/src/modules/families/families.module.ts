import { Module } from '@nestjs/common';
import { TokensService } from '../distributions/tokens.service';
import { ConsentService } from '../messaging/consent.service';
import { OutboxService } from '../messaging/outbox.service';
import { ZakatModule } from '../zakat/zakat.module';
import { CaseWorkersService } from './case-workers.service';
import { DocumentsController } from './documents.controller';
import { DigitalIdController } from './digital-id.controller';
import { DigitalIdService } from './digital-id.service';
import { DocumentsService } from './documents.service';
import { ErasureController } from './erasure.controller';
import { ErasureService } from './erasure.service';
import { UploadLinksService } from './upload-links.service';
import { HomeMatchesController } from './home-matches.controller';
import { HomeMatchesService } from './home-matches.service';
import { HouseholdsController } from './households.controller';
import { HouseholdsService } from './households.service';
import { ImportController } from './import.controller';
import { ImportService } from './import.service';
import { IntakeController, IntakeFormController } from './intake.controller';
import { IntakeService } from './intake.service';
import { IntakeUploadsService } from './intake-uploads.service';
import { OutsideAidController } from './outside-aid.controller';
import { OutsideAidService } from './outside-aid.service';
import { ProgramBacklogService } from './program-backlog.service';
import { ProgramFitController } from './program-fit.controller';
import { ProgramFitService } from './program-fit.service';
import { ReviewController } from './review.controller';
import { ReviewService } from './review.service';

@Module({
  imports: [ZakatModule],
  controllers: [IntakeController, IntakeFormController, HouseholdsController, DocumentsController, ReviewController, ImportController, DigitalIdController, OutsideAidController, HomeMatchesController, ProgramFitController, ErasureController],
  // The outbox is stateless (its collaborators are the database, the consent log and the global notify module), so approving can queue the family's
  // message without a dependency on the messaging module's options. Tokens live here too: distributions imports them from this module.
  providers: [ConsentService, OutboxService, TokensService, DigitalIdService, IntakeService, IntakeUploadsService, HouseholdsService, CaseWorkersService, DocumentsService, ReviewService, ImportService, OutsideAidService, HomeMatchesService, ProgramFitService, ProgramBacklogService, ErasureService, UploadLinksService],
  exports: [IntakeService, HouseholdsService, DocumentsService, ReviewService, TokensService, DigitalIdService, OutboxService],
})
export class FamiliesModule {}
