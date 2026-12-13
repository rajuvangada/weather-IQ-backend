/**
 * Distributed lock for RouteGuard delivery dispatch (M-3).
 *
 * WHY THIS EXISTS
 * Delivery rows stay `queued` while being dispatched — the enum's six values
 * are specified and `queued` must not be reinterpreted as `dispatching`. That
 * means a row cannot be made unmatchable by a state transition, so row-level
 * claiming cannot be made exclusive:
 *
 *   measured, twice, against real MySQL concurrency:
 *     SELECT ... FOR UPDATE then UPDATE   -> attempts = 2 (double-claimed)
 *     single atomic UPDATE ... WHERE queued -> attempts = 2 (double-claimed)
 *
 * Both failed for the same reason: the row never leaves `queued`, so a second
 * worker still matches it. The Redis lock is therefore the exclusion
 * mechanism, and it guards the ENTIRE claim-and-dispatch critical section
 * across processes.
 *
 * Follows the `SET NX PX` pattern already used in geocodingService.ts.
 *
 * FAIL-CLOSED: if the lock cannot be acquired, the caller must not dispatch.
 * When Redis is unavailable this module reports failure rather than permitting
 * an unguarded dispatch, because an unguarded dispatch is exactly the
 * duplicate-send defect being fixed.
 */
import { redis } from '../../config/redis.js';

/**
 * Base lock key. Production uses exactly this single key so that every worker
 * process contends on one lock — which is the point.
 *
 * The key can be namespaced via `DISPATCH_LOCK_SCOPE` so independent test
 * suites running in parallel do not block one another. That is a test-isolation
 * affordance only; leaving it unset restores the single production key.
 */
export const DISPATCH_LOCK_KEY_BASE = 'routeguard:delivery:dispatch:lock';

export function dispatchLockKey(): string {
  const scope = process.env.DISPATCH_LOCK_SCOPE;
  return scope ? `${DISPATCH_LOCK_KEY_BASE}:${scope}` : DISPATCH_LOCK_KEY_BASE;
}

/** The key in force for this process. */
export const DISPATCH_LOCK_KEY = dispatchLockKey();

/**
 * Lock lifetime. Bounded processing keeps a batch inside this window; the
 * monitor's own drain passes are small and the provider timeout is 10 s, so
 * a 60 s TTL covers a 20-item batch with margin. A worker that dies mid-batch
 * releases the lock by expiry, and the rows remain `queued`, so the next
 * worker recovers them — no work is lost by an expired lock.
 */
export const DISPATCH_LOCK_TTL_MS = 60_000;

export interface DispatchLock {
  /** The unique token identifying this holder. */
  token: string;
  /** Release only if this token still owns the lock. Returns true if released. */
  release: () => Promise<boolean>;
}

/**
 * Atomic compare-and-delete. A plain GET-then-DEL is a race: between the two
 * calls the lock can expire and another worker can acquire it, and the DEL
 * would then destroy a lock this worker does not own.
 */
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

/**
 * Try to acquire the dispatch lock.
 *
 * Returns null when the lock is held by someone else, or when Redis is not
 * usable. Never throws: a caller that cannot lock must skip this pass rather
 * than dispatch unguarded.
 */
export async function acquireDispatchLock(
  ownerId: string,
  ttlMs: number = DISPATCH_LOCK_TTL_MS,
): Promise<DispatchLock | null> {
  // A per-acquisition random token. Never a shared or static value: two
  // workers must never be able to release each other's lock.
  const token = `${ownerId}:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;

  try {
    if (!redis) return null;

    // The client is created with `lazyConnect: true`, so `status` is 'wait'
    // until something calls connect(). Relying on an earlier caller having
    // connected would make dispatch silently never run in any context that
    // did not — the app does connect at boot, but a worker or a test does
    // not. Connect on demand so the lock is usable wherever it is invoked.
    if (redis.status !== 'ready') {
      if (redis.status === 'wait' || redis.status === 'end') {
        try {
          await redis.connect();
        } catch {
          // Fall through to the fail-closed check below.
        }
      }
    }
    if (redis.status !== 'ready') return null;

    const result = await redis.set(dispatchLockKey(), token, 'PX', ttlMs, 'NX');
    if (result !== 'OK') return null;

    return {
      token,
      release: async (): Promise<boolean> => {
        try {
          if (!redis || redis.status !== 'ready') return false;
          const released = await redis.eval(RELEASE_SCRIPT, 1, dispatchLockKey(), token);
          return Number(released) === 1;
        } catch {
          // Release failure is not fatal: the TTL will expire the lock.
          return false;
        }
      },
    };
  } catch {
    // Fail closed.
    return null;
  }
}

/** Whether a lock is currently held, for status reporting and tests. */
export async function isDispatchLocked(): Promise<boolean> {
  try {
    if (!redis || redis.status !== 'ready') return false;
    return (await redis.exists(dispatchLockKey())) === 1;
  } catch {
    return false;
  }
}

/** Read the current holder token. Used only by tests and diagnostics. */
export async function currentLockToken(): Promise<string | null> {
  try {
    if (!redis || redis.status !== 'ready') return null;
    return await redis.get(dispatchLockKey());
  } catch {
    return null;
  }
}
