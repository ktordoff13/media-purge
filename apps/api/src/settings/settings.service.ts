import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppSetting } from '../database/entities/app-setting.entity';
import { PathMapping, SETTINGS_DEFAULTS, SettingsKey } from './settings.types';

export type SettingsChangeListener = (key: SettingsKey) => void;

/** Sentinel returned in API GET responses in place of stored secrets. */
export const SECRET_MASK = '••••••••';

export function maskSecret(value: string | null | undefined): string {
  return value ? SECRET_MASK : '';
}

export function unmaskSecret(incoming: string, existing: string): string {
  return incoming === SECRET_MASK ? existing : incoming;
}

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);
  private readonly listeners = new Set<SettingsChangeListener>();

  constructor(
    @InjectRepository(AppSetting)
    private readonly repo: Repository<AppSetting>,
  ) {}

  onChange(listener: SettingsChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async get<K extends SettingsKey>(
    key: K,
  ): Promise<(typeof SETTINGS_DEFAULTS)[K]> {
    const row = await this.repo.findOneBy({ key });
    const defaults = SETTINGS_DEFAULTS[key];
    if (row == null) return defaults;
    // Merge so newly introduced fields pick up defaults for older configs.
    if (Array.isArray(defaults))
      return row.value as (typeof SETTINGS_DEFAULTS)[K];
    return {
      ...defaults,
      ...(row.value as object),
    };
  }

  async set<K extends SettingsKey>(
    key: K,
    value: (typeof SETTINGS_DEFAULTS)[K],
  ): Promise<void> {
    await this.repo.save({ key, value });
    // Values may contain API keys/tokens — log only which section changed.
    this.logger.log(`Settings section '${key}' updated`);
    for (const listener of this.listeners) {
      try {
        listener(key);
      } catch (err) {
        this.logger.warn(
          `Settings change listener failed for '${key}': ${(err as Error).message}`,
        );
      }
    }
  }

  /**
   * Longest-prefix path translation from media-server paths to local paths.
   * Respects path-segment boundaries so '/media' never matches '/media-4k/a.mkv'.
   */
  translatePath(serverPath: string, mappings: PathMapping[]): string {
    let best: { from: string; to: string; len: number } | null = null;
    for (const m of mappings) {
      if (!m.from) continue;
      const from = trimTrailingSlash(m.from);
      const to = trimTrailingSlash(m.to);
      const matches =
        from === '/'
          ? serverPath.startsWith('/')
          : serverPath === from ||
            serverPath.startsWith(from + '/') ||
            serverPath.startsWith(from + '\\');
      if (!matches) continue;
      if (!best || from.length > best.len) {
        best = { from, to, len: from.length };
      }
    }
    if (!best) return serverPath;
    if (best.from === '/') return best.to + serverPath;
    return best.to + serverPath.slice(best.from.length);
  }
}

function trimTrailingSlash(p: string): string {
  if (p.length <= 1) return p;
  return p.replace(/[\\/]+$/, '');
}
