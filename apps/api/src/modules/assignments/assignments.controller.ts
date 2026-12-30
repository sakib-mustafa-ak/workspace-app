import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { WorkspaceAccess } from '../../common/decorators/workspace-access.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserModel } from '../auth/interfaces/current-user.interface';
import {
  CreateAssignmentDto,
  SubmitAssignmentLinkDto,
} from './assignments.dto';
import { AssignmentsService } from './assignments.service';

@ApiTags('Assignments')
@ApiBearerAuth()
@Controller({ path: 'workspaces/:workspaceId/assignments', version: '1' })
export class AssignmentsController {
  constructor(
    @Inject(AssignmentsService)
    private readonly assignments: AssignmentsService,
  ) {}

  @Get()
  @WorkspaceAccess('VIEWER')
  @ApiOperation({ summary: 'List assignments for an eligible course' })
  list(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() user: CurrentUserModel,
  ) {
    return this.assignments.list(workspaceId, user.id);
  }

  @Post()
  @WorkspaceAccess('ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Publish a course assignment' })
  create(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() user: CurrentUserModel,
    @Body() dto: CreateAssignmentDto,
  ) {
    return this.assignments.create(workspaceId, user.id, dto);
  }

  @Get(':assignmentId')
  @WorkspaceAccess('VIEWER')
  @ApiOperation({
    summary: 'Get assignment detail (instructor roster or student own receipt)',
  })
  getDetail(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @CurrentUser() user: CurrentUserModel,
  ) {
    return this.assignments.getDetail(workspaceId, assignmentId, user.id);
  }

  @Put(':assignmentId/submission')
  @WorkspaceAccess('VIEWER')
  @ApiOperation({
    summary: 'Submit or replace a student Google Drive file link',
  })
  submitLink(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @CurrentUser() user: CurrentUserModel,
    @Body() dto: SubmitAssignmentLinkDto,
  ) {
    return this.assignments.submitLink(workspaceId, assignmentId, user.id, dto);
  }

  @Post(':assignmentId/submissions/:studentUserId/recheck')
  @WorkspaceAccess('VIEWER')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recheck Drive metadata/sharing for a student submission',
  })
  recheck(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @Param('studentUserId', new ParseUUIDPipe()) studentUserId: string,
    @CurrentUser() user: CurrentUserModel,
  ) {
    return this.assignments.recheckSubmission(
      workspaceId,
      assignmentId,
      studentUserId,
      user.id,
    );
  }

  @Get(':assignmentId/submissions/:studentUserId/download')
  @WorkspaceAccess('ADMIN')
  @ApiOperation({
    summary: 'Recheck and download one validated student submission file',
  })
  async downloadOne(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @Param('studentUserId', new ParseUUIDPipe()) studentUserId: string,
    @CurrentUser() user: CurrentUserModel,
    @Res() res: Response,
  ) {
    const file = await this.assignments.downloadSubmissionFile(
      workspaceId,
      assignmentId,
      studentUserId,
      user.id,
    );
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename}"`,
    );
    res.setHeader('X-Submission-Filename', file.filename);
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, X-Submission-Filename',
    );
    res.send(file.buffer);
  }

  @Get(':assignmentId/download-zip')
  @WorkspaceAccess('ADMIN')
  @ApiOperation({
    summary:
      'Download a ZIP of all validated submissions organized by course and assignment',
  })
  async downloadZip(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('assignmentId', new ParseUUIDPipe()) assignmentId: string,
    @CurrentUser() user: CurrentUserModel,
    @Res() res: Response,
  ) {
    const archive = await this.assignments.buildAssignmentZip(
      workspaceId,
      assignmentId,
      user.id,
    );
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${archive.zipFilename}"`,
    );
    const safeSummaryJson = JSON.stringify(archive.summary).replace(
      /[\u007f-\uffff]/g,
      (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );
    res.setHeader('X-Download-Summary', safeSummaryJson);
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Content-Disposition, X-Download-Summary',
    );
    res.send(archive.buffer);
  }
}
