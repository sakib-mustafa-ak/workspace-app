import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';

export class StartFocusDto {
  @IsUUID()
  workspaceId!: string;

  @IsUUID()
  taskId!: string;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(120)
  workMinutes?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  breakMinutes?: number;
}

export class UpdateFocusPreferencesDto {
  @IsInt()
  @Min(5)
  @Max(120)
  workMinutes!: number;

  @IsInt()
  @Min(1)
  @Max(60)
  breakMinutes!: number;
}

export class FocusRevisionDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

export class NextPhaseFocusDto extends FocusRevisionDto {
  @IsOptional()
  @IsUUID()
  sessionId?: string;

  @IsOptional()
  @IsIn(['WORK', 'BREAK'])
  expectedPhase?: 'WORK' | 'BREAK';

  @IsOptional()
  @IsInt()
  @Min(0)
  expectedCompletedWorkCycles?: number;

  @IsOptional()
  @IsIn(['RUNNING', 'PAUSED'])
  expectedStatus?: 'RUNNING' | 'PAUSED';
}
