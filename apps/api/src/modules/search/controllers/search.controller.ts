import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { CurrentUser as CurrentUserModel } from '../../auth/interfaces/current-user.interface';
import { SearchQueryDto } from '../dto/search-query.dto';
import {
  SearchService,
  type SearchGlobalResponse,
} from '../services/search.service';

@ApiTags('Search')
@ApiBearerAuth()
@Controller({ path: 'search', version: '1' })
export class SearchController {
  constructor(
    @Inject(SearchService) private readonly searchService: SearchService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Global search across accessible workspace resources',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Search term query string',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Max items per resource type (1..50, default 10)',
  })
  @ApiQuery({
    name: 'offset',
    required: false,
    type: Number,
    description: 'Pagination offset (>=0, default 0)',
  })
  @ApiQuery({
    name: 'types',
    required: false,
    description: 'Comma-separated filter: workspaces,boards,tasks',
  })
  public async search(
    @CurrentUser() user: CurrentUserModel,
    @Query() query: SearchQueryDto,
  ): Promise<SearchGlobalResponse> {
    return this.searchService.searchGlobal(user.id, query.q ?? '', {
      limit: query.limit,
      offset: query.offset,
      types: query.types,
    });
  }
}
