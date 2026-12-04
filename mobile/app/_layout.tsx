import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import { PaperProvider, useTheme } from 'react-native-paper';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { Stack, usePathname, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { AuthProvider, useAuth } from '@/auth/AuthProvider';
import { clearQueryCache, hydrateQueryCache, queryClient } from '@/queryClient';
import { ThemeProvider, useThemeMode } from '@/theme/ThemeContext';
import {
  addNotificationResponseListener,
  addPushTokenRefreshListener,
  clearLastNotificationTap,
  getLastNotificationTap,
  registerDeviceForPush,
  routeForNotification,
} from '@/services/pushNotifications';
import { hasOnboarded } from '@/onboarding/onboarded';
import { DidwaLottieSplash } from '@/components/DidwaLottieSplash';
import { AppLockOverlay } from '@/components/AppLockOverlay';
import { isBiometricLockEnabled } from '@/services/biometricService';
import { useMotionScreenOptions } from '@/navigation/useMotionScreenOptions';
import { DiDwaAiSheet } from '@/components/ai/DiDwaAiSheet';
import { OfflineSyncIndicator } from '@/components/OfflineSyncIndicator';
import { startAppOfflineSync } from '@/offline/appOutbox';
import { startOutboxAutoSync } from '@/offline/posOutbox';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);

/**
 * Root navigator. The Stack is ALWAYS mounted — even while auth/onboarding
 * are still resolving; the Lottie splash rides on top as an overlay instead of
 * replacing it.
 *
 * That is the cold-launch fix: previously the Stack mounted only after the
 * gate resolved, and with no `app/index.tsx` there was no initial route to
 * match, so the first render had nothing to show while the initial
 * `router.replace` raced the mount (blank screen until the app was reopened).
 * The same mid-session unmount/remount is what made the Settings gear open a
 * blank page — the navigation state the push came from had been torn down.
 *
 * Entry routing hangs off the root `index` route: while pathname is `/`, pick
 * the destination once auth + onboarding are known.
 */
