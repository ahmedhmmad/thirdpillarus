import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiBody, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import {
  CreateTagSchema, PatchTagSchema, TestTagSchema, uuidSchema,
  type CreateTagInput, type PatchTagInput, type RuleTestResult, type Tag, type TestTagInput,
} from '@bms/shared';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { TagsService } from './tags.service';

/**
 * Tags (global): automatic person labels from intake answers. Holders of `tags` list them, create them and edit their rules;
 * rule saves are audited. Staff never add or remove a tag on a person by hand.
 */
@Controller('api/tags')
export class TagsController {
  constructor(@Inject(TagsService) private readonly tags: TagsService) {}

  @Get()
  @Permission('tags', 'global')
  @ApiOkResponse({ description: 'TagSchema[]: every tag, in display order' })
  list(@Req() req: { ctx: RequestCtx }): Promise<Tag[]> {
    return this.tags.list(req.ctx);
  }

  /** 409 tag_key_exists; 400 form_question_locked when a rule uses a question a published form makes optional. */
  @Post()
  @Permission('tags', 'global')
  @ApiBody({ description: 'CreateTagSchema: {key, nameEn, nameAr, rules, active?}' })
  @ApiResponse({ status: 409, description: 'tag_key_exists (key)' })
  @ApiResponse({ status: 400, description: 'form_question_locked (question)' })
  @ApiResponse({ status: 403, description: 'rule_medical_forbidden' })
  create(@Body(new ZodPipe(CreateTagSchema)) body: CreateTagInput, @Req() req: { ctx: RequestCtx }): Promise<Tag> {
    return this.tags.create(req.ctx, body);
  }

  /** Runs rules against one person today: {ok, results[]}. Medical conditions read 'unknown' without `medical` in that country. */
  @Post('test')
  @HttpCode(200)
  @Permission('tags', 'global')
  @ApiBody({ description: 'TestTagSchema: {personId, rules}' })
  @ApiResponse({ status: 404, description: 'rule_person_not_found' })
  test(@Body(new ZodPipe(TestTagSchema)) body: TestTagInput, @Req() req: { ctx: RequestCtx }): Promise<RuleTestResult> {
    return this.tags.test(req.ctx, body.personId, body.rules);
  }

  @Patch(':id')
  @Permission('tags', 'global')
  @ApiBody({ description: 'PatchTagSchema: {nameEn?, nameAr?, rules?, active?}' })
  @ApiResponse({ status: 404, description: 'tag_not_found' })
  @ApiResponse({ status: 400, description: 'form_question_locked (question)' })
  @ApiResponse({ status: 403, description: 'rule_medical_forbidden' })
  patch(@Param('id', new ZodPipe(uuidSchema)) id: string, @Body(new ZodPipe(PatchTagSchema)) body: PatchTagInput, @Req() req: { ctx: RequestCtx }): Promise<Tag> {
    return this.tags.patch(req.ctx, id, body);
  }
}
