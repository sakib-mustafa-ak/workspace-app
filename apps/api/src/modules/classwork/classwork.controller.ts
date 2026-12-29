import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorkspaceAccess } from '../../common/decorators/workspace-access.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserModel } from '../auth/interfaces/current-user.interface';
import { CreateClassworkDto, UpdateClassworkDto } from './classwork.dto';
import { ClassworkService } from './classwork.service';

@ApiTags('Classwork')
@ApiBearerAuth()
@Controller({ path: 'workspaces/:workspaceId/classwork', version: '1' })
export class ClassworkController {
  constructor(
    @Inject(ClassworkService) private readonly classwork: ClassworkService,
  ) {}

  @Get()
  @WorkspaceAccess('VIEWER')
  @ApiOperation({ summary: 'List classwork posts for a course workspace' })
  list(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() user: CurrentUserModel,
  ) {
    return this.classwork.list(workspaceId, user.id);
  }

  @Post()
  @WorkspaceAccess('ADMIN')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Publish a classwork post' })
  create(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @CurrentUser() user: CurrentUserModel,
    @Body() dto: CreateClassworkDto,
  ) {
    return this.classwork.create(workspaceId, user.id, dto);
  }

  @Patch(':postId')
  @WorkspaceAccess('ADMIN')
  @ApiOperation({ summary: 'Edit a published classwork post' })
  update(
    @Param('workspaceId', new ParseUUIDPipe()) workspaceId: string,
    @Param('postId', new ParseUUIDPipe()) postId: string,
    @CurrentUser() user: CurrentUserModel,
    @Body() dto: UpdateClassworkDto,
  ) {
    return this.classwork.update(workspaceId, postId, user.id, dto);
  }
}