function RootNavigator() {
  const { status, session } = useAuth();
  const screenOptions = useMotionScreenOptions();
  const router = useRouter();
  const pathname = usePathname();
  const segments = useSegments();
  const splashHidden = useRef(false);
  const splashHideInFlight = useRef(false);
  const prevStatus = useRef(status);
  const lastHandledNotificationId = useRef<string | null>(null);
  const [splashPainted, setSplashPainted] = useState(false);
  const [splashMinimumElapsed, setSplashMinimumElapsed] = useState(false);
  const [pendingNotificationRoute, setPendingNotificationRoute] = useState<string | null>(null);
  // null = still checking whether onboarding has been seen on this device.
  const [onboarded, setOnboardedState] = useState<boolean | null>(null);
  // App lock state
  const [isLocked, setIsLocked] = useState(false);
  const [lockChecked, setLockChecked] = useState(false);
  const appStateRef = useRef(AppState.currentState);

  useEffect(() => {
    if (status !== 'signedIn' || !session) return undefined;
    const stopAppSync = startAppOfflineSync(session.user.storeId);
    const stopPosSync = startOutboxAutoSync(session.user.storeId);
    return () => {
      stopAppSync();
      stopPosSync();
    };
  }, [status, session?.user.storeId]);

  useEffect(() => {
    hasOnboarded()
      .then(setOnboardedState)
      .catch(() => setOnboardedState(false));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSplashMinimumElapsed(true), 1400);
    return () => clearTimeout(timer);
  }, []);

  /* ----------------------------- App lock ----------------------------- */

  // Cold start: check the biometric lock preference once auth is known.
  useEffect(() => {
    let active = true;
    if (status === 'loading') return () => { active = false; };
    if (status === 'signedOut') {
      setIsLocked(false);
      setLockChecked(true);
      return () => { active = false; };
    }

    setLockChecked(false);
    const checkLock = async () => {
      try {
        const enabled = await isBiometricLockEnabled();
        if (active && enabled) setIsLocked(true);
      } catch (error) {
        console.error('[mobile-auth] Could not read the app-lock preference:', error);
      } finally {
        if (active) setLockChecked(true);
      }
    };
    void checkLock();
    return () => { active = false; };
  }, [status]);

  // Foreground transition: re-lock when the app returns from background/inactive.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', async (nextState) => {
      const wasBackgrounded = appStateRef.current.match(/inactive|background/);
      if (wasBackgrounded && nextState === 'active' && status === 'signedIn') {
        try {
          if (await isBiometricLockEnabled()) setIsLocked(true);
        } catch (error) {
          console.error('[mobile-auth] Could not check the app-lock preference:', error);
        }
      }
      appStateRef.current = nextState;
    });
    return () => subscription.remove();
  }, [status]);

  const ready = status !== 'loading' && onboarded !== null && lockChecked;
  // Keep the splash up while boot is unresolved AND until the entry route has
  // been replaced, so the real destination is mounted before it lifts.
  const showSplash = !ready || pathname === '/' || !splashPainted || !splashMinimumElapsed;

  const hideNativeSplash = useCallback(() => {
    if (splashHidden.current || splashHideInFlight.current) return;
    splashHideInFlight.current = true;
    SplashScreen.hideAsync()
      .then(() => {
        splashHidden.current = true;
      })
      .catch((error) => {
        console.error('[mobile-startup] Could not hide the native splash:', error);
      })
      .finally(() => {
        splashHideInFlight.current = false;
      });
  }, []);

  // Hide the native splash as soon as the animated overlay is ready. Waiting
  // for auth and route resolution can leave Android stuck on its static splash
  // when a signed-in screen fails during startup.
  useEffect(() => {
    if (splashPainted) hideNativeSplash();
  }, [splashPainted, hideNativeSplash]);

  // Never leave the native splash covering a stalled or failed JS startup.
  useEffect(() => {
    const timer = setTimeout(hideNativeSplash, 2500);
    return () => clearTimeout(timer);
  }, [hideNativeSplash]);

  // Entry redirect from the root index route: signed in -> dashboard; otherwise
  // welcome (new device) or login. Never fires off `/`, so a mid-session auth
  // change cannot yank the user out of the screen they are on.
  useEffect(() => {
    if (!ready || pathname !== '/') return;
    if (status === 'signedIn') router.replace('/(tabs)/dashboard');
    if (status === 'signedOut') router.replace(onboarded ? '/(auth)/login' : '/(auth)/welcome');
  }, [ready, pathname, status, onboarded, router]);

  // Expo URL pathnames omit route-group names. Use route segments to detect
  // the auth group so successful login and 2FA always leave the auth screens.
  useEffect(() => {
    if (status !== 'signedIn' || !ready) return;
    if (segments[0] === '(auth)') router.replace('/(tabs)/dashboard');
  }, [status, ready, segments, router]);

  // Mid-session sign-out (explicit, or a hard 401) leaves whatever screen is
  // open — the entry route is long gone by then.
  useEffect(() => {
    if (prevStatus.current === 'signedIn' && status === 'signedOut') {
      router.replace(onboarded ? '/(auth)/login' : '/(auth)/welcome');
    }
    prevStatus.current = status;
  }, [status, onboarded, router]);

  const handleNotificationTap = useCallback((tap: { id: string; data: Record<string, unknown> }) => {
    if (lastHandledNotificationId.current === tap.id) return;
    lastHandledNotificationId.current = tap.id;
    const route = routeForNotification(tap.data);
    setPendingNotificationRoute(route);
    if (!route) {
      clearLastNotificationTap().catch((error) =>
        console.warn('[push] Could not clear an unsupported notification response:', error),
      );
    }
  }, []);

  // Subscribe before auth resolves so a cold-start notification tap is not
  // lost. Keep its route queued until the signed-in destination is mounted.
  useEffect(() => {
    const sub = addNotificationResponseListener(handleNotificationTap);
    getLastNotificationTap()
      .then((tap) => {
        if (tap) handleNotificationTap(tap);
      })
      .catch((error) => console.error('[push] Could not read the launch notification:', error));
    return () => sub.remove();
  }, [handleNotificationTap]);

  useEffect(() => {
    const route = pendingNotificationRoute;
    if (!route || status !== 'signedIn' || !ready || pathname === '/' || isLocked) return;
    setPendingNotificationRoute(null);
    router.push(route as never);
    clearLastNotificationTap().catch((error) =>
      console.warn('[push] Could not clear the handled notification response:', error),
    );
  }, [pendingNotificationRoute, status, ready, pathname, isLocked, router]);

  // Register on sign-in without interrupting the seller with an unexpected
  // permission prompt. Permission can be enabled explicitly from Settings.
  useEffect(() => {
    if (status !== 'signedIn') return;
    registerDeviceForPush().catch((error) =>
      console.warn('[push] Could not register this device:', error),
    );
    const tokenSub = addPushTokenRefreshListener();
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        registerDeviceForPush().catch((error) =>
          console.warn('[push] Could not refresh this device registration:', error),
        );
      }
    });
    return () => {
      tokenSub.remove();
      appStateSub.remove();
    };
  }, [status]);

  const markSplashPainted = useCallback(() => setSplashPainted(true), []);

  return (
    <>
      <Stack screenOptions={screenOptions}>
        <Stack.Screen name="index" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="+not-found" />
      </Stack>
      {isLocked ? (
        <AppLockOverlay
          isLocked={true}
          onUnlock={() => setIsLocked(false)}
        />
      ) : null}
      {showSplash ? (
        <View style={StyleSheet.absoluteFill}>
          <DidwaLottieSplash onReady={markSplashPainted} />
        </View>
      ) : null}
      {ready && status === 'signedIn' && !isLocked && !showSplash &&
        !['dashboard', 'products', 'pos', 'orders', 'customers'].includes(String(segments[0])) ? (
        <DiDwaAiDock inTabs={false} />
      ) : null}
      {ready && status === 'signedIn' && session && !isLocked && !showSplash ? (
        <OfflineSyncIndicator ownerStoreId={session.user.storeId} />
      ) : null}
    </>
  );
}

