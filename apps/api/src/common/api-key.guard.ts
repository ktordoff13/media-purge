import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { SettingsService } from '../settings/settings.service';

export const IS_PUBLIC_KEY = 'isPublic';
/** Marks a route as accessible without the X-Api-Key header (e.g. images used in <img> tags). */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * Optional API-key protection. Off by default (unraid apps are LAN-facing);
 * when a key is set in security settings every request must send it in the
 * X-Api-Key header.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);

  constructor(
    private readonly settings: SettingsService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const { apiKey } = await this.settings.get('security');
    if (!apiKey) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const provided = req.header('x-api-key');
    if (provided && secretsEqual(provided, apiKey)) return true;
    this.logger.warn(
      `Rejected ${req.method} ${req.originalUrl} from ${req.ip}: missing or invalid X-Api-Key`,
    );
    throw new UnauthorizedException('Missing or invalid X-Api-Key header');
  }
}

function secretsEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}
