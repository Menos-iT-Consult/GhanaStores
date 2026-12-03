import { useEffect, useState } from 'react';
import NetInfo from '@react-native-community/netinfo';
import { useAuth } from '@/auth/AuthProvider';
import {
  countByStatus,
  flushOutbox,
  getOutbox,
  startOutboxAutoSync,
  subscribeOutbox,
} from './posOutbox';
import type { PosOutboxEntry } from '@/types';

export interface PosSyncStatus {
  ownerStoreId: string;
  /** Device currently has a usable connection (null until NetInfo answers). */
  online: boolean | null;
  entries: PosOutboxEntry[];
  pending: number;
  failed: number;
  /** Force a flush now (pull-to-refresh / retry button). */
  flush: () => Promise<{ synced: number; failed: number }>;
}

/**
 * Live view of connectivity + the offline sale queue for the POS header and
 * the dashboard's ops alerts. Starts the global auto-sync listener on mount.
 */
export function usePosSync(): PosSyncStatus {
  const { session } = useAuth();
  const ownerStoreId = session?.user.storeId ?? '';
  const [online, setOnline] = useState<boolean | null>(null);
  const [entries, setEntries] = useState<PosOutboxEntry[]>([]);

  useEffect(() => {
    // Global singleton: intentionally NOT stopped on unmount — every screen
    // that mounts this hook keeps sharing one NetInfo flush listener.
    if (!ownerStoreId) return undefined;
    startOutboxAutoSync(ownerStoreId);
    const unsubNet = NetInfo.addEventListener((state) => {
      setOnline(Boolean(state.isConnected) && state.isInternetReachable !== false);
    });
    const unsubOutbox = subscribeOutbox(() => {
      getOutbox(ownerStoreId).then(setEntries).catch((error) =>
        console.error('[offline-pos] Could not read saved sales:', error),
      );
    });
    getOutbox(ownerStoreId).then(setEntries).catch((error) =>
      console.error('[offline-pos] Could not read saved sales:', error),
    );
    return () => {
      unsubNet();
      unsubOutbox();
    };
  }, [ownerStoreId]);

  return {
    ownerStoreId,
    online,
    entries,
    pending: countByStatus(entries, 'pending'),
    failed: countByStatus(entries, 'failed'),
    flush: () => flushOutbox(ownerStoreId),
  };
}
