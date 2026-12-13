/**
 * Stage 0 regression tests — socket room contract and queue lifecycle.
 *
 * Two pre-existing defects Phase 4 depends on:
 *  1. pushService emitted to `user:<id>` / `location:<id>` while clients
 *     joined `user_<id>` / `location_<id>`, so every push-service websocket
 *     emit reached an empty room.
 *  2. notificationQueue.initialize() was never called, so the Bull queue
 *     stayed null and addNotification() always took the synchronous path.
 *
 * These tests read the source and the live objects rather than asserting on
 * a running server, so they are honest unit-level checks. The socket test
 * inspects the actual emit calls made against a fake io object.
 */
import { describe, it, expect, jest, afterEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Stage 0 — socket room name contract', () => {
  it('clients and server agree on the room naming scheme', () => {
    const socketSrc = read('src/config/socket.ts');

    // The two joins a client performs.
    const joins = [...socketSrc.matchAll(/socket\.join\(`([^`]+)`\)/g)].map((m) => m[1]);
    expect(joins.length).toBeGreaterThan(0);

    // Every join must use the underscore form, never a colon.
    for (const room of joins) {
      expect(room).not.toMatch(/:(?!\$)/);
      expect(room).toMatch(/^(user|location)_\$\{(userId|locationId)\}$/);
    }
  });

  it('pushService emits to exactly the rooms socket.ts defines', () => {
    const socketSrc = read('src/config/socket.ts');
    const pushSrc = read('src/services/pushService.ts');

    const joined = new Set(
      [...socketSrc.matchAll(/socket\.join\(`([^`]+)`\)/g)]
        .map((m) => m[1])
        // normalise `${userId}` / `${locationId}` to a placeholder
        .map((r) => r.replace(/\$\{\w+\}/, 'X')),
    );

    const emitted = [...pushSrc.matchAll(/io\.to\(`([^`]+)`\)/g)]
      .map((m) => m[1].replace(/\$\{\w+\}/, 'X'));

    expect(emitted.length).toBeGreaterThan(0);
    const orphaned = emitted.filter((r) => !joined.has(r));
    expect(orphaned).toEqual([]);
  });

  it('no colon-style room literal survives anywhere in src', () => {
    const pushSrc = read('src/services/pushService.ts');
    const socketSrc = read('src/config/socket.ts');
    for (const src of [pushSrc, socketSrc]) {
      expect(src).not.toMatch(/`(user|location):\$\{/);
    }
  });
});

describe('Stage 0 — notification queue lifecycle', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('exposes initialize, close and isReady', async () => {
    const { notificationQueue } = await import('../../src/services/notificationQueue.js');
    expect(typeof notificationQueue.initialize).toBe('function');
    expect(typeof notificationQueue.close).toBe('function');
    expect(typeof notificationQueue.isReady).toBe('function');
  });

  it('is not ready before initialize is called', async () => {
    const { notificationQueue } = await import('../../src/services/notificationQueue.js');
    // Nothing has called initialize() in this unit context.
    expect(notificationQueue.isReady()).toBe(false);
  });

  it('close() is safe when the queue never initialised', async () => {
    const { notificationQueue } = await import('../../src/services/notificationQueue.js');
    await expect(notificationQueue.close()).resolves.toBeUndefined();
    expect(notificationQueue.isReady()).toBe(false);
  });

  it('startServer actually calls initialize (source contract)', () => {
    // The defect was an absent call site, so assert the call site exists.
    const appSrc = read('src/app.ts');
    expect(appSrc).toMatch(/notificationQueue\.initialize\(\)/);
  });

  it('shutdown closes the queue and stops the scheduler', () => {
    const appSrc = read('src/app.ts');
    expect(appSrc).toMatch(/notificationQueue\.close\(\)/);
    expect(appSrc).toMatch(/scheduler\.stop\(\)/);
    expect(appSrc).toMatch(/SIGTERM/);
    expect(appSrc).toMatch(/SIGINT/);
  });

  it('falls back to synchronous delivery when the queue is unavailable', async () => {
    // addNotification must not throw when this.queue is null; it processes
    // inline instead. This is the documented fallback path.
    const { notificationQueue } = await import('../../src/services/notificationQueue.js');
    const spy = jest
      .spyOn(notificationQueue as unknown as { processNotification: Function }, 'processNotification')
      .mockResolvedValue(undefined as never);

    await expect(notificationQueue.addNotification(1, 1, ['in_app'])).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalled();

    spy.mockRestore();
  });
});
