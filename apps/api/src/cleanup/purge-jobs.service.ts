import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { PurgeJob } from '../database/entities/purge-job.entity';
import {
  Recommendation,
  RecommendationStatus,
} from '../database/entities/recommendation.entity';
import { CleanupService } from './cleanup.service';

export interface PurgeQueueState {
  /** True while jobs are queued or being processed. */
  active: boolean;
  /** Size of the current batch (resets when the queue drains). */
  total: number;
  done: number;
  /** Monotonically increasing count of finished jobs; never resets across batches. */
  completedSeq: number;
  failed: number;
  dryRun: number;
  approved: number;
  downgraded: number;
  /** True after cancel() was called while an item is still mid-move. */
  canceling: boolean;
  /** Number of queued jobs dropped by cancel() in the current batch. */
  canceled: number;
  current: {
    recommendationId: number;
    title: string;
    action: 'approve' | 'downgrade';
    /** Per-file progress within this item, when it has more than one file. */
    fileProgress: { done: number; total: number } | null;
  } | null;
  /** Recommendation ids queued or in flight — the UI disables those rows. */
  pendingIds: number[];
  /** Message of the most recent failure in this batch, if any. */
  lastError: string | null;
}

/**
 * Server-side approval queue. Jobs are persisted so a purge batch survives
 * closed browser tabs and container restarts; they are processed strictly
 * one at a time because each may be a minutes-long file move.
 */
@Injectable()
export class PurgeJobsService implements OnModuleInit {
  private readonly logger = new Logger(PurgeJobsService.name);

  // Batch counters for progress display. A "batch" starts when jobs are
  // enqueued on an idle queue and ends when the queue drains.
  private total = 0;
  private done = 0;
  private completedSeq = 0;
  private failed = 0;
  private dryRun = 0;
  private approved = 0;
  private downgraded = 0;
  private canceling = false;
  private canceled = 0;
  private lastError: string | null = null;
  private current: PurgeQueueState['current'] = null;
  private draining = false;

  constructor(
    @InjectRepository(PurgeJob)
    private readonly jobs: Repository<PurgeJob>,
    @InjectRepository(Recommendation)
    private readonly recs: Repository<Recommendation>,
    private readonly cleanup: CleanupService,
  ) {}

  /** Resume work interrupted by a restart. */
  async onModuleInit(): Promise<void> {
    this.completedSeq = await this.jobs.countBy({
      status: In(['done', 'failed']),
    });
    const interrupted = await this.jobs.update(
      { status: 'processing' },
      { status: 'queued' },
    );
    const pending = await this.jobs.countBy({ status: 'queued' });
    if (pending > 0) {
      this.logger.log(
        `Resuming purge queue: ${pending} job(s) pending` +
          (interrupted.affected
            ? ` (${interrupted.affected} interrupted)`
            : ''),
      );
      this.total = pending;
      void this.drain();
    }
  }

  async enqueue(
    recommendationIds: number[],
    action: 'approve' | 'downgrade' = 'approve',
  ): Promise<PurgeQueueState> {
    const pending = await this.jobs.find({
      where: { status: In(['queued', 'processing']) },
    });
    const pendingRecIds = new Set(pending.map((j) => j.recommendationId));
    const freshIds = [...new Set(recommendationIds)].filter(
      (id) => !pendingRecIds.has(id),
    );

    if (freshIds.length) {
      // Downgrades may also be retried while pending ('downgrading').
      const statuses: RecommendationStatus[] =
        action === 'downgrade' ? ['open', 'downgrading'] : ['open'];
      const recs = await this.recs.find({
        where: { id: In(freshIds), status: In(statuses) },
        relations: { mediaItem: true },
      });
      if (recs.length) {
        await this.jobs.save(
          recs.map((r) =>
            this.jobs.create({
              recommendationId: r.id,
              title: r.mediaItem.title,
              action,
            }),
          ),
        );
        this.logger.log(
          `Enqueued ${recs.length} ${action}(s): ${recs.map((r) => `"${r.mediaItem.title}"`).join(', ')}`,
        );
        if (this.draining) {
          this.total += recs.length;
          this.canceling = false;
        } else {
          this.total = recs.length;
          this.done = 0;
          this.failed = 0;
          this.dryRun = 0;
          this.approved = 0;
          this.downgraded = 0;
          this.canceling = false;
          this.canceled = 0;
          this.lastError = null;
          void this.drain();
        }
      }
    }
    return this.state();
  }

