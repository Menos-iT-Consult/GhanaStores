import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Text, useTheme } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { queryClient } from '@/queryClient';
import {
  discardFailedAppMutations,
  flushAppOutbox,
  getAppOutboxSnapshot,
  retryFailedAppMutations,
  subscribeAppOutbox,
  type AppOutboxSnapshot,
} from '@/offline/appOutbox';
import { getOutbox, isOutboxSyncing, subscribeOutbox } from '@/offline/posOutbox';
import { CloudSyncLoader } from '@/components/CloudSyncLoader';

interface OfflineSyncIndicatorProps {
  ownerStoreId: string;
}

export function OfflineSyncIndicator({ ownerStoreId }: OfflineSyncIndicatorProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [online, setOnline] = useState<boolean | null>(null);
  const [refreshingQueries, setRefreshingQueries] = useState(false);
  const [appQueue, setAppQueue] = useState<AppOutboxSnapshot>({
    pending: 0,
    failed: 0,
    syncing: false,
  });
  const [posQueue, setPosQueue] = useState({ pending: 0, failed: 0 });
  const [posSyncing, setPosSyncing] = useState(false);

  const refreshQueueState = useCallback(async () => {
    const [appSnapshot, posEntries] = await Promise.all([
      getAppOutboxSnapshot(ownerStoreId),
      getOutbox(ownerStoreId),
    ]);
    setAppQueue(appSnapshot);
    setPosQueue({
      pending: posEntries.filter((entry) => entry.status === 'pending').length,
      failed: posEntries.filter((entry) => entry.status === 'failed').length,
    });
    setPosSyncing(isOutboxSyncing());
  }, [ownerStoreId]);

  useEffect(() => {
    let active = true;
    const applyNetworkState = (state: { isConnected: boolean | null; isInternetReachable: boolean | null }) => {
      if (!active) return;
      const reachable = Boolean(state.isConnected) && state.isInternetReachable !== false;
      setOnline((previous) => {
        if (previous === false && reachable) {
          queryClient.refetchQueries({ type: 'active' }).catch((error) =>
            console.error('[offline-sync] Could not refresh cached screen data:', error),
          );
        }
        return reachable;
      });
    };
    NetInfo.fetch().then(applyNetworkState).catch((error) =>
      console.error('[offline-sync] Could not check network status:', error),
    );
    const unsubscribeNetInfo = NetInfo.addEventListener(applyNetworkState);
    const unsubscribeAppQueue = subscribeAppOutbox(() => {
      refreshQueueState().catch((error) => console.error('[offline-sync] Could not read saved changes:', error));
    });
    const unsubscribePosQueue = subscribeOutbox(() => {
      refreshQueueState().catch((error) => console.error('[offline-sync] Could not read POS queue:', error));
    });
    const unsubscribeQueryCache = queryClient.getQueryCache().subscribe(() => {
      setRefreshingQueries(
        queryClient.getQueryCache().getAll().some((query) => query.state.fetchStatus === 'fetching'),
      );
    });
    refreshQueueState().catch((error) => console.error('[offline-sync] Could not load sync status:', error));
    setRefreshingQueries(
      queryClient.getQueryCache().getAll().some((query) => query.state.fetchStatus === 'fetching'),
    );
    return () => {
      active = false;
      unsubscribeNetInfo();
      unsubscribeAppQueue();
      unsubscribePosQueue();
      unsubscribeQueryCache();
    };
  }, [refreshQueueState]);

  const pending = appQueue.pending + posQueue.pending;
  const failed = appQueue.failed + posQueue.failed;
  const syncing = appQueue.syncing || posSyncing || (online === true && refreshingQueries);
  if (online === null || (online && pending === 0 && failed === 0 && !syncing)) return null;

  const title = !online
    ? 'Offline'
    : syncing
      ? 'Syncing changes'
      : failed > 0
        ? 'Sync needs attention'
        : `${pending} change${pending === 1 ? '' : 's'} waiting`;

  const showQueueActions = () => {
    const details = [
      pending > 0 ? `${pending} saved change${pending === 1 ? '' : 's'} waiting to sync.` : '',
      appQueue.failed > 0 ? `${appQueue.failed} change${appQueue.failed === 1 ? '' : 's'} could not sync.` : '',
      posQueue.failed > 0 ? `${posQueue.failed} POS sale${posQueue.failed === 1 ? '' : 's'} need review in POS.` : '',
      !online ? 'Cached screens remain available while offline.' : '',
    ].filter(Boolean).join('\n\n');
    const actions = appQueue.failed > 0
      ? [
          {
            text: 'Retry changes',
            onPress: () => {
              retryFailedAppMutations(ownerStoreId)
                .then(refreshQueueState)
                .catch((error) => console.error('[offline-sync] Could not retry saved changes:', error));
            },
          },
          {
            text: 'Discard failed',
            style: 'destructive' as const,
            onPress: () => {
              discardFailedAppMutations(ownerStoreId)
                .then(refreshQueueState)
                .catch((error) => console.error('[offline-sync] Could not discard failed changes:', error));
            },
          },
          { text: 'Close', style: 'cancel' as const },
        ]
      : [{ text: 'Close' }];
    Alert.alert('Offline sync status', details, actions);
  };

  return (
    <View pointerEvents="box-none" style={[styles.anchor, { bottom: insets.bottom + 76 }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        onPress={showQueueActions}
        style={({ pressed }) => [
          styles.pill,
          {
            backgroundColor: colors.elevation.level3,
            borderColor: colors.outlineVariant,
            opacity: pressed ? 0.8 : 1,
          },
        ]}
      >
        {syncing && online ? (
          <CloudSyncLoader size={24} />
        ) : (
          <MaterialCommunityIcons
            name={!online ? 'wifi-off' : failed > 0 ? 'cloud-off-outline' : 'cloud-outline'}
            size={18}
            color={!online ? colors.error : failed > 0 ? colors.error : colors.primary}
          />
        )}
        <Text variant="labelSmall" numberOfLines={1} style={{ color: colors.onSurface, fontWeight: '700' }}>
          {title}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', left: 12, zIndex: 30 },
  pill: {
    minHeight: 34,
    maxWidth: 210,
    paddingHorizontal: 10,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    elevation: 3,
  },
});
