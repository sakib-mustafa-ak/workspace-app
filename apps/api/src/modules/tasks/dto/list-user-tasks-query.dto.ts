import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const MAX_USER_TASKS_LIMIT = 1000;

function parseStrictInt({ value }: { value: unknown }): unknown {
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

export class ListUserTasksQueryDto {
  @IsOptional()
  @Transform(parseStrictInt)
  @IsInt()
  @Min(1)
  @Max(MAX_USER_TASKS_LIMIT)
  limit?: number;

  @IsOptional()
  @IsIn(['true', 'false', '1', '0'])
  assignedToMe?: string;
}