  /**
   * Drop all still-queued jobs. The job currently moving files (if any)
   * cannot be aborted safely mid-move and is left to finish.
   */
  async cancel(): Promise<PurgeQueueState> {
    const res = await this.jobs.update(
      { status: 'queued' },
      {
        status: 'canceled',
        message: 'Canceled by user',
        finishedAt: new Date(),
      },
    );
    const dropped = res.affected ?? 0;
    if (dropped) {
      this.canceled += dropped;
      // Shrink the batch so the progress bar completes at the right place.
      this.total = Math.max(
        this.done + (this.current ? 1 : 0),
        this.total - dropped,
      );
      this.logger.log(`Purge queue canceled: ${dropped} job(s) dropped`);
    }
    if (this.draining || this.current) {
      this.canceling = true;
    }
    return this.state();
  }

  async state(): Promise<PurgeQueueState> {
    const pending = await this.jobs.find({
      where: { status: In(['queued', 'processing']) },
      order: { id: 'ASC' },
    });
    const active = this.draining || pending.length > 0;
    return {
      active,
      total: this.total,
      done: this.done,
      completedSeq: this.completedSeq,
      failed: this.failed,
      dryRun: this.dryRun,
      approved: this.approved,
      downgraded: this.downgraded,
      canceling: active && this.canceling,
      canceled: this.canceled,
      current: this.current,
      pendingIds: pending.map((j) => j.recommendationId),
      lastError: this.lastError,
    };
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const job = await this.jobs.findOne({
          where: { status: 'queued' },
          order: { id: 'ASC' },
        });
        if (!job) break;
        this.current = {
          recommendationId: job.recommendationId,
          title: job.title,
          action: job.action,
          fileProgress: null,
        };
        await this.jobs.update(job.id, { status: 'processing' });
        this.logger.log(
          `Purge job ${job.id}: ${job.action === 'downgrade' ? 'downgrading' : 'approving'} "${job.title}" (recommendation ${job.recommendationId})`,
        );
        const started = Date.now();
        try {
          const onFileProgress = (done: number, total: number) => {
            if (this.current) this.current.fileProgress = { done, total };
          };
          const res =
            job.action === 'downgrade'
              ? await this.cleanup.downgrade(
                  job.recommendationId,
                  onFileProgress,
                )
              : await this.cleanup.approve(
                  job.recommendationId,
                  onFileProgress,
                );
          if (res.dryRun) this.dryRun++;
          else if (job.action === 'downgrade') this.downgraded++;
          else this.approved++;
          this.logger.log(
            `Purge job ${job.id}: done in ${Math.round((Date.now() - started) / 1000)}s — ${res.message}`,
          );
          await this.jobs.update(job.id, {
            status: 'done',
            message: res.message,
            dryRun: res.dryRun,
            finishedAt: new Date(),
          });
        } catch (err) {
          const message = (err as Error).message;
          this.failed++;
          this.lastError = `"${job.title}": ${message}`;
          this.logger.warn(`Purge job for "${job.title}" failed: ${message}`);
          await this.jobs.update(job.id, {
            status: 'failed',
            message,
            finishedAt: new Date(),
          });
        }
        this.done++;
        this.completedSeq++;
      }
      this.logger.log(
        `Purge queue drained: ${this.done - this.failed} done, ${this.failed} failed`,
      );
    } finally {
      this.current = null;
      this.draining = false;
      this.canceling = false;
    }
  }
}
