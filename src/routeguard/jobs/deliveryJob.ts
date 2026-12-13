/**
 * Bull producer/worker for RouteGuard alert delivery (D-1, option A).
 *
 * A SECOND job type on the existing Bull/Redis infrastructure, separate from
 * the legacy `notifications` job which reads the `alerts` table. This one
 * drains the database-backed queue in `routeguard_trip_alert_deliveries`.
 *
 * WHY THE DATABASE IS THE QUEUE OF RECORD
 * The durable unit of work is a committed delivery row, not a Bull job.
 * Bull is the transport that wakes the worker; the row is what survives a
 * crash. If Redis is flushed mid-flight the rows remain `queued` and a later
 * pass drains them, so no alert is lost. This is why the worker always
 * re-reads from MySQL rather than trusting the job payload.
 *
 * Idempotency: claiming is a conditional UPDATE on `state='queued'`, so a
 * duplicated Bull job produces no duplicate send — the second claim finds
 * nothing to take.
 */
import Bull from 'bull';
import { deliveryService, type DeliveryRunResult } from '../services/deliveryService.js';

export const ROUTEGUARD_DELIVERY_QUEUE = 'routeguard-delivery';

export interface DeliveryJobData {
  /** Purely a wake-up hint. The worker drains the database; it does not
   *  trust this value for what to send. */
  requestedAt: string;
  limit?: number;
}

export class DeliveryJob {
  private queue: Bull.Queue<DeliveryJobData> | null = null;
  private processing = false;
  private interval: ReturnType<typeof setInterval> | null = null;

  /** Build the queue and register its processor. Safe to call twice. */
  async initialize(): Promise<void> {
    if (this.queue) return;

    const redisOpts = process.env.REDIS_URL || {
      redis: {
        host: process.env.REDIS_HOST || 'localhost',
        port: parseInt(process.env.REDIS_PORT || '6379'),
        password: process.env.REDIS_PASSWORD || undefined,
        tls:
          process.env.REDIS_TLS === 'true' ||
          (process.env.REDIS_HOST && process.env.REDIS_HOST.includes('upstash.io'))
            ? { rejectUnauthorized: false }
            : undefined,
      },
    };

    const defaultJobOptions = {
      attempts: 3,
      backoff: { type: 'exponential' as const, delay: 2000 },
      removeOnComplete: 100,
      removeOnFail: 50,
    };

    this.queue =
      typeof redisOpts === 'string'
        ? new Bull<DeliveryJobData>(ROUTEGUARD_DELIVERY_QUEUE, redisOpts, { defaultJobOptions })
        : new Bull<DeliveryJobData>(ROUTEGUARD_DELIVERY_QUEUE, {
            ...(redisOpts as object),
            defaultJobOptions,
          });

    this.queue.on('error', () => {
      // Connection noise must not crash the process.
    });

    this.queue.process(async (job) => {
      return this.drain(job.data?.limit ?? 20);
    });

    this.queue.on('failed', (_job, err) => {
      console.error('[delivery] job failed:', err?.message ?? 'unknown');
    });

    // Reconciliation on boot: any row left `queued` by a previous process is
    // picked up immediately rather than waiting for the next tick.
    const pending = await deliveryService.countPending();
    if (pending > 0) {
      console.log(`[delivery] reconciliation: ${pending} queued delivery row(s) found on startup`);
      await this.enqueue(200);
    }
  }

  /** Enqueue a drain. Used by the repeatable tick and by the monitor job. */
  async enqueue(limit = 20): Promise<void> {
    if (!this.queue) return;
    await this.queue.add(
      { requestedAt: new Date().toISOString(), limit },
      // A single job id collapses bursts into one pending drain.
      { jobId: `drain:${Math.floor(Date.now() / 1000)}` },
    );
  }

  /**
   * Register the repeatable schedule.
   * D-1 requires no duplicate scheduler: this method is idempotent and the
   * repeatable is keyed, so calling it twice replaces rather than doubles.
   */
  async startSchedule(everyMs = 60_000): Promise<void> {
    if (!this.queue) await this.initialize();
    if (!this.queue) return;

    await this.queue.add(
      { requestedAt: new Date().toISOString(), limit: 50 },
      { repeat: { every: everyMs }, jobId: 'routeguard-delivery-tick' },
    );

    // Fallback tick: if Redis is unavailable the repeatable never fires, so a
    // guarded local interval keeps the database queue draining. The overlap
    // guard means both paths cannot drain concurrently.
    if (!this.interval) {
      this.interval = setInterval(() => {
        void this.drain(20);
      }, everyMs);
    }
  }

  /** One drain pass, guarded against concurrent execution in this process. */
  async drain(limit = 20): Promise<DeliveryRunResult> {
    if (this.processing) {
      return { claimed: 0, processed: [] };
    }
    this.processing = true;
    try {
      return await deliveryService.runOnce(limit);
    } finally {
      this.processing = false;
    }
  }

  async stop(): Promise<void> {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.queue) {
      try {
        await this.queue.close();
      } catch {
        // already closing
      }
      this.queue = null;
    }
  }

  isReady(): boolean {
    return this.queue !== null;
  }
}

export const deliveryJob = new DeliveryJob();
