import { AxiosError, create, isAxiosError } from 'axios';
import * as SecureStore from 'expo-secure-store';

const configured = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '');
const apiOrigin = (configured || 'https://test-app-4b3b.onvoroa.com').replace(/\/api$/i, '');
export const API_URL = `${apiOrigin}/api`;
const api = create({ baseURL: API_URL, timeout: 15000 });
const bare = create({ baseURL: API_URL, timeout: 15000 });
const emailActions = new Set(['/auth/owner/register', '/auth/owner/resend-code', '/auth/owner/set-password', '/auth/owner/login', '/auth/owner/forgot-password']);

export type Session = { accessToken: string; refreshToken: string; expiresAt: string; user: User };
export type User = { id: string; username: string; firstName: string; lastName: string; role: string; restaurantId: string; email?: string; active?: boolean };
export type Me = { user: User; permissions: string[]; restaurant: { id: string; name: string; countryCode: string; currencyCode: string; locale: string; timezone: string } };
export type ApiResult<T> = { success: boolean; message: string; data: T };
type ApiEnvelope<T> = { success: boolean; message?: string; data?: T; errorCode?: string };

class ApiResponseError extends Error {
  constructor(message: string, readonly status?: number, readonly errorCode?: string) {
    super(message);
    this.name = 'ApiResponseError';
  }
}

function unwrap<T>(body: unknown, status: number): T {
  if (!body || typeof body !== 'object' || !('success' in body)) {
    throw new ApiResponseError(`The POS server returned an invalid response (HTTP ${status}).`, status);
  }
  const envelope = body as ApiEnvelope<T>;
  if (envelope.success !== true) {
    throw new ApiResponseError(envelope.message || 'The POS server rejected the request.', status, envelope.errorCode);
  }
  if (!('data' in envelope)) {
    throw new ApiResponseError(`The POS server response is missing data (HTTP ${status}).`, status, envelope.errorCode);
  }
  return envelope.data as T;
}
let accessToken: string | null = null;
let refreshToken: string | null = null;
let refreshing: Promise<string | null> | null = null;
let onExpired: (() => void) | null = null;

export function setExpiredHandler(fn: () => void) { onExpired = fn; }
export async function saveSession(session: Session) {
  accessToken = session.accessToken; refreshToken = session.refreshToken;
  await SecureStore.setItemAsync('pos_session', JSON.stringify(session));
}
export async function loadSession(): Promise<Session | null> {
  const raw = await SecureStore.getItemAsync('pos_session');
  if (!raw) return null;
  try { const session = JSON.parse(raw) as Session; accessToken = session.accessToken; refreshToken = session.refreshToken; return session; }
  catch { await clearSession(); return null; }
}
export async function clearSession() {
  accessToken = null; refreshToken = null;
  await SecureStore.deleteItemAsync('pos_session');
}
export function getAccessToken() { return accessToken; }
export function getRefreshToken() { return refreshToken; }
export async function revokeSession(access: string, refresh: string) {
  await bare.post('/auth/logout', { refreshToken: refresh }, { headers: { Authorization: `Bearer ${access}` }, timeout: 5000 });
}
export function messageOf(error: unknown) {
  if (error instanceof ApiResponseError) return `${error.message}${error.errorCode ? ` (${error.errorCode})` : ''}`;
  if (isAxiosError(error)) {
    const body = error.response?.data as { message?: string; errorCode?: string } | undefined;
    const detail = body?.message || (error.code === 'ECONNABORTED' ? (error.config?.url && emailActions.has(error.config.url) ? 'Email request timed out. Check your inbox before retrying.' : 'Request timed out. Check your connection.') : `Cannot reach the POS server at ${API_URL}. Check your internet connection.`);
    const status = error.response?.status;
    const errorCode = body?.errorCode;
    return `${detail}${status ? ` (HTTP ${status}${errorCode ? `, ${errorCode}` : ''})` : errorCode ? ` (${errorCode})` : ''}`;
  }
  return error instanceof Error ? error.message : 'Something went wrong';
}

api.interceptors.request.use((config) => { if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`; return config; });
api.interceptors.response.use((response) => response, async (error: AxiosError) => {
  const original = error.config as (typeof error.config & { _retried?: boolean }) | undefined;
  if (error.response?.status !== 401 || !refreshToken || !original || original._retried || original.url?.includes('/auth/refresh')) throw error;
  original._retried = true;
  const tokenBeingRefreshed = refreshToken;
  refreshing ||= bare.post<ApiResult<Session>>('/auth/refresh', { refreshToken: tokenBeingRefreshed }).then(async ({ data }) => {
    if (refreshToken !== tokenBeingRefreshed) return null;
    const session = unwrap<Session>(data, 200);
    await saveSession(session); return session.accessToken;
  }).catch(async () => { await clearSession(); onExpired?.(); return null; }).finally(() => { refreshing = null; });
  const token = await refreshing;
  if (!token) throw error;
  original.headers!.Authorization = `Bearer ${token}`;
  return api(original);
});

export async function get<T>(path: string, params?: Record<string, string>) {
  const response = await api.get<unknown>(path, { params });
  return unwrap<T>(response.data, response.status);
}
export async function post<T>(path: string, body?: unknown) { const response = await api.post<unknown>(path, body, { timeout: emailActions.has(path) ? 90000 : 15000 }); return unwrap<T>(response.data, response.status); }
export async function patch<T>(path: string, body: unknown) { const response = await api.patch<unknown>(path, body); return unwrap<T>(response.data, response.status); }
export async function put<T>(path: string, body: unknown) { const response = await api.put<unknown>(path, body); return unwrap<T>(response.data, response.status); }
export async function del<T>(path: string) { const response = await api.delete<unknown>(path); return unwrap<T>(response.data, response.status); }
