import { BadRequestException } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export const CLASSWORK_TOPIC_MAX_LENGTH = 160;
export const CLASSWORK_INSTRUCTIONS_MAX_LENGTH = 5000;
export const CLASSWORK_RESOURCE_URL_MAX_LENGTH = 2048;
export const CLASSWORK_IDEMPOTENCY_KEY_MAX_LENGTH = 128;

export function normalizeClassworkTopic(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException('Topic is required.');
  }
  if (trimmed.length > CLASSWORK_TOPIC_MAX_LENGTH) {
    throw new BadRequestException(
      `Topic must be at most ${CLASSWORK_TOPIC_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export function normalizeClassworkInstructions(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n');
  const trimmed = normalized.trim();
  if (!trimmed) {
    throw new BadRequestException('Instructions are required.');
  }
  if (trimmed.length > CLASSWORK_INSTRUCTIONS_MAX_LENGTH) {
    throw new BadRequestException(
      `Instructions must be at most ${CLASSWORK_INSTRUCTIONS_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export function normalizeClassworkResourceUrl(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > CLASSWORK_RESOURCE_URL_MAX_LENGTH) {
    throw new BadRequestException(
      `Resource link must be at most ${CLASSWORK_RESOURCE_URL_MAX_LENGTH} characters.`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(
      'Enter a valid HTTP or HTTPS resource URL (for example, https://example.com).',
    );
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname
  ) {
    throw new BadRequestException(
      'Resource link must use an http:// or https:// URL.',
    );
  }
  return parsed.toString();
}

export function normalizeClassworkIdempotencyKey(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (!trimmed) {
    throw new BadRequestException('Idempotency key cannot be blank.');
  }
  if (trimmed.length > CLASSWORK_IDEMPOTENCY_KEY_MAX_LENGTH) {
    throw new BadRequestException(
      `Idempotency key must be at most ${CLASSWORK_IDEMPOTENCY_KEY_MAX_LENGTH} characters.`,
    );
  }
  return trimmed;
}

export class CreateClassworkDto {
  @IsString()
  @MaxLength(CLASSWORK_TOPIC_MAX_LENGTH + 40)
  topic!: string;

  @IsString()
  @MaxLength(CLASSWORK_INSTRUCTIONS_MAX_LENGTH + 100)
  instructions!: string;

  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_RESOURCE_URL_MAX_LENGTH)
  resourceUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_IDEMPOTENCY_KEY_MAX_LENGTH)
  idempotencyKey?: string;
}

export class UpdateClassworkDto {
  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_TOPIC_MAX_LENGTH + 40)
  topic?: string;

  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_INSTRUCTIONS_MAX_LENGTH + 100)
  instructions?: string;

  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_RESOURCE_URL_MAX_LENGTH)
  resourceUrl?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(CLASSWORK_IDEMPOTENCY_KEY_MAX_LENGTH)
  idempotencyKey?: string;
}
