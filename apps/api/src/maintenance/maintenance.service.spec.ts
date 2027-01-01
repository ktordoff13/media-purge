import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Repository } from 'typeorm';
import { MaintenanceService } from './maintenance.service';
import { MediaSource } from '../database/entities/media-source.entity';
import { SettingsService } from '../settings/settings.service';
import { ActivityService } from '../activity/activity.service';

describe('MaintenanceService filesystem cache purge', () => {
  let work: string;
  let cacheDir: string;
  let activityLog: jest.Mock;

  const makeService = (dryRun: boolean) => {
    const sources = {
      findOneBy: jest.fn().mockResolvedValue({
        id: 1,
        name: 'Home Plex',
        type: 'plex',
        baseUrl: 'http://plex:32400',
        token: 'tok',
      }),
    } as unknown as Repository<MediaSource>;
    const settings = {
      get: jest.fn((key: string) =>
        Promise.resolve(
          key === 'maintenance' ? { appdataPaths: { '1': work } } : { dryRun },
        ),
      ),
    } as unknown as SettingsService;
    activityLog = jest.fn().mockResolvedValue({});
    const activity = { log: activityLog } as unknown as ActivityService;
    return new MaintenanceService(sources, settings, activity);
  };

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'mp-maint-'));
    cacheDir = join(work, 'Cache', 'PhotoTranscoder');
    mkdirSync(join(cacheDir, 'ab'), { recursive: true });
    writeFileSync(join(cacheDir, 'ab', 'thumb.jpg'), 'x'.repeat(2048));
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it('reports size and touches nothing in dry-run mode', async () => {
    const svc = makeService(true);
    const res = await svc.run(1, 'photo-transcoder-cache');
    expect(res.dryRun).toBe(true);
    expect(res.bytesFreed).toBe(0);
    expect(existsSync(join(cacheDir, 'ab', 'thumb.jpg'))).toBe(true);
    expect(activityLog).toHaveBeenCalledWith(
      'maintenance.cache-purged',
      expect.stringContaining('[DRY RUN]'),
      expect.anything(),
      0,
      true,
    );
  });

  it('deletes cache contents while preserving the cache directory in live mode', async () => {
    const svc = makeService(false);
    const res = await svc.run(1, 'photo-transcoder-cache');
    expect(res.dryRun).toBe(false);
    expect(res.bytesFreed).toBe(2048);
    expect(existsSync(cacheDir)).toBe(true);
    expect(existsSync(join(cacheDir, 'ab', 'thumb.jpg'))).toBe(false);
    expect(activityLog).toHaveBeenCalledWith(
      'maintenance.cache-purged',
      expect.stringContaining('Purged PhotoTranscoder cache'),
      expect.anything(),
      2048,
    );
  });
});
