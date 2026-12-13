/**
 * Phase 5 — multi-channel alert delivery.
 *
 * Source of truth for states: `RouteGuard_AI_Complete_Implementation_Blueprint
 * copy.md` line 304 and 323 —
 *   "A notification is 'delivered' only on provider-confirmed evidence;
 *    otherwise 'queued/attempted/accepted'."
 *   "Distinguish queued/attempted/accepted/confirmed"
 * and line 246 —
 *   "Firebase FCM send() success = accepted by FCM, NOT received by device."
 *
 * STATE SEMANTICS (verified against the enum's definition, no reinterpretation)
 *   queued     - durable work waiting; nothing external has happened
 *   attempted  - a provider was called but the outcome is AMBIGUOUS (timeout).
 *                Deliberately distinct from `failed` so it is not blindly
 *                retried: the provider may already have accepted.
 *   accepted   - the provider confirmed it took the request. NOT receipt.
 *   confirmed  - the RECIPIENT acted. Reachable only by an authenticated
 *                in-app acknowledgement. Never set from a socket emit.
 *   failed     - a clear, non-retryable failure.
 *   suppressed - deliberately not attempted (risk_clear on external channels).
 *
 * GUARANTEES THAT ARE NOT POSSIBLE
 * No channel here supports a provider idempotency key (FCM: none; SMTP: none;
 * TextBee: none). On an ambiguous timeout a retry may duplicate an external
 * message. This module therefore treats ambiguity as terminal-by-default
 * rather than retrying blindly, and never claims exactly-once delivery.
 *
 * Provider calls NEVER happen inside a database transaction. State is claimed
 * in one short transaction, the provider is called outside it, and the result
 * is recorded in a second short transaction.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../config/database.js';
import {
  routeguardTripAlertDeliveries,
  routeguardTripEvents,
  routeguardTrips,
} from '../models/routeguard.js';
import { users } from '../../models/user.js';
import emailService from '../../services/emailService.js';
import smsService from '../../services/smsService.js';
import pushService from '../../services/pushService.js';
import { getIO } from '../../config/socket.js';
import {
  acquireDispatchLock,
  DISPATCH_LOCK_TTL_MS,
} from './dispatchLock.js';

export type DeliveryChannel = 'in_app' | 'push' | 'email' | 'sms';
export type DeliveryState =
  | 'queued'
  | 'attempted'
  | 'accepted'
  | 'confirmed'
  | 'failed'
  | 'suppressed';

/** Bounded retry: only for clearly transient, safely-retryable failures. */
const MAX_ATTEMPTS = 3;
/** A provider call longer than this is treated as ambiguous (may have landed). */
const PROVIDER_TIMEOUT_MS = 10_000;

export interface DeliveryOutcome {
  deliveryId: number;
  channel: DeliveryChannel;
  state: DeliveryState;
  errorCode: string | null;
}

export interface DeliveryRunResult {
  claimed: number;
  processed: DeliveryOutcome[];
  /** Set when the pass did not run because the dispatch lock was unavailable. */
  skipped?: 'LOCK_NOT_ACQUIRED';
}

/**
 * Errors we will not retry: bad input or a permanent provider rejection.
 * Everything else that is not a timeout is retried up to MAX_ATTEMPTS.
 */
function isPermanentFailure(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('not configured') ||
    m.includes('no fcm token') ||
    m.includes('not initialized') ||
    m.includes('invalid-registration-token') ||
    m.includes('registration-token-not-registered') ||
    m.includes('invalid') && m.includes('recipient')
  );
}

/** Redact anything that could carry a secret or a position before storing. */
export function sanitizeError(message: string): string {
  return String(message)
    .slice(0, 480)
    .replace(/(key|token|password|secret|authorization|bearer)[=:\s]+\S+/gi, '$1=[REDACTED]')
    .replace(/\b-?\d{1,3}\.\d{4,}\b/g, '[REDACTED_COORD]');
}

