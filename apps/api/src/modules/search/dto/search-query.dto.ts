import { Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const SEARCH_RESOURCE_TYPES = ['workspaces', 'boards', 'tasks'] as const;
export const MAX_SEARCH_OFFSET = 500;

export type SearchResourceType = (typeof SEARCH_RESOURCE_TYPES)[number];

function parseIntegerQuery({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    if (!/^-?\d+$/.test(trimmed)) return value;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : value;
  }
  return value;
}

function parseTypesQuery({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' && !Array.isArray(value)) return value;
  const raw = Array.isArray(value)
    ? value.map((item) => (typeof item === 'string' ? item : '')).join(',')
    : value;
  if (raw.trim() === '') return undefined;
  const parts = raw.split(',').map((part) => part.trim());
  return [...new Set(parts)];
}

export class SearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @Transform(parseIntegerQuery)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @Transform(parseIntegerQuery)
  @IsInt()
  @Min(0)
  @Max(MAX_SEARCH_OFFSET)
  offset?: number;

  @IsOptional()
  @Transform(parseTypesQuery)
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(SEARCH_RESOURCE_TYPES, { each: true })
  types?: SearchResourceType[];
}
