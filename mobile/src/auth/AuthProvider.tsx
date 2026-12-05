import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import * as SecureStore from 'expo-secure-store';
import {
  apiErrorMessage,
  clearSession,
  currentRefreshToken,
  loadStoredSession,
  setCurrentStoreId,
  setUnauthorizedHandler,
  storeSession,
  currentStoreId,
} from '@/api/client';
import * as endpoints from '@/api/endpoints';
import { isTwoFactorChallenge, type LoginResult, type MobileUser, type Session, type StoreMeta } from '@/types';
import { unregisterDeviceForPush } from '@/services/pushNotifications';
import { clearWidgetSnapshot } from '@/widgets/snapshot';
import { clearBiometricLockPreference } from '@/services/biometricService';
import { clearQueryCache } from '@/queryClient';
import { clearAppMutations } from '@/offline/appOutbox';
import { clearOutbox as clearPosOutbox } from '@/offline/posOutbox';

/**
 * Session + auth state for the seller app. Credentials (access + refresh
 * tokens) live in SecureStore; the axios client reads them. On app boot we
 * restore any stored session; if the refresh token is gone or the server later
 * rejects it, the user is signed out and bounced to the login screen.
 */

interface AuthState {
  status: 'loading' | 'signedOut' | 'signedIn';
  session: Session | null;
  store: StoreMeta | null;
}

