import { Body, Controller, Get, Inject, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { CurrentUser as User } from '../auth/interfaces/current-user.interface';
import {
  FocusRevisionDto,
  NextPhaseFocusDto,
  StartFocusDto,
  UpdateFocusPreferencesDto,
} from './focus-timer.dto';
import { FocusTimerService } from './focus-timer.service';

@Controller({ path: 'plugins/focus', version: '1' })
export class FocusTimerController {
  constructor(
    @Inject(FocusTimerService) private readonly focus: FocusTimerService,
  ) {}

  @Get('current')
  current(@CurrentUser() user: User) {
    return this.focus.current(user.id);
  }

  @Put('preferences')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  updatePreferences(
    @CurrentUser() user: User,
    @Body() body: UpdateFocusPreferencesDto,
  ) {
    return this.focus.updatePreferences(user.id, body);
  }

  @Post('start')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  start(@CurrentUser() user: User, @Body() body: StartFocusDto) {
    return this.focus.start(user.id, body);
  }

  @Post('pause')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  pause(@CurrentUser() user: User, @Body() body?: FocusRevisionDto) {
    return this.focus.pause(user.id, body);
  }

  @Post('resume')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  resume(@CurrentUser() user: User, @Body() body?: FocusRevisionDto) {
    return this.focus.resume(user.id, body);
  }

  @Post('next-phase')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  nextPhase(@CurrentUser() user: User, @Body() body?: NextPhaseFocusDto) {
    return this.focus.nextPhase(user.id, body);
  }

  @Post('stop')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  stop(@CurrentUser() user: User, @Body() body?: FocusRevisionDto) {
    return this.focus.stop(user.id, body);
  }
}
