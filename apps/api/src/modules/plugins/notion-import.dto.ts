import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

export const NOTION_SOURCE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const NOTION_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export class NotionSourcesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  cursor?: string;
}

export class NotionPreviewDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(NOTION_SOURCE_ID_PATTERN, {
    message: 'Invalid Notion source identifier.',
  })
  sourceId!: string;

  @IsIn(['database', 'page'])
  sourceType!: 'database' | 'page';

  @IsUUID()
  workspaceId!: string;

  @IsOptional()
  @IsUUID()
  boardId?: string;
}

export class NotionImportDto extends NotionPreviewDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  @Matches(NOTION_IDEMPOTENCY_KEY_PATTERN, {
    message: 'Invalid idempotency key.',
  })
  idempotencyKey!: string;
}