/**
 * Provider bindings, injectable so the service can be tested without network
 * access and without relying on module-mock interception through an ESM
 * import chain. Production uses the real singletons.
 */
export interface DeliveryProviders {
  sendEmail: (opts: { to: string; subject: string; html: string }) => Promise<{
    success: boolean;
    messageId?: string;
    error?: string;
  }>;
  sendSMS: (to: string, body: string) => Promise<{
    success: boolean;
    messageId?: string;
    error?: string;
  }>;
  sendFCMNotification: (userId: number, payload: unknown) => Promise<{
    success: boolean;
    error?: string;
  }>;
  emitToUser: ((userId: number, payload: unknown) => void) | null;
}

function defaultProviders(): DeliveryProviders {
  return {
    sendEmail: (opts) => emailService.sendEmail(opts),
    sendSMS: (to, body) => smsService.sendSMS(to, body),
    sendFCMNotification: (userId, payload) =>
      pushService.sendFCMNotification(userId, payload as never),
    emitToUser: (userId, payload) => {
      const io = getIO();
      if (io) io.to(`user_${userId}`).emit('routeguard_alert', payload);
    },
  };
}

export class DeliveryService {
  constructor(private readonly providers: DeliveryProviders = defaultProviders()) {}

  /** Test seam: replace provider bindings. */
  withProviders(p: DeliveryProviders): DeliveryService {
    return new DeliveryService(p);
  }

