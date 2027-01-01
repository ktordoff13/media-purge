import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { JellyfinProvider } from './jellyfin.provider';
import { MediaSource } from '../../database/entities/media-source.entity';
import { RemoteMediaItem } from '../media-server-provider.interface';

/**
 * Cross-user watch state: Jellyfin only reports watch data for the user a
 * request is made as, so the provider queries every enabled user and merges.
 * These tests run the real provider against a mock server with two users
 * whose watch state differs, including Jellyfin's Played-with-PlayCount-0
 * quirk (hand-marked watched, Trakt-style sync, state migrated from Emby).
 */
describe('JellyfinProvider cross-user watch stats', () => {
  const GB = 1024 ** 3;
  let server: Server;
  let source: MediaSource;

  const users = [
    { Id: 'u1', Name: 'owner', Policy: { IsDisabled: false } },
    { Id: 'u2', Name: 'housemate', Policy: { IsDisabled: false } },
    { Id: 'u3', Name: 'ex-flatmate', Policy: { IsDisabled: true } },
  ];

  const movie = (
    id: string,
    name: string,
    userData: Record<string, unknown>,
  ) => ({
    Id: id,
    Name: name,
    ProductionYear: 2015,
    DateCreated: '2023-01-01T00:00:00Z',
    ProviderIds: { Tmdb: id },
    MediaSources: [
      {
        Path: `/media/${id}.mkv`,
        Size: 20 * GB,
        MediaStreams: [{ Type: 'Video', Height: 2160 }],
      },
    ],
    UserData: userData,
  });

  /** Per-user movie listings; only the housemate has watched anything. */
  const movies: Record<string, ReturnType<typeof movie>[]> = {
    u1: [
      movie('A', 'Nobody Watched', { PlayCount: 0, Played: false }),
      movie('B', 'Played Twice By Housemate', { PlayCount: 0, Played: false }),
      movie('C', 'Marked Watched By Housemate', {
        PlayCount: 0,
        Played: false,
      }),
    ],
    u2: [
      movie('A', 'Nobody Watched', { PlayCount: 0, Played: false }),
      movie('B', 'Played Twice By Housemate', {
        PlayCount: 2,
        Played: true,
        LastPlayedDate: '2026-01-05T00:00:00Z',
      }),
      movie('C', 'Marked Watched By Housemate', { PlayCount: 0, Played: true }),
    ],
    // disabled user must never be queried; if it were, this would inflate B
    u3: [
      movie('B', 'Played Twice By Housemate', { PlayCount: 99, Played: true }),
    ],
  };

  const series = [
    { Id: 'S0', Name: 'Shared Show', RecursiveItemCount: 1 },
    { Id: 'S1', Name: 'Housemate Only Show', RecursiveItemCount: 2 },
  ].map((s) => ({
    ...s,
    Status: 'Ended',
    ProviderIds: { Tvdb: s.Id },
    DateCreated: '2023-01-01T00:00:00Z',
  }));

  const episodes = [
    { Id: 'S0E1', SeriesId: 'S0' },
    { Id: 'S1E1', SeriesId: 'S1' },
    { Id: 'S1E2', SeriesId: 'S1' },
  ].map((e) => ({
    ...e,
    Name: e.Id,
    DateCreated: '2023-01-01T00:00:00Z',
    MediaSources: [
      {
        Path: `/media/${e.Id}.mkv`,
        Size: 2 * GB,
        MediaStreams: [{ Type: 'Video', Height: 1080 }],
      },
    ],
  }));

  /** The housemate marked both episodes watched, but PlayCount stayed 0. */
  const episodeUserData: Record<string, Record<string, unknown>> = {
    u1: {},
    u2: {
      S1E1: { PlayCount: 0, Played: true },
      S1E2: { PlayCount: 0, Played: true },
    },
  };

  const queried: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? '', 'http://x');
      const send = (o: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(o));
      };
      if (req.headers.authorization !== 'MediaBrowser Token="t"') {
        res.statusCode = 401;
        return send({ error: 'missing or invalid Authorization header' });
      }
      if (u.pathname === '/System/Info')
        return send({ ServerName: 'Mock', Version: '10.10.0' });
      if (u.pathname === '/Library/MediaFolders')
        return send({
          Items: [
            { Id: 'lib1', Name: 'Movies', CollectionType: 'movies' },
            { Id: 'lib2', Name: 'Shows', CollectionType: 'tvshows' },
          ],
        });
      if (u.pathname === '/Users') return send(users);
      if (u.pathname === '/Items') {
        const uid = u.searchParams.get('userId');
        const type = u.searchParams.get('IncludeItemTypes');
        if (uid) queried.push(uid);
        const start = Number(u.searchParams.get('StartIndex') ?? 0);
        let items: unknown[] = [];
        if (type === 'Movie') items = movies[uid ?? ''] ?? [];
        // u1's library access is restricted to the first show only.
        if (type === 'Series')
          items = uid === 'u1' ? series.slice(0, 1) : series;
        if (type === 'Episode')
          items = episodes.map((e) => ({
            ...e,
            UserData: uid
              ? (episodeUserData[uid]?.[e.Id] ?? {
                  PlayCount: 0,
                  Played: false,
                })
              : undefined,
          }));
        if (start > 0) items = [];
        return send({ Items: items, TotalRecordCount: items.length });
      }
      res.statusCode = 404;
      send({});
    });
    await new Promise<void>((r) => server.listen(0, r));
    source = {
      id: 1,
      name: 'Mock',
      type: 'jellyfin',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      token: 't',
    } as MediaSource;
  });

  afterAll(() => server.close());

  const provider = new JellyfinProvider();
  const byId = (items: RemoteMediaItem[], id: string) =>
    items.find((i) => i.providerItemId === id)!;

  describe('movies', () => {
    let items: RemoteMediaItem[];
    beforeAll(async () => {
      queried.length = 0;
      items = await provider.fetchItems(source, {
        id: 'lib1',
        name: 'Movies',
        mediaType: 'movie',
      });
    });

    it('counts another user’s plays, not just the token owner’s', () => {
      const b = byId(items, 'B');
      expect(b.playCount).toBe(2);
      expect(b.lastPlayedAt?.toISOString().slice(0, 10)).toBe('2026-01-05');
    });

    it('treats "marked watched" as watched even when PlayCount is 0', () => {
      // The regression this guards: playCount 0 makes the never-watched rule
      // fire on something a user explicitly marked as seen.
      expect(byId(items, 'C').playCount).toBeGreaterThan(0);
    });

    it('still reports genuinely unwatched items as never played', () => {
      expect(byId(items, 'A').playCount).toBe(0);
      expect(byId(items, 'A').lastPlayedAt).toBeNull();
    });

    it('skips disabled users', () => {
      expect(queried).not.toContain('u3');
      expect(new Set(queried)).toEqual(new Set(['u1', 'u2']));
    });
  });

  describe('shows', () => {
    let items: RemoteMediaItem[];
    beforeAll(async () => {
      items = await provider.fetchItems(source, {
        id: 'lib2',
        name: 'Shows',
        mediaType: 'show',
      });
    });

    it('scans series only a non-first user can see', () => {
      // u1's access is restricted to "Shared Show"; stopping at the first
      // user with any result would hide the other series entirely.
      expect(items.map((i) => i.providerItemId).sort()).toEqual(['S0', 'S1']);
    });

    it('unions watched episodes across users', () => {
      expect(byId(items, 'S1').watchedEpisodeCount).toBe(2);
      expect(byId(items, 'S0').watchedEpisodeCount).toBe(0);
    });

    it('counts hand-marked episodes toward the series play count', () => {
      expect(byId(items, 'S1').playCount).toBeGreaterThan(0);
      expect(byId(items, 'S0').playCount).toBe(0);
    });
  });

  describe('image authentication', () => {
    it('passes the Jellyfin token via Authorization header instead of URL query params', () => {
      const url = provider.imageUrl(
        source,
        'Items/A/Images/Primary?maxWidth=400',
      );
      expect(url).not.toContain('api_key=');
      expect(url).not.toContain('t=');
      expect(provider.imageHeaders(source)).toEqual({
        Authorization: 'MediaBrowser Token="t"',
      });
    });
  });
});
