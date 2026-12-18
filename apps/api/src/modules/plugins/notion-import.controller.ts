import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as User } from '../auth/interfaces/current-user.interface';
import {
  NotionImportDto,
  NotionPreviewDto,
  NotionSourcesQueryDto,
} from './notion-import.dto';
import { NotionImportService } from './notion-import.service';

@ApiTags('Plugins')
@ApiBearerAuth()
@Controller({ path: 'plugins/notion', version: '1' })
export class NotionImportController {
  constructor(
    @Inject(NotionImportService)
    private readonly notionImport: NotionImportService,
  ) {}

  @Get('sources')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary: 'List authorized Notion pages and databases for the current user',
  })
  sources(@CurrentUser() user: User, @Query() query: NotionSourcesQueryDto) {
    return this.notionImport.listSources(user.id, query.cursor);
  }

  @Post('preview')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Preview a Notion page or database import without modifying boards',
  })
  preview(@CurrentUser() user: User, @Body() body: NotionPreviewDto) {
    return this.notionImport.preview(user.id, body);
  }

  @Post('import')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Import an authorized Notion page or database into a workspace board',
  })
  importSource(@CurrentUser() user: User, @Body() body: NotionImportDto) {
    return this.notionImport.importSource(user.id, body);
  }
}