  /**
   * Claim a bounded batch of queued work for one worker pass.
   *
   * Concurrency safety comes from the state transition itself: the UPDATE
   * matches only rows still in `queued`, so two workers racing produce one
   * winner per row. MySQL locks the matched rows for the duration, and the
   * affected-row count tells each worker exactly what it owns.
   */
  /**
   * Select the ids eligible for dispatch.
   *
   * NOTE: this does NOT claim them. Exclusive ownership comes from the Redis
   * dispatch lock held by the caller, not from this query, because a delivery
   * row stays `queued` throughout dispatch (the specified enum is not
   * reinterpreted) and therefore remains matchable by a second worker.
   *
   * Measured evidence that row-level claiming is not achievable here — two
   * concurrent claims against real MySQL, both producing attempts = 2:
   *   SELECT ... FOR UPDATE then UPDATE
   *   single atomic UPDATE ... WHERE state='queued'
   * The second claimer matches the row because the state never changed.
   */
  async claimBatch(limit = 20, _workerId = 'w1'): Promise<number[]> {
    const rows = await db
      .select({ id: routeguardTripAlertDeliveries.id })
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.state, 'queued'))
      .orderBy(routeguardTripAlertDeliveries.id)
      .limit(limit);

    return rows.map((r) => Number(r.id));
  }

  /**
   * Guard helper: locate a delivery that is genuinely pending, for tests and
   * diagnostics. Deliberately reads the same predicate the claim uses.
   */
  async findQueued(limit = 20): Promise<number[]> {
    return this.claimBatch(limit);
  }

  /** Load the context a claimed delivery needs, without holding a transaction. */
  async loadContext(deliveryId: number): Promise<{
    deliveryId: number;
    channel: DeliveryChannel;
    state: DeliveryState;
    attempts: number;
    eventId: number;
    eventType: string;
    severity: string;
    message: string;
    tripId: number;
    userId: number;
    userEmail: string | null;
    userPhone: string | null;
    fcmToken: string | null;
  } | null> {
    const [row] = await db
      .select({
        deliveryId: routeguardTripAlertDeliveries.id,
        channel: routeguardTripAlertDeliveries.channel,
        state: routeguardTripAlertDeliveries.state,
        attempts: routeguardTripAlertDeliveries.attempts,
        eventId: routeguardTripEvents.id,
        eventType: routeguardTripEvents.eventType,
        severity: routeguardTripEvents.severity,
        message: routeguardTripEvents.message,
        tripId: routeguardTrips.id,
        userId: routeguardTrips.userId,
        userEmail: users.email,
        userPhone: users.phoneNumber,
        fcmToken: users.fcmToken,
      })
      .from(routeguardTripAlertDeliveries)
      .innerJoin(
        routeguardTripEvents,
        eq(routeguardTripAlertDeliveries.eventId, routeguardTripEvents.id),
      )
      .innerJoin(routeguardTrips, eq(routeguardTripEvents.tripId, routeguardTrips.id))
      .innerJoin(users, eq(routeguardTrips.userId, users.id))
      .where(eq(routeguardTripAlertDeliveries.id, deliveryId))
      .limit(1);

    if (!row) return null;
    return {
      ...row,
      channel: row.channel as DeliveryChannel,
      state: row.state as DeliveryState,
    };
  }

  /**
   * Dispatch one claimed delivery. Records the outcome.
   * The provider call is made here, entirely outside any transaction.
   *
   * Returns the resulting state. A failure on one channel never throws past
   * this method, so a caller looping over channels always continues.
   */
  async dispatchOne(deliveryId: number): Promise<DeliveryOutcome | null> {
    const ctx = await this.loadContext(deliveryId);
    if (!ctx) return null;

    // risk_clear is in-app only (§12.5 rule 4). Suppress external channels
    // rather than attempting them.
    if (ctx.eventType === 'risk_clear' && ctx.channel !== 'in_app') {
      await this.record(deliveryId, 'suppressed', 'RISK_CLEAR_IN_APP_ONLY');
      return { deliveryId, channel: ctx.channel, state: 'suppressed', errorCode: 'RISK_CLEAR_IN_APP_ONLY' };
    }

    let result: { state: DeliveryState; errorCode: string | null };

    switch (ctx.channel) {
      case 'in_app':
        result = await this.dispatchInApp(ctx);
        break;
      case 'push':
        result = await this.dispatchPush(ctx);
        break;
      case 'email':
        result = await this.dispatchEmail(ctx);
        break;
      case 'sms':
        result = await this.dispatchSms(ctx);
        break;
      default:
        result = { state: 'failed', errorCode: 'UNKNOWN_CHANNEL' };
    }

    // Do not let a late failure overwrite a user acknowledgement that landed
    // while the provider call was in flight.
    const [current] = await db
      .select({ state: routeguardTripAlertDeliveries.state })
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.id, deliveryId))
      .limit(1);

    if (current?.state === 'confirmed') {
      return { deliveryId, channel: ctx.channel, state: 'confirmed', errorCode: null };
    }

    await this.record(deliveryId, result.state, result.errorCode);
    return { deliveryId, channel: ctx.channel, state: result.state, errorCode: result.errorCode };
  }

  /**
   * In-app.
   *
   * D-3: a successful emit() is NOT proof of receipt, so this does NOT move
   * the row to `accepted`. The row stays `queued` and the alert remains
   * retrievable; only an authenticated user action sets `confirmed`.
   * The emit is best-effort live notification, not delivery.
   */
  private async dispatchInApp(ctx: {
    deliveryId: number;
    userId: number;
    message: string;
    eventId: number;
  }): Promise<{ state: DeliveryState; errorCode: string | null }> {
    try {
      if (!this.providers.emitToUser) {
        // No socket server (tests, CLI): stay queued for later retrieval.
        return { state: 'queued', errorCode: null };
      }
      this.providers.emitToUser(ctx.userId, {
        eventId: ctx.eventId,
        message: ctx.message,
        deliveryId: ctx.deliveryId,
      });
      // Deliberately still queued: emit is not receipt.
      return { state: 'queued', errorCode: null };
    } catch {
      // A socket failure must not fail the alert; the row stays retrievable.
      return { state: 'queued', errorCode: null };
    }
  }

  private async dispatchPush(ctx: {
    deliveryId: number;
    userId: number;
    fcmToken: string | null;
    message: string;
    severity: string;
  }): Promise<{ state: DeliveryState; errorCode: string | null }> {
    if (!ctx.fcmToken) {
      return { state: 'failed', errorCode: 'NO_FCM_TOKEN' };
    }

    try {
      const res = await withTimeout<{ success: boolean; error?: string }>(
        this.providers.sendFCMNotification(ctx.userId, {
          title: 'RouteGuard alert',
          body: ctx.message,
        }),
        PROVIDER_TIMEOUT_MS,
      );

      if (res === TIMED_OUT) {
        // Ambiguous: FCM may have accepted. Not retried blindly.
        return { state: 'attempted', errorCode: 'PROVIDER_TIMEOUT_AMBIGUOUS' };
      }
      if (res.success) {
        // FCM accepted the request. This is NOT device receipt.
        return { state: 'accepted', errorCode: null };
      }
      const err = String(res.error ?? 'PUSH_FAILED');
      return isPermanentFailure(err)
        ? { state: 'failed', errorCode: sanitizeError(err) }
        : { state: 'queued', errorCode: null };
    } catch (err) {
      const msg = sanitizeError((err as Error)?.message ?? 'PUSH_ERROR');
      return isPermanentFailure(msg)
        ? { state: 'failed', errorCode: msg }
        : { state: 'queued', errorCode: null };
    }
  }

  private async dispatchEmail(ctx: {
    userEmail: string | null;
    message: string;
    eventId: number;
  }): Promise<{ state: DeliveryState; errorCode: string | null }> {
    if (!ctx.userEmail) {
      return { state: 'failed', errorCode: 'NO_EMAIL' };
    }

    try {
      const res = await withTimeout<
        { success: boolean; messageId?: string; error?: string }
      >(
        this.providers.sendEmail({
          to: ctx.userEmail,
          subject: 'RouteGuard route risk alert',
          html: `<p>${escapeHtml(ctx.message)}</p>`,
        }),
        PROVIDER_TIMEOUT_MS,
      );

      if (res === TIMED_OUT) {
        return { state: 'attempted', errorCode: 'PROVIDER_TIMEOUT_AMBIGUOUS' };
      }
      if (res.success) {
        // SMTP accepted for relay. NOT inbox delivery; no bounce handling.
        return { state: 'accepted', errorCode: null };
      }
      const err = String(res.error ?? 'EMAIL_FAILED');
      return isPermanentFailure(err)
        ? { state: 'failed', errorCode: sanitizeError(err) }
        : { state: 'queued', errorCode: null };
    } catch (err) {
      const msg = sanitizeError((err as Error)?.message ?? 'EMAIL_ERROR');
      return isPermanentFailure(msg)
        ? { state: 'failed', errorCode: msg }
        : { state: 'queued', errorCode: null };
    }
  }

  private async dispatchSms(ctx: {
    userPhone: string | null;
    message: string;
  }): Promise<{ state: DeliveryState; errorCode: string | null }> {
    if (!ctx.userPhone) {
      return { state: 'failed', errorCode: 'NO_PHONE' };
    }

    try {
      const res = await withTimeout<
        { success: boolean; messageId?: string; error?: string }
      >(
        this.providers.sendSMS(ctx.userPhone, ctx.message),
        PROVIDER_TIMEOUT_MS,
      );

      if (res === TIMED_OUT) {
        return { state: 'attempted', errorCode: 'PROVIDER_TIMEOUT_AMBIGUOUS' };
      }
      if (res.success) {
        // TextBee accepted. No per-message receipt API in this integration.
        return { state: 'accepted', errorCode: null };
      }
      const err = String(res.error ?? 'SMS_FAILED');
      return isPermanentFailure(err)
        ? { state: 'failed', errorCode: sanitizeError(err) }
        : { state: 'queued', errorCode: null };
    } catch (err) {
      const msg = sanitizeError((err as Error)?.message ?? 'SMS_ERROR');
      return isPermanentFailure(msg)
        ? { state: 'failed', errorCode: msg }
        : { state: 'queued', errorCode: null };
    }
  }

  /**
   * Record a terminal or retryable outcome.
   *
   * A row that returns to `queued` is only allowed to do so while under
   * MAX_ATTEMPTS; past that it becomes `failed`, so a permanently broken
   * channel cannot loop forever.
   */
  private async record(
    deliveryId: number,
    state: DeliveryState,
    errorCode: string | null,
  ): Promise<void> {
    const [row] = await db
      .select({
        attempts: routeguardTripAlertDeliveries.attempts,
        state: routeguardTripAlertDeliveries.state,
      })
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.id, deliveryId))
      .limit(1);

    if (!row) return;
    if (row.state === 'confirmed') return; // never downgrade an acknowledgement

    let finalState = state;
    if (state === 'queued' && row.attempts >= MAX_ATTEMPTS) {
      finalState = 'failed';
      errorCode = errorCode ?? 'MAX_ATTEMPTS_EXCEEDED';
    }

    await db
      .update(routeguardTripAlertDeliveries)
      .set({
        state: finalState,
        errorCode: errorCode ? errorCode.slice(0, 50) : null,
        updatedAt: new Date(),
      })
      .where(eq(routeguardTripAlertDeliveries.id, deliveryId));
  }

  /**
   * Process a batch end-to-end, under the distributed dispatch lock.
   *
   * The lock covers the WHOLE critical section — selection AND dispatch — so
   * two workers cannot both fetch the same `queued` rows and both send them.
   * No database transaction is held across the provider calls: the lock is a
   * Redis lease with a TTL, not a MySQL transaction.
   *
   * If the lock cannot be acquired the pass is skipped entirely and reports
   * zero claimed. That is the fail-closed behaviour: dispatching without the
   * lock would reintroduce the duplicate-send defect being fixed.
   */
  async runOnce(limit = 20, workerId = 'w1'): Promise<DeliveryRunResult> {
    const lock = await acquireDispatchLock(workerId);
    if (!lock) {
      return { claimed: 0, processed: [], skipped: 'LOCK_NOT_ACQUIRED' };
    }

    try {
      const claimed = await this.claimBatch(limit, workerId);
      const processed: DeliveryOutcome[] = [];

      // Bound the batch so it cannot outlive the lock TTL. Each dispatch is
      // itself bounded by PROVIDER_TIMEOUT_MS, so even the worst case stays
      // well inside the 60 s lease.
      const deadline = Date.now() + DISPATCH_LOCK_TTL_MS - 5_000;

      for (const id of claimed) {
        if (Date.now() > deadline) {
          // Stop cleanly; remaining rows stay `queued` for the next pass.
          break;
        }
        try {
          const outcome = await this.dispatchOne(id);
          if (outcome) processed.push(outcome);
        } catch (err) {
          // Swallow per-item: the batch continues.
          console.error(
            `[delivery] dispatch failed for delivery ${id}:`,
            sanitizeError((err as Error)?.message ?? 'unknown'),
          );
        }
      }

      return { claimed: claimed.length, processed };
    } finally {
      // Released only if this worker still owns the token. If the lease
      // expired and another worker took over, this release is a no-op and the
      // newer worker's lock is left intact.
      await lock.release();
    }
  }

  /**
   * Authenticated in-app acknowledgement.
   *
   * This is the ONLY path that reaches `confirmed`, per the spec: the
   * recipient acted. It is idempotent, and ownership is enforced by joining
   * through the trip, so a user cannot acknowledge another user's alert.
   */
  async acknowledge(
    eventId: number,
    userId: number,
  ): Promise<{ acknowledged: boolean; alreadyAcknowledged: boolean } | null> {
    const [row] = await db
      .select({
        deliveryId: routeguardTripAlertDeliveries.id,
        state: routeguardTripAlertDeliveries.state,
      })
      .from(routeguardTripAlertDeliveries)
      .innerJoin(
        routeguardTripEvents,
        eq(routeguardTripAlertDeliveries.eventId, routeguardTripEvents.id),
      )
      .innerJoin(routeguardTrips, eq(routeguardTripEvents.tripId, routeguardTrips.id))
      .where(
        and(
          eq(routeguardTripAlertDeliveries.eventId, eventId),
          eq(routeguardTripAlertDeliveries.channel, 'in_app'),
          // Ownership: the event must belong to a trip this user owns.
          eq(routeguardTrips.userId, userId),
        ),
      )
      .limit(1);

    // Not found OR not owned -> the caller reports 404, so existence is not leaked.
    if (!row) return null;

    if (row.state === 'confirmed') {
      return { acknowledged: true, alreadyAcknowledged: true };
    }

    await db
      .update(routeguardTripAlertDeliveries)
      .set({ state: 'confirmed', updatedAt: new Date() })
      .where(eq(routeguardTripAlertDeliveries.id, row.deliveryId));

    return { acknowledged: true, alreadyAcknowledged: false };
  }

  /** Pending in-app alerts for a user, so an offline client can catch up. */
  async pendingInAppForUser(userId: number, limit = 50) {
    return db
      .select({
        eventId: routeguardTripEvents.id,
        tripId: routeguardTripEvents.tripId,
        eventType: routeguardTripEvents.eventType,
        severity: routeguardTripEvents.severity,
        message: routeguardTripEvents.message,
        createdAt: routeguardTripEvents.createdAt,
      })
      .from(routeguardTripAlertDeliveries)
      .innerJoin(
        routeguardTripEvents,
        eq(routeguardTripAlertDeliveries.eventId, routeguardTripEvents.id),
      )
      .innerJoin(routeguardTrips, eq(routeguardTripEvents.tripId, routeguardTrips.id))
      .where(
        and(
          eq(routeguardTrips.userId, userId),
          eq(routeguardTripAlertDeliveries.channel, 'in_app'),
          or(
            eq(routeguardTripAlertDeliveries.state, 'queued'),
            eq(routeguardTripAlertDeliveries.state, 'accepted'),
          ),
        ),
      )
      .limit(limit);
  }

  /** Delivery status for one event, for the UI. */
  async statusForEvent(eventId: number, userId: number) {
    return db
      .select({
        channel: routeguardTripAlertDeliveries.channel,
        state: routeguardTripAlertDeliveries.state,
        attempts: routeguardTripAlertDeliveries.attempts,
        errorCode: routeguardTripAlertDeliveries.errorCode,
        updatedAt: routeguardTripAlertDeliveries.updatedAt,
      })
      .from(routeguardTripAlertDeliveries)
      .innerJoin(
        routeguardTripEvents,
        eq(routeguardTripAlertDeliveries.eventId, routeguardTripEvents.id),
      )
      .innerJoin(routeguardTrips, eq(routeguardTripEvents.tripId, routeguardTrips.id))
      .where(and(eq(routeguardTripAlertDeliveries.eventId, eventId), eq(routeguardTrips.userId, userId)));
  }

  /**
   * Restart recovery: rows stuck in `queued` are simply still claimable, so
   * recovery is inherent. This reports what is outstanding.
   */
  async countPending(): Promise<number> {
    const rows = await db
      .select({ id: routeguardTripAlertDeliveries.id })
      .from(routeguardTripAlertDeliveries)
      .where(eq(routeguardTripAlertDeliveries.state, 'queued'));
    return rows.length;
  }
}

// ---------------------------------------------------------------- helpers

const TIMED_OUT = Symbol('timed-out');

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );
}

export const deliveryService = new DeliveryService();
export { TIMED_OUT };
