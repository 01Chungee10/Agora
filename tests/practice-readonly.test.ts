import assert from 'node:assert/strict';
import test from 'node:test';

test('practice refreshes never write or broadcast, including expiry; only mutation notifies subscribers', async () => {
  class MemoryStorage {
    values = new Map<string, string>();
    writes = 0;
    getItem(key: string) { return this.values.get(key) ?? null; }
    setItem(key: string, value: string) { this.writes++; this.values.set(key, value); }
    removeItem(key: string) { this.values.delete(key); }
  }
  let broadcasts = 0;
  class MockBroadcastChannel {
    constructor(_name: string) {}
    postMessage(_message: unknown) { broadcasts++; }
    addEventListener() {}
    removeEventListener() {}
  }
  const originalNow = Date.now;
  const globals = ['localStorage', 'sessionStorage', 'window', 'BroadcastChannel'] as const;
  const descriptors = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const storage = new MemoryStorage();
  const windowEvents = new EventTarget();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: new MemoryStorage() });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: windowEvents });
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: MockBroadcastChannel });
  let stop: (() => void) | undefined;
  try {
    const { localApi, localSubscribe } = await import('../src/practice.ts');
    // First import seeds the browser once. Initial reads do not keep reseeding it.
    const initialWrites = storage.writes;
    const listed = await localApi('list', {});
    assert.equal(storage.writes, initialWrites);
    const deck = { ...listed.decks[0], questions: [{ ...listed.decks[0].questions[0], seconds: 1 }] };
    await localApi('save_deck', { deck });
    const session = await localApi('start_session', { deck_id: deck.id });
    await localApi('control', { session_id: session.id, command: 'start' });
    const savedBeforeReads = storage.getItem('agora-practice-v1');
    const before = { writes: storage.writes, broadcasts };
    let notifications = 0;
    stop = localSubscribe(() => { notifications++; });
    const expiredNow = originalNow() + 2000;
    Date.now = () => expiredNow;

    // These are the refreshes performed by the host and participant subscriptions.
    const [first, second] = await Promise.all([
      localApi('snapshot', { session_id: session.id }),
      localApi('snapshot', { session_id: session.id }),
    ]);
    assert.equal(first.status, 'results');
    assert.equal(second.answers_open, false);
    assert.equal(first.results_visible, true);
    await localApi('list', {});
    await localApi('report', { session_id: session.id });
    assert.equal(storage.writes, before.writes);
    assert.equal(broadcasts, before.broadcasts);
    assert.equal(notifications, 0);
    assert.equal(storage.getItem('agora-practice-v1'), savedBeforeReads);

    // The first actual mutation persists expiry, respects hiding results and sends one event.
    const changed = await localApi('control', { session_id: session.id, command: 'hide_results' });
    assert.equal(changed.status, 'results');
    assert.equal(changed.results_visible, false);
    assert.equal(storage.writes, before.writes + 1);
    assert.equal(broadcasts, before.broadcasts + 1);
    assert.equal(notifications, 1);
    const again = await localApi('snapshot', { session_id: session.id });
    assert.equal(again.results_visible, false);
    assert.equal(storage.writes, before.writes + 1);
    assert.equal(broadcasts, before.broadcasts + 1);
    assert.equal(notifications, 1);
  } finally {
    stop?.(); Date.now = originalNow;
    for (const key of globals) {
      const descriptor = descriptors.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
