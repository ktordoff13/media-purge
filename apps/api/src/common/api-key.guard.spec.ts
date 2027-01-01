import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiKeyGuard } from './api-key.guard';
import { SettingsService } from '../settings/settings.service';

function makeContext(headerValue?: string): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({
        method: 'GET',
        originalUrl: '/api/v1/recommendations',
        ip: '127.0.0.1',
        header: (name: string) =>
          name.toLowerCase() === 'x-api-key' ? headerValue : undefined,
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('ApiKeyGuard', () => {
  const makeGuard = (configuredKey: string | null, isPublic = false) => {
    const settings = {
      get: jest.fn().mockResolvedValue({ apiKey: configuredKey }),
    } as unknown as SettingsService;
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(isPublic),
    } as unknown as Reflector;
    return new ApiKeyGuard(settings, reflector);
  };

  it('allows requests when no API key is configured', async () => {
    const guard = makeGuard(null);
    await expect(guard.canActivate(makeContext())).resolves.toBe(true);
  });

  it('allows @Public() routes even when an API key is configured', async () => {
    const guard = makeGuard('secret-123', true);
    await expect(guard.canActivate(makeContext())).resolves.toBe(true);
  });

  it('allows requests with matching X-Api-Key', async () => {
    const guard = makeGuard('secret-123');
    await expect(guard.canActivate(makeContext('secret-123'))).resolves.toBe(
      true,
    );
  });

  it('rejects requests with missing or wrong X-Api-Key', async () => {
    const guard = makeGuard('secret-123');
    await expect(guard.canActivate(makeContext())).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(guard.canActivate(makeContext('wrong'))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
