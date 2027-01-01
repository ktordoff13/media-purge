import { Injectable, computed, inject, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ApiService } from './api.service';
import { PurgeQueueState } from './models';

/**
 * Client mirror of the server-side approval queue. Approvals are enqueued on
 * the API (they keep running if this tab closes); this service polls the
 * queue while it is active and exposes progress as signals for the sidenav.
 */
@Injectable({ providedIn: 'root' })
export class PurgeQueueService {
  private readonly api = inject(ApiService);
  private readonly snack = inject(MatSnackBar);

  readonly active = signal(false);
  readonly total = signal(0);
  readonly done = signal(0);
  readonly failed = signal(0);
  readonly canceling = signal(false);
  readonly canceled = signal(0);
  readonly current = signal<PurgeQueueState['current']>(null);
  /** Rec ids queued or in flight — pages disable those rows' actions. */
  readonly pending = signal<ReadonlySet<number>>(new Set());
  /** Bumped whenever the server finishes an item so list pages reload. */
  readonly completions = signal(0);

  /**
   * Overall progress percentage incorporating per-file progress within the
   * currently moving item. Returns null when indeterminate (e.g. a single
   * large file moving with no file-count increments yet).
   */
  readonly progressPercent = computed<number | null>(() => {
    const total = this.total();
    if (!total) return null;
    const fp = this.current()?.fileProgress;
    if (fp && fp.total > 1) {
      const frac = Math.min(1, fp.done / fp.total);
      return Math.min(100, Math.round(((this.done() + frac) / total) * 100));
    }
    if (this.done() === 0) return null;
    return Math.min(100, Math.round((this.done() / total) * 100));
  });

  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastState: PurgeQueueState | null = null;
  private lastErrorShown: string | null = null;

  constructor() {
    // Pick up a purge already running from another tab or a previous session.
    this.refresh();
  }

  enqueue(ids: number[], action: 'approve' | 'downgrade' = 'approve'): void {
    if (!ids.length) return;
    this.api.purgeEnqueue(ids, action).subscribe({
      next: (s) => this.apply(s),
      error: (err) =>
        this.snack.open(
          (err as { error?: { message?: string } })?.error?.message ?? `Failed to queue ${action}s`,
          'OK',
          { duration: 8000 },
        ),
    });
  }

  /** Drop the queued remainder; the item currently moving finishes. */
  cancel(): void {
    if (this.canceling()) return;
    this.api.purgeCancel().subscribe({
      next: (s) => {
        this.apply(s);
        if (s.active) {
          const dropped = s.canceled ?? 0;
          const tail = dropped
            ? `${dropped} queued item(s) canceled — finishing "${s.current?.title ?? 'current item'}" safely`
            : `No other items queued — finishing "${s.current?.title ?? 'current item'}" safely so files aren't half-moved`;
          this.snack.open(tail, 'OK', { duration: 7000 });
        }
      },
      error: (err) =>
        this.snack.open(
          (err as { error?: { message?: string } })?.error?.message ?? 'Failed to cancel the queue',
          'OK',
          { duration: 8000 },
        ),
    });
  }

  refresh(): void {
    this.api.purgeQueue().subscribe({
      next: (s) => this.apply(s),
      // Keep polling through transient errors while a purge is running.
      error: () => {
        if (this.active()) this.scheduleNext();
      },
    });
  }

  private apply(s: PurgeQueueState): void {
    const prev = this.lastState;
    this.lastState = s;

    const completedMore =
      prev !== null &&
      (s.completedSeq !== undefined && prev.completedSeq !== undefined
        ? s.completedSeq > prev.completedSeq
        : s.done !== prev.done);

    if (completedMore) this.completions.update((n) => n + 1);

    if (!s.lastError) this.lastErrorShown = null;
    let showedError = false;
    if (s.lastError && s.lastError !== this.lastErrorShown) {
      this.lastErrorShown = s.lastError;
      this.snack.open(s.lastError, 'OK', { duration: 8000 });
      showedError = true;
    }
    if (
      !s.active &&
      (prev?.active || completedMore) &&
      !(showedError && s.failed === s.done && !s.canceled)
    ) {
      this.snack.open(this.summary(s), 'OK', { duration: 7000 });
    }

    this.active.set(s.active);
    this.total.set(s.total);
    this.done.set(s.done);
    this.failed.set(s.failed);
    this.canceling.set(!!s.canceling);
    this.canceled.set(s.canceled ?? 0);
    this.current.set(s.current);
    this.pending.set(new Set(s.pendingIds));

    if (s.active) this.scheduleNext();
  }

  private scheduleNext(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), 1500);
  }

  private summary(s: PurgeQueueState): string {
    const approved = s.approved ?? (s.downgraded ? 0 : s.done - s.failed - s.dryRun);
    const downgraded = s.downgraded ?? 0;
    const canceled = s.canceled ?? 0;
    const parts: string[] = [];
    if (s.dryRun) parts.push(`Dry run: simulated ${s.dryRun} item(s)`);
    if (approved) parts.push(`Moved ${approved} item(s) to the recycle bin`);
    if (downgraded) parts.push(`Queued downgrade for ${downgraded} item(s)`);
    if (canceled) parts.push(`${canceled} queued canceled`);
    if (!parts.length && s.failed) parts.push(`${s.failed} item(s) failed`);
    else if (s.failed) parts.push(`${s.failed} failed`);
    return parts.join(' · ') || 'Queue finished';
  }
}
