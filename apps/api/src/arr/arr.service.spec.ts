import { ArrService } from './arr.service';
import { getJson, sendJson } from '../common/http.util';
import { MediaItem } from '../database/entities/media-item.entity';
import { SettingsService } from '../settings/settings.service';
import { ArrSettings } from '../settings/settings.types';

jest.mock('../common/http.util', () => ({
  getJson: jest.fn(),
  sendJson: jest.fn(),
}));

const mockedGet = getJson as jest.Mock;
const mockedSend = sendJson as jest.Mock;

function service(
  radarr: Partial<ArrSettings> = {},
  sonarr: Partial<ArrSettings> = {},
): ArrService {
  const base: ArrSettings = {
    enabled: true,
    baseUrl: 'http://radarr:7878',
    apiKey: 'key',
    removeOnApproval: false,
    downgradeProfileId: 5,
    downgradeProfileName: 'HD-1080p',
  };
  const settings = {
    get: jest.fn((key: string) =>
      Promise.resolve(
        key === 'radarr'
          ? { ...base, ...radarr }
          : { ...base, baseUrl: 'http://sonarr:8989', ...sonarr },
      ),
    ),
  } as unknown as SettingsService;
  return new ArrService(settings);
}

const movie = {
  type: 'movie',
  title: 'Big Movie',
  externalIds: { tmdb: '123' },
} as MediaItem;

const show = {
  type: 'show',
  title: 'Big Show',
  externalIds: { tvdb: '456' },
} as MediaItem;

beforeEach(() => jest.clearAllMocks());

describe('ArrService.beginDowngrade', () => {
  it('switches a movie to the downgrade profile, re-monitors it, and remembers the old profile', async () => {
    mockedGet.mockResolvedValue([
      { id: 9, title: 'Big Movie', monitored: false, qualityProfileId: 1 },
    ]);
    mockedSend.mockResolvedValue(null);

    const begin = await service().beginDowngrade(movie);

    expect(begin).toMatchObject({
      kind: 'radarr',
      arrId: 9,
      previousProfileId: 1,
    });
    const [method, url, body] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(method).toBe('PUT');
    expect(url).toContain('/api/v3/movie/9');
    expect(body).toMatchObject({ qualityProfileId: 5, monitored: true });
    expect(begin.note).toContain('HD-1080p');
  });

  it('handles series via Sonarr', async () => {
    mockedGet.mockResolvedValue([
      { id: 4, title: 'Big Show', monitored: true, qualityProfileId: 2 },
    ]);
    mockedSend.mockResolvedValue(null);

    const begin = await service().beginDowngrade(show);

    expect(begin).toMatchObject({
      kind: 'sonarr',
      arrId: 4,
      previousProfileId: 2,
    });
    const [, url, body] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(url).toContain('/api/v3/series/4');
    expect(body).toMatchObject({ qualityProfileId: 5, monitored: true });
  });

  it('rejects when no downgrade profile is configured', async () => {
    await expect(
      service({ downgradeProfileId: null }).beginDowngrade(movie),
    ).rejects.toThrow(/not configured/);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('rejects when the integration is disabled', async () => {
    await expect(
      service({}, { enabled: false }).beginDowngrade(show),
    ).rejects.toThrow(/not configured/);
  });

  it('rejects when the movie is not in Radarr', async () => {
    mockedGet.mockResolvedValue([]);
    await expect(service().beginDowngrade(movie)).rejects.toThrow(/not found/);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('rejects when the item has no external id', async () => {
    const noId = { ...movie, externalIds: {} } as MediaItem;
    await expect(service().beginDowngrade(noId)).rejects.toThrow(/TMDB/);
  });

  it('falls back to IMDB id when TMDB id is absent', async () => {
    const imdbOnly = {
      ...movie,
      externalIds: { imdb: 'tt0133093' },
    } as MediaItem;
    mockedGet.mockResolvedValue([
      { id: 12, title: 'Big Movie', monitored: false, qualityProfileId: 3 },
    ]);
    mockedSend.mockResolvedValue(null);

    const begin = await service().beginDowngrade(imdbOnly);
    expect(begin.arrId).toBe(12);
    expect((mockedGet.mock.calls[0] as [string])[0]).toContain(
      'imdbId=tt0133093',
    );
  });
});

describe('ArrService.finishDowngrade', () => {
  const begin = {
    kind: 'radarr' as const,
    arrId: 9,
    previousProfileId: 1,
    note: 'Switched "Big Movie" to profile "HD-1080p" in Radarr',
  };

  it('rescans (waiting for completion) then searches', async () => {
    mockedSend.mockResolvedValue({ id: 77 }); // both command POSTs
    mockedGet.mockResolvedValue({ status: 'completed' }); // command poll

    const note = await service().finishDowngrade(movie, begin);

    const [, rescanUrl, rescanBody] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(rescanUrl).toContain('/api/v3/command');
    expect(rescanBody).toEqual({ name: 'RescanMovie', movieId: 9 });
    expect((mockedGet.mock.calls[0] as [string])[0]).toContain(
      '/api/v3/command/77',
    );
    const [, , searchBody] = mockedSend.mock.calls[1] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(searchBody).toEqual({ name: 'MoviesSearch', movieIds: [9] });
    expect(note).toContain('triggered a search');
  });

  it('uses series commands for Sonarr', async () => {
    mockedSend.mockResolvedValue({ id: 8 });
    mockedGet.mockResolvedValue({ status: 'completed' });

    await service().finishDowngrade(show, {
      ...begin,
      kind: 'sonarr',
      arrId: 4,
    });

    const bodyOf = (i: number) =>
      (mockedSend.mock.calls[i] as [string, string, unknown])[2];
    expect(bodyOf(0)).toEqual({ name: 'RescanSeries', seriesId: 4 });
    expect(bodyOf(1)).toEqual({ name: 'SeriesSearch', seriesId: 4 });
  });

  it('still searches when the rescan command fails', async () => {
    mockedSend.mockResolvedValue({ id: 77 });
    mockedGet.mockResolvedValue({ status: 'failed' });

    await service().finishDowngrade(movie, begin);

    expect((mockedSend.mock.calls[1] as [string, string, unknown])[2]).toEqual({
      name: 'MoviesSearch',
      movieIds: [9],
    });
  });
});

describe('ArrService.revertProfile', () => {
  it('switches the entry back to the previous profile', async () => {
    mockedGet.mockResolvedValue([
      { id: 9, title: 'Big Movie', monitored: true, qualityProfileId: 5 },
    ]);
    mockedSend.mockResolvedValue(null);

    const note = await service().revertProfile(movie, 1);

    const [method, url, body] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(method).toBe('PUT');
    expect(url).toContain('/api/v3/movie/9');
    expect(body).toMatchObject({ qualityProfileId: 1 });
    expect(note).toContain('previous quality profile');
  });

  it('never throws — returns a warning on failure', async () => {
    mockedGet.mockRejectedValue(new Error('Radarr is down'));
    const note = await service().revertProfile(movie, 1);
    expect(note).toContain('WARNING');
    expect(mockedSend).not.toHaveBeenCalled();
  });
});
