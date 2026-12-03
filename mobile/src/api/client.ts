import axios, { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import * as SecureStore from 'expo-secure-store';
import {
  enqueueMutation,
  isSafeOfflineMutation,
  setAppMutationReplayer,
} from '@/offline/appOutbox';
import type { AppMutation } from '@/offline/appOutbox';

/**
 * Axios client for the DiDwa mobile API.
 *
 * - Base URL comes from EXPO_PUBLIC_API_URL (the API origin, e.g.
 *   https://app.didwaghana.com). The mobile app never uses the storefront's
 *   host-header routing.
 * - The access token is attached as a Bearer header and kept in SecureStore.
 * - On a 401, the client transparently refreshes the access token using the
 *   rotating refresh token (single-flight, so concurrent 401s share one
 *   refresh), then retries the original request once. If the refresh fails the
 *   registered unauthorized handler fires (the app logs out).
 */

const RAW_URL = process.env.EXPO_PUBLIC_API_URL || 'https://app.didwaghana.com';
export const API_BASE_URL = RAW_URL.replace(/\/+$/, '');

const ACCESS_KEY = 'didwa.access_token';
const REFRESH_KEY = 'didwa.refresh_token';
const STORE_ID_KEY = 'didwa.store_id';

let accessToken: string | null = null;
let refreshToken: string | null = null;
let storeId: string | null = null;
let unauthorizedHandler: (() => void) | null = null;
let refreshInFlight: Promise<string | null> | null = null;

export function setUnauthorizedHandler(handler: () => void) {
  unauthorizedHandler = handler;
}

export const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

/* ----------------------------- request: attach token --------------------- */

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

/* ----------------------------- refresh (single-flight) -------------------- */

async function performRefresh(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const rt = refreshToken ?? (await SecureStore.getItemAsync(REFRESH_KEY));
      if (!rt) return null;

      const res = await axios.post(`${API_BASE_URL}/api/mobile/auth/refresh`, {
        refreshToken: rt,
      });

      const nextToken: string | undefined = res.data?.token;
      const nextRefresh: string | undefined = res.data?.refreshToken;
      if (!nextToken) return null;

      accessToken = nextToken;
      if (nextRefresh) {
        refreshToken = nextRefresh;
        await SecureStore.setItemAsync(REFRESH_KEY, nextRefresh);
      }
      await SecureStore.setItemAsync(ACCESS_KEY, nextToken);
      return nextToken;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

/* ----------------------------- response: 401 -> refresh ------------------- */

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as (typeof error.config & { _retry?: boolean }) | undefined;
    const status = error.response?.status;
    const method = String(original?.method || '').toUpperCase();
    if (!error.response && original && storeId && isSafeOfflineMutation(method, original.url || '', original.data)) {
      try {
        const mutationId = await enqueueMutation({
          method,
          url: original.url || '',
          data: original.data,
        }, storeId);
        const response: AxiosResponse = {
          data: {
            queued: true,
            mutationId,
            message: 'Saved offline. It will sync when internet returns.',
          },
          status: 202,
          statusText: 'Queued Offline',
          headers: new AxiosHeaders(),
          config: original,
        };
        return response;
      } catch (queueError) {
        console.error('[offline-sync] Could not queue the offline change:', queueError);
      }
    }

    // Respect server-side rate limits: back off once, then surface the error.
    if (status === 429 && original && !(original as any)._rateLimited) {
      (original as any)._rateLimited = true;
      const retryAfter = Number(error.response?.headers?.['retry-after'] || error.response?.headers?.['Retry-After'] || 1);
      await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(retryAfter, 1), 10) * 1000));
      return api(original);
    }

    if (status === 401 && original && !original._retry) {
      original._retry = true;
      const fresh = await performRefresh();
      if (fresh) {
        original.headers.Authorization = `Bearer ${fresh}`;
        return api(original);
      }
      // Refresh could not recover the session -> force sign-out.
      unauthorizedHandler?.();
    }

    return Promise.reject(error);
  },
);

setAppMutationReplayer(async (item: AppMutation) => {
  await api.request({
    url: item.url,
    method: item.method,
    data: item.data,
  });
});

/* ----------------------------- session storage --------------------------- */

export async function storeSession(token: string, refresh: string, sessionStoreId: string) {
  accessToken = token;
  refreshToken = refresh;
  storeId = sessionStoreId;
  await SecureStore.setItemAsync(ACCESS_KEY, token);
  await SecureStore.setItemAsync(REFRESH_KEY, refresh);
  await SecureStore.setItemAsync(STORE_ID_KEY, sessionStoreId);
}

export async function loadStoredSession(): Promise<{
  accessToken: string | null;
  refreshToken: string | null;
  storeId: string | null;
}> {
  accessToken = await SecureStore.getItemAsync(ACCESS_KEY);
  refreshToken = await SecureStore.getItemAsync(REFRESH_KEY);
  storeId = await SecureStore.getItemAsync(STORE_ID_KEY);
  return { accessToken, refreshToken, storeId };
}

export async function clearSession() {
  accessToken = null;
  refreshToken = null;
  storeId = null;
  await SecureStore.deleteItemAsync(ACCESS_KEY);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
  await SecureStore.deleteItemAsync(STORE_ID_KEY);
}

export function currentRefreshToken(): string | null {
  return refreshToken;
}

export function hasAccessToken(): boolean {
  return Boolean(accessToken);
}

export function currentStoreId(): string | null {
  return storeId;
}

export async function setCurrentStoreId(sessionStoreId: string): Promise<void> {
  storeId = sessionStoreId;
  await SecureStore.setItemAsync(STORE_ID_KEY, sessionStoreId);
}

/** Pull a human-readable message out of any thrown API error. */
export function apiErrorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  const data = (err as AxiosError)?.response?.data as { error?: string } | undefined;
  return data?.error || (err as Error)?.message || fallback;
}
