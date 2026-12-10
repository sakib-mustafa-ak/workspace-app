import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../auth.constants';

/**
 * Body for `POST /auth/change-password`.
 */
export class ChangePasswordDto {
  @ApiProperty({
    maxLength: MAX_PASSWORD_LENGTH,
    description: 'Current account password.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_PASSWORD_LENGTH)
  currentPassword!: string;

  @ApiProperty({
    minLength: MIN_PASSWORD_LENGTH,
    maxLength: MAX_PASSWORD_LENGTH,
    description:
      'New password. Min 12 chars with mixed case, digit and symbol.',
    example: 'Br@nd-new-passphrase-2026',
  })
  @IsString()
  @MinLength(MIN_PASSWORD_LENGTH)
  @MaxLength(MAX_PASSWORD_LENGTH)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must contain at least one lowercase letter, one uppercase letter, one digit and one symbol.',
  })
  newPassword!: string;
}
