import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ApiKeyService } from './api-key.service';
import { apiErrorInterceptor } from './api-error.interceptor';
import { PurgeQueueService } from './purge-queue.service';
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

describe('PurgeQueueService canceling & fractional file progress', () => {
  let controller: HttpTestingController;
  let queue: PurgeQueueService;
  let snackOpen: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    snackOpen = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MatSnackBar, useValue: { open: snackOpen } },
      ],
    });
    controller = TestBed.inject(HttpTestingController);
    queue = TestBed.inject(PurgeQueueService);
    // Initial constructor poll
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: false,
      total: 0,
      done: 0,
      completedSeq: 0,
      failed: 0,
      dryRun: 0,
      canceling: false,
      canceled: 0,
      current: null,
      pendingIds: [],
      lastError: null,
    });
  });

  afterEach(() => {
    controller.verify();
  });

  it('incorporates per-file progress and tracks canceling state cleanly', () => {
    queue.enqueue([1, 2, 3]);
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: true,
      total: 3,
      done: 0,
      failed: 0,
      dryRun: 0,
      canceling: false,
      canceled: 0,
      current: {
        recommendationId: 1,
        title: 'The Gilded Age',
        action: 'approve',
        fileProgress: null,
      },
      pendingIds: [1, 2, 3],
      lastError: null,
    });
    // Single-file / not-yet-incremented progress is indeterminate (null)
    expect(queue.progressPercent()).toBeNull();
    expect(queue.canceling()).toBe(false);

    queue.cancel();
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: true,
      total: 1,
      done: 0,
      failed: 0,
      dryRun: 0,
      canceling: true,
      canceled: 2,
      current: {
        recommendationId: 1,
        title: 'The Gilded Age',
        action: 'approve',
        fileProgress: { done: 12, total: 21 },
      },
      pendingIds: [1],
      lastError: null,
    });
    expect(queue.canceling()).toBe(true);
    expect(queue.canceled()).toBe(2);
    expect(queue.progressPercent()).toBe(57);
  });

  it('reloads list and notifies on consecutive instant single-item moves', () => {
    expect(queue.completions()).toBe(0);

    // First instant move completes before the POST /queue response returns.
    queue.enqueue([10]);
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: false,
      total: 1,
      done: 1,
      completedSeq: 1,
      failed: 0,
      dryRun: 0,
      approved: 1,
      canceling: false,
      canceled: 0,
      current: null,
      pendingIds: [],
      lastError: null,
    });
    expect(queue.completions()).toBe(1);
    expect(snackOpen).toHaveBeenLastCalledWith(
      'Moved 1 item(s) to the recycle bin',
      'OK',
      expect.any(Object),
    );

    // Second instant move also returns active: false, done: 1, but completedSeq: 2.
    queue.enqueue([11]);
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: false,
      total: 1,
      done: 1,
      completedSeq: 2,
      failed: 0,
      dryRun: 0,
      approved: 1,
      canceling: false,
      canceled: 0,
      current: null,
      pendingIds: [],
      lastError: null,
    });
    expect(queue.completions()).toBe(2);
    expect(snackOpen).toHaveBeenCalledTimes(2);
  });

  it('preserves the specific error message on an instant single-item failure', () => {
    queue.enqueue([12]);
    controller.expectOne('/api/v1/recommendations/queue').flush({
      active: false,
      total: 1,
      done: 1,
      completedSeq: 1,
      failed: 1,
      dryRun: 0,
      approved: 0,
      canceling: false,
      canceled: 0,
      current: null,
      pendingIds: [],
      lastError: '"Shameless (US)": None of the item\'s files are reachable',
    });
    expect(queue.completions()).toBe(1);
    expect(snackOpen).toHaveBeenCalledTimes(1);
    expect(snackOpen).toHaveBeenLastCalledWith(
      '"Shameless (US)": None of the item\'s files are reachable',
      'OK',
      expect.any(Object),
    );
  });
});
