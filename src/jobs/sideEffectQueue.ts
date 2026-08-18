import crypto from 'crypto';
import { config } from '../config';
import { db } from '../db/store';
import { submissionsRepository } from '../repositories/submissions.repository';
import { widgetsRepository } from '../repositories/widgets.repository';
import { JobRecord } from '../types/models';
import { deliverSideEffect } from './notifier';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Background job runner for the confirmation email / webhook.
 *
 * The submission response never waits on this: enqueue() returns immediately and
 * the work happens off the request path, with retries and a persisted alert when
 * every attempt is exhausted. Delivery is keyed by submission id, so replaying a
 * job cannot double-send.
 */
class SideEffectQueue {
  private inflight = new Set<string>();
  private pendingRuns: Promise<void>[] = [];

  enqueue(submissionId: string): JobRecord {
    const now = new Date().toISOString();
    const job: JobRecord = {
      id: `job_${crypto.randomBytes(6).toString('hex')}`,
      type: 'side_effect',
      submissionId,
      attempts: 0,
      status: 'queued',
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    db.upsertJob(job);

    // Kick off asynchronously; failures here must never surface to the visitor.
    const run = this.run(job).catch((err) => {
      console.error('[jobs] runner crashed:', (err as Error).message);
    });
    this.pendingRuns.push(run);

    return job;
  }

  /** Test/demo helper: await every job started so far. */
  async drain(): Promise<void> {
    while (this.pendingRuns.length > 0) {
      const batch = this.pendingRuns;
      this.pendingRuns = [];
      await Promise.all(batch);
    }
  }

  private async run(job: JobRecord): Promise<void> {
    if (this.inflight.has(job.submissionId)) return;
    this.inflight.add(job.submissionId);

    try {
      for (let attempt = 1; attempt <= config.sideEffect.maxAttempts; attempt += 1) {
        const submission = submissionsRepository.findById(job.submissionId);
        if (!submission) return;

        // Idempotency: a replayed job for an already-delivered submission stops here.
        if (submission.sideEffect.status === 'delivered') return;

        const widget = widgetsRepository.findPublicById(submission.widgetId);
        if (!widget) return;

        job.attempts = attempt;
        job.status = 'running';
        job.updatedAt = new Date().toISOString();
        db.upsertJob(job);

        try {
          await deliverSideEffect(submission, widget);

          submissionsRepository.update({
            ...submission,
            sideEffect: { status: 'delivered', attempts: attempt, lastError: null },
          });
          job.status = 'delivered';
          job.lastError = null;
          job.updatedAt = new Date().toISOString();
          db.upsertJob(job);
          return;
        } catch (err) {
          const message = (err as Error).message;
          job.lastError = message;
          job.updatedAt = new Date().toISOString();
          db.upsertJob(job);

          submissionsRepository.update({
            ...submission,
            sideEffect: { status: 'pending', attempts: attempt, lastError: message },
          });

          if (attempt < config.sideEffect.maxAttempts) {
            await sleep(config.sideEffect.retryDelayMs * attempt);
          }
        }
      }

      this.markFailed(job);
    } finally {
      this.inflight.delete(job.submissionId);
    }
  }

  private markFailed(job: JobRecord): void {
    job.status = 'failed';
    job.updatedAt = new Date().toISOString();
    db.upsertJob(job);

    const submission = submissionsRepository.findById(job.submissionId);
    if (submission) {
      submissionsRepository.update({
        ...submission,
        sideEffect: {
          status: 'failed',
          attempts: job.attempts,
          lastError: job.lastError,
        },
      });
    }

    // Failure alert: the operator finds out, the visitor never does.
    db.insertAlert({
      id: `alert_${crypto.randomBytes(6).toString('hex')}`,
      level: 'error',
      message: `Side effect failed after ${job.attempts} attempts`,
      context: { jobId: job.id, submissionId: job.submissionId, lastError: job.lastError },
      createdAt: new Date().toISOString(),
    });
    console.error(
      `[alert] side effect permanently failed for submission ${job.submissionId}: ${job.lastError}`
    );
  }
}

export const sideEffectQueue = new SideEffectQueue();
