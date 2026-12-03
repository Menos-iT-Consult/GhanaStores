import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import axios from 'axios';
import { queryClient } from '@/queryClient';

const OUTBOX_KEY = 'didwa.app-mutations.v1';
const API_BASE_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://app.didwaghana.com').replace(/\/+$/, '');

export interface AppMutation {
  id: string;
  ownerStoreId: string;
  method: string;
  url: string;
  data: unknown;
  status: 'pending' | 'failed';
  error?: string;
}

export interface AppOutboxSnapshot {
  pending: number;
  failed: number;
  syncing: boolean;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: AppMutation[] | null = null;
let queueWrites: Promise<void> = Promise.resolve();
let flushInFlight: Promise<number> | null = null;
let syncing = false;
let autoSyncStop: (() => void) | null = null;
let autoSyncOwner: string | null = null;
let mutationReplayer: ((item: AppMutation) => Promise<void>) | null = null;

function notify() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch (error) {
      console.error('[offline-sync] A status subscriber failed:', error);
    }
  });
}

export function subscribeAppOutbox(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAppMutationReplayer(replayer: (item: AppMutation) => Promise<void>): void {
  mutationReplayer = replayer;
}

function parseData(data: unknown): unknown {
  if (typeof data !== 'string') return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length > 0 && Object.keys(value).every((key) => keys.includes(key));
}

export function isSafeOfflineMutation(method: string, url: string, data: unknown): boolean {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url, API_BASE_URL);
  } catch {
    return false;
  }

  if (parsedUrl.origin !== new URL(API_BASE_URL).origin || parsedUrl.search || parsedUrl.hash) return false;
  const path = parsedUrl.pathname;
  const body = parseData(data);
  const normalizedMethod = method.toUpperCase();

  if (normalizedMethod === 'PATCH' && /^\/api\/mobile\/v1\/products\/[^/]+\/stock$/.test(path)) {
    return isRecord(body) && hasOnlyKeys(body, ['is_active']) && typeof body.is_active === 'boolean';
  }
  if (normalizedMethod === 'PATCH' && /^\/api\/mobile\/v1\/products\/[^/]+\/price$/.test(path)) {
    return isRecord(body) && hasOnlyKeys(body, ['price']) &&
      typeof body.price === 'number' && Number.isFinite(body.price) && body.price >= 0;
  }
  if (normalizedMethod === 'PUT' && /^\/api\/mobile\/v1\/products\/[^/]+$/.test(path)) {
    const allowedKeys = ['name', 'description', 'category', 'price', 'isActive'];
    return isRecord(body) && hasOnlyKeys(body, allowedKeys) &&
      Object.entries(body).every(([key, value]) => key === 'price'
        ? typeof value === 'number' && Number.isFinite(value) && value >= 0
        : typeof value === 'string' || typeof value === 'boolean');
  }
  if (normalizedMethod === 'PATCH' && /^\/api\/mobile\/v1\/variants\/[^/]+\/stock$/.test(path)) {
    return isRecord(body) && hasOnlyKeys(body, ['quantity']) &&
      typeof body.quantity === 'number' && Number.isInteger(body.quantity) && body.quantity >= 0;
  }
  if (normalizedMethod === 'PATCH' && path === '/api/site-settings/profile') {
    const allowedKeys = ['name', 'publicEmail', 'publicPhone', 'whatsappNumber', 'description', 'address'];
    return isRecord(body) && hasOnlyKeys(body, allowedKeys) &&
      Object.values(body).every((value) => typeof value === 'string');
  }
  return false;
}

async function persist(items: AppMutation[]): Promise<void> {
  cache = items;
  await AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(items));
  notify();
}

async function read(): Promise<AppMutation[]> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(OUTBOX_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
      cache = [];
      return cache;
    }
    const safeItems = parsed.filter((item): item is AppMutation =>
      isRecord(item) &&
      typeof item.id === 'string' &&
      typeof item.ownerStoreId === 'string' &&
      typeof item.method === 'string' &&
      typeof item.url === 'string' &&
      isSafeOfflineMutation(item.method, item.url, item.data) &&
      (item.status === 'pending' || item.status === 'failed'),
    );
    cache = safeItems;
    if (safeItems.length !== parsed.length) await AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(safeItems));
    return cache;
  } catch (error) {
    console.error('[offline-sync] Could not read the saved-change queue:', error);
    throw error;
  }
}

