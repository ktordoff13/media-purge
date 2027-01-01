import {
  maskSecret,
  SECRET_MASK,
  SettingsService,
  unmaskSecret,
} from './settings.service';

describe('SettingsService.translatePath', () => {
  const service = new SettingsService(null as never);

  it('translates by longest matching prefix', () => {
    const mappings = [
      { from: '/data', to: '/mnt/user' },
      { from: '/data/media', to: '/media' },
    ];
    expect(service.translatePath('/data/media/movies/a.mkv', mappings)).toBe(
      '/media/movies/a.mkv',
    );
    expect(service.translatePath('/data/other/b.mkv', mappings)).toBe(
      '/mnt/user/other/b.mkv',
    );
  });

  it('enforces path-segment boundaries so sibling prefixes are not corrupted', () => {
    const mappings = [{ from: '/media', to: '/mnt/media' }];
    expect(service.translatePath('/media/movies/a.mkv', mappings)).toBe(
      '/mnt/media/movies/a.mkv',
    );
    expect(service.translatePath('/media-4k/movies/a.mkv', mappings)).toBe(
      '/media-4k/movies/a.mkv',
    );
  });

  it('handles trailing slashes consistently', () => {
    const mappings = [{ from: '/data/media/', to: '/media/' }];
    expect(service.translatePath('/data/media/movies/a.mkv', mappings)).toBe(
      '/media/movies/a.mkv',
    );
  });

  it('returns the path unchanged when nothing matches', () => {
    expect(
      service.translatePath('/somewhere/c.mkv', [
        { from: '/data', to: '/media' },
      ]),
    ).toBe('/somewhere/c.mkv');
  });

  it('handles empty mappings', () => {
    expect(service.translatePath('/x/y.mkv', [])).toBe('/x/y.mkv');
  });
});

describe('secret masking helpers', () => {
  it('masks non-empty secrets and preserves existing value on sentinel', () => {
    expect(maskSecret('super-secret')).toBe(SECRET_MASK);
    expect(maskSecret('')).toBe('');
    expect(maskSecret(null)).toBe('');
    expect(unmaskSecret(SECRET_MASK, 'existing')).toBe('existing');
    expect(unmaskSecret('new-key', 'existing')).toBe('new-key');
    expect(unmaskSecret('', 'existing')).toBe('');
  });
});
