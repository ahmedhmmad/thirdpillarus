/* eslint-disable @typescript-eslint/no-unused-vars -- stub handlers only declare params so pipes and OpenAPI see them */
import { Controller, Get, NotImplementedException, Param, Post } from '@nestjs/common';
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { reasonSchema, uuidSchema } from '@bms/shared';
import { z } from 'zod';
import { Authenticated, Idempotent, Permission } from '../../platform/permission';
import { ZodPipe } from '../../platform/zod.pipe';

/**
 * TEMPORARY (Task 1, shrinks as tasks 14 and 15 land; the review routes moved to ReviewController in Task 13; the document routes moved to DocumentsController in Task 12; the intake routes moved to IntakeController in Task 7): publishes every Phase 2 route in OpenAPI with its real
 * permission and request schema so web work can start. Each handler answers 501 until its task lands.
 * Routes are removed from here as the real controllers take them over.
 */
const todo = (): never => {
  throw new NotImplementedException('not implemented yet');
};
const uuidParam = new ZodPipe(uuidSchema);
const reasonBody = new ZodPipe(z.object({ reason: reasonSchema }));
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required });
const str = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };

@Controller('api')
export class FamiliesStubsController {
  // ---- import (Task 14)
  @Post('imports')
  @Permission('approve_applications', 'country') // plan names beneficiaries + approve_applications; the stricter one is declared
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: obj({ file: { type: 'string', format: 'binary' }, mapping: { type: 'string', description: 'JSON ImportMapping' } }, ['file']) })
  createImport(): never {
    return todo();
  }

  @Post('imports/:id/validate')
  @Permission('approve_applications', 'country')
  validateImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Post('imports/:id/commit')
  @Permission('approve_applications', 'country')
  @Idempotent()
  commitImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }

  @Get('imports/:id')
  @Permission('approve_applications', 'country')
  getImport(@Param('id', uuidParam) _id: string): never {
    return todo();
  }
}
