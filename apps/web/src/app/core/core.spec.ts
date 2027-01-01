import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ApiKeyService } from './api-key.service';
import { apiErrorInterceptor } from './api-error.interceptor';
import { BytesPipe, TimeAgoPipe } from './pipes';

describe('ApiKeyService & apiErrorInterceptor', () => {
  let http: HttpClient;
  let controller: HttpTestingController;
  let apiKey: ApiKeyService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiErrorInterceptor])),
        provideHttpClientTesting(),
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
      ],
    });
    http = TestBed.inject(HttpClient);
    controller = TestBed.inject(HttpTestingController);
    apiKey = TestBed.inject(ApiKeyService);
  });

  afterEach(() => {
    controller.verify();
    localStorage.clear();
  });

  it('attaches X-Api-Key header on /api/ requests when configured', () => {
    apiKey.setKey('my-secret-key');
    http.get('/api/v1/stats/dashboard').subscribe();

    const req = controller.expectOne('/api/v1/stats/dashboard');
    expect(req.request.headers.get('X-Api-Key')).toBe('my-secret-key');
    req.flush({});
  });

  it('omits X-Api-Key header when no key is stored', () => {
    http.get('/api/v1/stats/dashboard').subscribe();

    const req = controller.expectOne('/api/v1/stats/dashboard');
    expect(req.request.headers.has('X-Api-Key')).toBe(false);
    req.flush({});
  });

  it('flags authRequired when an API call responds with 401', () => {
    expect(apiKey.authRequired()).toBe(false);
    http.get('/api/v1/settings/general').subscribe({ error: () => undefined });

    const req = controller.expectOne('/api/v1/settings/general');
    req.flush({ message: 'Unauthorized' }, { status: 401, statusText: 'Unauthorized' });

    expect(apiKey.authRequired()).toBe(true);
  });
});

describe('BytesPipe & TimeAgoPipe', () => {
  it('formats byte sizes cleanly', () => {
    const pipe = new BytesPipe();
    expect(pipe.transform(0)).toBe('0 B');
    expect(pipe.transform(1024 ** 3)).toBe('1.0 GB');
    expect(pipe.transform(2.5 * 1024 ** 4)).toBe('2.5 TB');
  });

  it('formats relative dates cleanly', () => {
    const pipe = new TimeAgoPipe();
    expect(pipe.transform(null)).toBe('never');
    expect(pipe.transform(new Date())).toBe('today');
    const yesterday = new Date(Date.now() - 86_400_000);
    expect(pipe.transform(yesterday)).toBe('yesterday');
  });
});
