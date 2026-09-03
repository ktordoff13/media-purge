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

describe('ArrService.downgrade (movie)', () => {
  it('switches the profile, re-monitors, and triggers a search', async () => {
    mockedGet.mockResolvedValue([
      { id: 9, title: 'Big Movie', monitored: false, qualityProfileId: 1 },
    ]);
    mockedSend.mockResolvedValue(null);

    const note = await service().downgrade(movie);

    expect(mockedSend).toHaveBeenCalledTimes(2);
    const [method, url, body] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(method).toBe('PUT');
    expect(url).toContain('/api/v3/movie/9');
    expect(body).toMatchObject({ qualityProfileId: 5, monitored: true });
    const [, cmdUrl, cmdBody] = mockedSend.mock.calls[1] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(cmdUrl).toContain('/api/v3/command');
    expect(cmdBody).toEqual({ name: 'MoviesSearch', movieIds: [9] });
    expect(note).toContain('HD-1080p');
  });

  it('rejects when no downgrade profile is configured', async () => {
    await expect(
      service({ downgradeProfileId: null }).downgrade(movie),
    ).rejects.toThrow(/not configured/);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('rejects when the movie is not in Radarr', async () => {
    mockedGet.mockResolvedValue([]);
    await expect(service().downgrade(movie)).rejects.toThrow(/not found/);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('rejects when the item has no TMDB id', async () => {
    const noId = { ...movie, externalIds: {} } as MediaItem;
    await expect(service().downgrade(noId)).rejects.toThrow(/TMDB/);
  });
});

describe('ArrService.downgrade (series)', () => {
  it('switches the profile and triggers a series search', async () => {
    mockedGet.mockResolvedValue([
      { id: 4, title: 'Big Show', monitored: true, qualityProfileId: 2 },
    ]);
    mockedSend.mockResolvedValue(null);

    await service().downgrade(show);

    const [method, url, body] = mockedSend.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(method).toBe('PUT');
    expect(url).toContain('/api/v3/series/4');
    expect(body).toMatchObject({ qualityProfileId: 5, monitored: true });
    const [, , cmdBody] = mockedSend.mock.calls[1] as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(cmdBody).toEqual({ name: 'SeriesSearch', seriesId: 4 });
  });

  it('rejects when the integration is disabled', async () => {
    await expect(
      service({}, { enabled: false }).downgrade(show),
    ).rejects.toThrow(/not configured/);
  });
});
