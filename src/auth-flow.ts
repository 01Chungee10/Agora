import type { User } from '@supabase/supabase-js';

export type AuthCallbackInfo = { present: boolean; kind: 'signin' | 'recovery' | 'invite' | 'error' | null };
export type HostAuthFlow = { pending: boolean; passwordRequired: boolean; error: string };
type HostVerifier = { getUser: () => Promise<{ data: { user: User | null }; error: unknown }> };
type CallbackAuth = HostVerifier & { initialize: () => Promise<{ error: unknown }> };
const invalidLink = '인증 링크가 만료되었거나 유효하지 않습니다. 새 로그인 링크 또는 비밀번호 복구 메일을 요청해 주세요.';

// Capture only the callback intent, never bearer tokens or provider error text.
export function inspectAuthCallback(hash: string): AuthCallbackInfo {
  const fragment = hash.replace(/^#/, '');
  if (!fragment || fragment.startsWith('/')) return { present: false, kind: null };
  const params = new URLSearchParams(fragment);
  const failed = ['error', 'error_code', 'error_description'].some(key => params.has(key));
  const present = failed || params.has('access_token') || params.has('refresh_token');
  if (!present) return { present: false, kind: null };
  const type = params.get('type');
  return { present: true, kind: failed ? 'error' : type === 'recovery' || type === 'invite' ? type : 'signin' };
}

export function authRedirectTo(location: { origin: string; pathname: string }): string {
  // GitHub Pages uses a project subpath. Do not include the route, tokens, or a redirect query.
  return location.origin + location.pathname;
}

export function readAppRoute(hash: string) {
  const value = inspectAuthCallback(hash).present ? '/settings' : hash.replace(/^#/, '') || '/';
  const [path, query = ''] = value.split('?');
  return { path, query, parts: path.split('/').filter(Boolean) };
}

export async function requireVerifiedHost(auth: HostVerifier): Promise<User> {
  const { data, error } = await auth.getUser();
  if (error || !data.user || data.user.is_anonymous || !data.user.email || !data.user.email_confirmed_at) {
    throw new Error('이메일 인증을 완료한 운영자 계정으로 다시 로그인해 주세요.');
  }
  return data.user;
}

// Supabase must finish consuming the fragment before the router cleans or replaces it.
// A callback type alone never grants a session or permission to change a password.
export async function consumeAuthCallback(
  auth: CallbackAuth,
  callback: AuthCallbackInfo,
  cleanup: () => void,
): Promise<HostAuthFlow> {
  if (!callback.present) return { pending: false, passwordRequired: false, error: '' };
  try {
    const { error } = await auth.initialize();
    if (error || callback.kind === 'error') return { pending: false, passwordRequired: false, error: invalidLink };
    await requireVerifiedHost(auth);
    return { pending: false, passwordRequired: callback.kind === 'recovery' || callback.kind === 'invite', error: '' };
  } catch {
    return { pending: false, passwordRequired: false, error: invalidLink };
  } finally {
    cleanup();
  }
}

export function passwordProblem(password: string, confirmation: string): string {
  if (password.length < 8) return '비밀번호를 8자 이상 입력해 주세요.';
  if (password !== confirmation) return '두 비밀번호가 일치하지 않습니다.';
  return '';
}