function updateQueue(updater: (items: AppMutation[]) => AppMutation[]): Promise<AppMutation[]> {
  const operation = queueWrites.then(async () => {
    const next = updater(await read());
    await persist(next);
    return next;
  });
  queueWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

export async function enqueueMutation(
  item: { method: string; url: string; data?: unknown },
  ownerStoreId: string,
): Promise<string> {
  if (!ownerStoreId || !isSafeOfflineMutation(item.method, item.url, item.data)) {
    throw new Error('This change cannot be safely saved for offline sync.');
  }
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await updateQueue((items) => [...items, {
    id,
    ownerStoreId,
    method: item.method.toUpperCase(),
    url: item.url,
    data: parseData(item.data),
    status: 'pending',
  }]);
  return id;
}

export async function getAppOutboxSnapshot(ownerStoreId: string): Promise<AppOutboxSnapshot> {
  const items = (await read()).filter((item) => item.ownerStoreId === ownerStoreId);
  return {
    pending: items.filter((item) => item.status === 'pending').length,
    failed: items.filter((item) => item.status === 'failed').length,
    syncing,
  };
}

export function isAppOutboxSyncing(): boolean {
  return syncing;
}

function refreshQueriesFor(item: AppMutation) {
  const path = new URL(item.url, API_BASE_URL).pathname;
  const keys = path === '/api/site-settings/profile'
    ? [['store-profile']]
    : [['products'], ['dashboard-full']];
  keys.forEach((queryKey) => {
    queryClient.invalidateQueries({ queryKey }).catch((error) =>
      console.error('[offline-sync] Could not refresh data after a saved change:', error),
    );
  });
}

function setSyncing(value: boolean) {
  if (syncing === value) return;
  syncing = value;
  notify();
}

export function flushAppOutbox(ownerStoreId: string): Promise<number> {
  if (flushInFlight) return flushInFlight;
  flushInFlight = (async () => {
    const items = (await read()).filter((item) =>
      item.ownerStoreId === ownerStoreId && item.status === 'pending',
    );
    if (!items.length) return 0;

    setSyncing(true);
    let synced = 0;
    if (!mutationReplayer) {
      throw new Error('The authenticated API client is not ready to sync saved changes.');
    }

    for (const item of items) {
      try {
        await mutationReplayer(item);
        await updateQueue((current) => current.filter((entry) => entry.id !== item.id));
        refreshQueriesFor(item);
        synced += 1;
      } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 401 || status === 429 || !status || status >= 500) break;
        const message = axios.isAxiosError<{ error?: string }>(error)
          ? error.response?.data?.error || `Could not sync this change (HTTP ${status}).`
          : error instanceof Error ? error.message : 'Could not sync this change.';
        await updateQueue((current) => current.map((entry) =>
          entry.id === item.id ? { ...entry, status: 'failed', error: message } : entry,
        ));
      }
    }
    return synced;
  })().finally(() => {
    setSyncing(false);
    flushInFlight = null;
  });
  return flushInFlight;
}

export async function retryFailedAppMutations(ownerStoreId: string): Promise<number> {
  await updateQueue((items) => items.map((item) =>
    item.ownerStoreId === ownerStoreId && item.status === 'failed'
      ? { ...item, status: 'pending', error: undefined }
      : item,
  ));
  return flushAppOutbox(ownerStoreId);
}

export async function discardFailedAppMutations(ownerStoreId: string): Promise<void> {
  await updateQueue((items) => items.filter((item) =>
    item.ownerStoreId !== ownerStoreId || item.status !== 'failed',
  ));
}

export async function clearAppMutations(ownerStoreId: string): Promise<void> {
  await updateQueue((items) => items.filter((item) => item.ownerStoreId !== ownerStoreId));
}

export function startAppOfflineSync(ownerStoreId: string): () => void {
  if (autoSyncStop && autoSyncOwner === ownerStoreId) return autoSyncStop;
  autoSyncStop?.();
  autoSyncOwner = ownerStoreId;
  const unsubscribe = NetInfo.addEventListener((state) => {
    if (state.isConnected && state.isInternetReachable !== false) {
      void flushAppOutbox(ownerStoreId).catch((error) =>
        console.error('[offline-sync] Could not sync saved changes:', error),
      );
    }
  });
  autoSyncStop = () => {
    unsubscribe();
    if (autoSyncOwner === ownerStoreId) {
      autoSyncStop = null;
      autoSyncOwner = null;
    }
  };
  NetInfo.fetch().then((state) => {
    if (state.isConnected && state.isInternetReachable !== false) {
      return flushAppOutbox(ownerStoreId);
    }
    return 0;
  }).catch((error) => console.error('[offline-sync] Could not check connectivity:', error));
  return autoSyncStop;
}