interface AuthContextValue extends AuthState {
  restoreError: string | null;
  clearRestoreError: () => void;
  signIn: (email: string, password: string) => Promise<LoginResult>;
  completeTwoFactor: (challenge: string, code: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Keep the session meta (context + SecureStore) in sync after a store rename. */
  updateStoreName: (name: string) => Promise<void>;
  /** Keep updated account contacts synchronized after verified changes. */
  updateStoreContacts: (email: string, phone: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const BOOTSTRAP_KEY = 'didwa.session_meta';

async function saveSessionMeta(session: Session) {
  await SecureStore.setItemAsync(
    BOOTSTRAP_KEY,
    JSON.stringify({ user: session.user, store: session.store }),
  );
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading', session: null, store: null });
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const applySession = useCallback(async (session: Session) => {
    await storeSession(session.token, session.refreshToken, session.user.storeId);
    await saveSessionMeta(session);
    setRestoreError(null);
    setState({ status: 'signedIn', session, store: session.store });
  }, []);

  const clearRestoreError = useCallback(() => setRestoreError(null), []);

  const signOut = useCallback(async () => {
    const ownerStoreId = currentStoreId();
    if (ownerStoreId) {
      await clearAppMutations(ownerStoreId).catch((error) =>
        console.warn('[mobile-auth] Could not clear queued changes during sign-out:', error),
      );
      await clearPosOutbox(ownerStoreId).catch((error) =>
        console.warn('[mobile-auth] Could not clear the POS queue during sign-out:', error),
      );
    }
    // Detach this device's push token FIRST (while the access token is still
    // valid) so a logged-out phone stops receiving the store's notifications.
    await unregisterDeviceForPush().catch((error) =>
      console.warn('[push] Could not unregister this device during sign-out:', error),
    );
    const rt = currentRefreshToken();
    if (rt) await endpoints.logout(rt).catch(() => undefined);
    await clearSession();
    await clearQueryCache();
    // Drop the cached store numbers so the home-screen widget falls back to
    // its "open the app to sync" empty state instead of stale figures.
    await clearWidgetSnapshot();
    await SecureStore.deleteItemAsync(BOOTSTRAP_KEY).catch(() => undefined);
    await clearBiometricLockPreference().catch(() => undefined);
    setState({ status: 'signedOut', session: null, store: null });
  }, []);

  // Any unrecoverable 401 (refresh failed) signs the user out globally.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const ownerStoreId = currentStoreId();
      void (async () => {
        await clearSession().catch((error) =>
          console.error('[mobile-auth] Could not clear expired session tokens:', error),
        );
        await clearQueryCache().catch((error) =>
          console.error('[mobile-auth] Could not clear cached data after session expiry:', error),
        );
        if (ownerStoreId) {
          await clearAppMutations(ownerStoreId).catch((error) =>
            console.error('[mobile-auth] Could not clear queued changes after session expiry:', error),
          );
          await clearPosOutbox(ownerStoreId).catch((error) =>
            console.error('[mobile-auth] Could not clear the POS queue after session expiry:', error),
          );
        }
        await SecureStore.deleteItemAsync(BOOTSTRAP_KEY).catch((error) =>
          console.error('[mobile-auth] Could not clear restored session metadata:', error),
        );
      })();
      setState((prev) => (prev.status === 'signedIn' ? { status: 'signedOut', session: null, store: null } : prev));
    });
    return () => setUnauthorizedHandler(() => undefined);
  }, []);

  // Restore session on boot from SecureStore.
  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      try {
        const { accessToken, refreshToken, storeId: persistedStoreId } = await loadStoredSession();
        if (!refreshToken) {
          if (active) setState({ status: 'signedOut', session: null, store: null });
          return;
        }
        const metaRaw = await SecureStore.getItemAsync(BOOTSTRAP_KEY);
        let store: StoreMeta | null = null;
        let user: MobileUser | null = null;
        try {
          const parsed = JSON.parse(metaRaw || '{}');
          store = parsed.store ?? null;
          user = parsed.user ?? null;
        } catch {
          store = null;
          user = null;
        }
        if (!active) return;
        if (user?.storeId && !persistedStoreId) {
          await setCurrentStoreId(user.storeId);
        }
        if (accessToken && store && user) {
          setState({
            status: 'signedIn',
            session: { token: accessToken, refreshToken, user, store } as Session,
            store,
          });
        } else {
          // Have a refresh token but no access token yet -> let the API client
          // refresh on the first authenticated call. Optimistically show signed-in.
          if (store && user) {
            setState({
              status: 'signedIn',
              session: { token: '', refreshToken, user, store } as Session,
              store,
            });
          } else {
            setState({ status: 'signedOut', session: null, store: null });
          }
        }
      } catch (error) {
        console.error('[mobile-auth] Could not restore the saved session:', error);
        if (active) {
          setRestoreError('We could not restore your saved session. Please sign in again.');
          setState({ status: 'signedOut', session: null, store: null });
        }
      }
    };
    void restoreSession();
    return () => { active = false; };
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<LoginResult> => {
      const result = await endpoints.login(email, password);
      if (isTwoFactorChallenge(result)) return result;
      await applySession(result as Session);
      return result;
    },
    [applySession],
  );

  const completeTwoFactor = useCallback(
    async (challenge: string, code: string) => {
      const result = await endpoints.loginTwoFactor(challenge, code);
      await applySession(result as Session);
    },
    [applySession],
  );

  // Rename parity with the web dashboard: once PATCH /api/site-settings/name
  // succeeds, mirror the new name into context + SecureStore so the greeting,
  // widget snapshot and next cold boot all agree.
  const updateStoreName = useCallback(async (name: string) => {
    setState((prev) => {
      if (!prev.store || !prev.session) return prev;
      const store = { ...prev.store, name };
      const session = { ...prev.session, store };
      void saveSessionMeta(session);
      return { ...prev, store, session };
    });
  }, []);

  const updateStoreContacts = useCallback(async (email: string, phone: string) => {
    setState((prev) => {
      if (!prev.store || !prev.session) return prev;
      const store = { ...prev.store, email, phone };
      const session = { ...prev.session, store };
      void saveSessionMeta(session);
      return { ...prev, store, session };
    });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...state,
      restoreError,
      clearRestoreError,
      signIn,
      completeTwoFactor,
      signOut,
      updateStoreName,
      updateStoreContacts,
    }),
    [state, restoreError, clearRestoreError, signIn, completeTwoFactor, signOut, updateStoreName, updateStoreContacts],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}