function DiDwaAiDock({ inTabs }: { inTabs: boolean }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [visible, setVisible] = useState(false);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open DiDwa AI"
        onPress={() => setVisible(true)}
        style={({ pressed }) => [
          styles.aiButton,
          {
            right: 16,
            bottom: insets.bottom + (inTabs ? 44 : 16),
            backgroundColor: colors.primary,
            opacity: pressed ? 0.84 : 1,
          },
        ]}
      >
        <MaterialCommunityIcons name="robot-outline" size={26} color={colors.onPrimary} />
      </Pressable>
      <DiDwaAiSheet visible={visible} onDismiss={() => setVisible(false)} />
    </>
  );
}

/** Applies the active Paper theme and a contrasting device status bar. */
function ThemedProviders({ children }: { children: React.ReactNode }) {
  const { theme, isDark } = useThemeMode();
  return (
    <PaperProvider theme={theme}>
      <StatusBar
        style="light"
        backgroundColor={isDark ? '#0B1120' : '#0066FF'}
        translucent={false}
      />
      {children}
    </PaperProvider>
  );
}

const styles = StyleSheet.create({
  aiButton: {
    position: 'absolute',
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.24,
    shadowRadius: 10,
    elevation: 8,
    zIndex: 20,
  },
});

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ThemedProviders>
          <AuthProvider>
            <CachedRootLayout />
          </AuthProvider>
        </ThemedProviders>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function CachedRootLayout() {
  const [cacheReady, setCacheReady] = useState(false);

  useEffect(() => {
    let active = true;
    hydrateQueryCache().finally(() => {
      if (active) setCacheReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  return cacheReady ? <RootNavigator /> : <View style={StyleSheet.absoluteFill} />;
}
