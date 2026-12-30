import { BadRequestException } from '@nestjs/common';
import {
  IsEmail,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export const ASSIGNMENT_TITLE_MAX_LENGTH = 160;
export const ASSIGNMENT_INSTRUCTIONS_MAX_LENGTH = 5000;
export const ASSIGNMENT_TIMEZONE_MAX_LENGTH = 64;
export const ASSIGNMENT_IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const ASSIGNMENT_DRIVE_URL_MAX_LENGTH = 2048;

export function normalizeAssignmentTitle(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException('Assignment title is required.');
  }
  if (trimmed.length > ASSIGNMENT_TITLE_MAX_LENGTH) {
    throw new BadRequestException(
      `Assignment title must be at most ${ASSIGNMENT_TITLE_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export function normalizeAssignmentInstructions(value: string): string {
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  if (!trimmed) {
    throw new BadRequestException('Assignment instructions are required.');
  }
  if (trimmed.length > ASSIGNMENT_INSTRUCTIONS_MAX_LENGTH) {
    throw new BadRequestException(
      `Assignment instructions must be at most ${ASSIGNMENT_INSTRUCTIONS_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export function normalizeAssignmentDueAt(value: string): Date {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException('Enter a valid deadline date and time.');
  }
  return parsed;
}

export function normalizeAssignmentTimezone(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > ASSIGNMENT_TIMEZONE_MAX_LENGTH) {
    throw new BadRequestException('Select a valid deadline timezone.');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
  } catch {
    throw new BadRequestException('Select a valid IANA deadline timezone.');
  }
  return trimmed;
}

export function normalizeAssignmentIdempotencyKey(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException('Idempotency key cannot be blank.');
  }
  if (trimmed.length > ASSIGNMENT_IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new BadRequestException(
      `Idempotency key must be at most ${ASSIGNMENT_IDEMPOTENCY_KEY_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export class CreateAssignmentDto {
  @IsString()
  @MaxLength(ASSIGNMENT_TITLE_MAX_LENGTH + 40)
  title!: string;

  @IsString()
  @MaxLength(ASSIGNMENT_INSTRUCTIONS_MAX_LENGTH + 100)
  instructions!: string;

  @IsISO8601()
  dueAt!: string;

  @IsString()
  @MaxLength(ASSIGNMENT_TIMEZONE_MAX_LENGTH)
  dueTimezone!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  driveAccountEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(ASSIGNMENT_IDEMPOTENCY_KEY_MAX_LENGTH)
  idempotencyKey?: string;
}

export class SubmitAssignmentLinkDto {
  @IsString()
  @MaxLength(ASSIGNMENT_DRIVE_URL_MAX_LENGTH)
  driveUrl!: string;
}
