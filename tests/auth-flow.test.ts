import test from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '@supabase/supabase-js';
import { authRedirectTo, consumeAuthCallback, inspectAuthCallback, readAppRoute, requireVerifiedHost } from '../src/auth-flow.ts';

const owner = { id: 'test-owner', email: 'owner@example.invalid', email_confirmed_at: '2026-12-01T00:00:00Z', is_anonymous: false } as User;
const callback = (kind: 'recovery' | 'invite' | 'signin' = 'recovery') => ({ present: true, kind });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('auth fragments stay out of app routes and never enter callback metadata', () => {
  const hash = '#access_token=private-bearer&refresh_token=private-refresh&type=recovery';
  const info = inspectAuthCallback(hash);
  assert.deepEqual(info, callback());
  assert.equal(JSON.stringify(info).includes('private'), false);
  assert.deepEqual(readAppRoute(hash), { path: '/settings', query: '', parts: ['settings'] });
  assert.deepEqual(inspectAuthCallback('#/join?access_token=not-an-auth-callback'), { present: false, kind: null });
  assert.deepEqual(inspectAuthCallback('#type=recovery'), { present: false, kind: null });
  assert.equal(readAppRoute('#/join?code=123456').query, 'code=123456');
  assert.equal(authRedirectTo(new URL('https://example.invalid/Agora/?next=https://untrusted.invalid/#/settings')), 'https://example.invalid/Agora/');
});

test('router cleanup waits for SDK initialization and verified user resolution', async () => {
  const initialization = deferred<{ error: null }>();
  const verification = deferred<{ data: { user: User }; error: null }>();
  const events: string[] = [];
  const pending = consumeAuthCallback({
    initialize: () => { events.push('initialize'); return initialization.promise; },
    getUser: () => { events.push('verify'); return verification.promise; },
  }, callback(), () => { events.push('clean-url'); });
  assert.deepEqual(events, ['initialize']);
  initialization.resolve({ error: null });
  await Promise.resolve();
  assert.deepEqual(events, ['initialize', 'verify']);
  verification.resolve({ data: { user: owner }, error: null });
  assert.deepEqual(await pending, { pending: false, passwordRequired: true, error: '' });
  assert.deepEqual(events, ['initialize', 'verify', 'clean-url']);
});

test('failed callbacks cannot borrow an existing session to authorize recovery', async () => {
  let verified = false;
  let cleaned = false;
  const result = await consumeAuthCallback({
    initialize: async () => ({ error: new Error('provider-error-containing-private-bearer') }),
    getUser: async () => { verified = true; return { data: { user: owner }, error: null }; },
  }, callback(), () => { cleaned = true; });
  assert.equal(verified, false);
  assert.equal(cleaned, true);
  assert.equal(result.passwordRequired, false);
  assert.ok(result.error);
  assert.equal(result.error.includes('private-bearer'), false);
});

test('password setup requires a verified non-anonymous account for recovery and invites', async () => {
  for (const user of [null, { ...owner, is_anonymous: true }, { ...owner, email_confirmed_at: undefined }, { ...owner, email: undefined }]) {
    const auth = { initialize: async () => ({ error: null }), getUser: async () => ({ data: { user }, error: null }) };
    await assert.rejects(requireVerifiedHost(auth));
    const result = await consumeAuthCallback(auth, callback('invite'), () => {});
    assert.equal(result.passwordRequired, false);
    assert.ok(result.error);
  }
  const auth = { initialize: async () => ({ error: null }), getUser: async () => ({ data: { user: owner }, error: null }) };
  assert.equal((await consumeAuthCallback(auth, callback('invite'), () => {})).passwordRequired, true);
  assert.equal((await consumeAuthCallback(auth, callback('signin'), () => {})).passwordRequired, false);
  const errorResult = await consumeAuthCallback(auth, { present: true, kind: 'error' }, () => {});
  assert.equal(errorResult.passwordRequired, false);
  assert.ok(errorResult.error);
});
