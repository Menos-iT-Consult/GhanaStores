import React, { useCallback, useEffect, useRef } from 'react';
import { View, StyleSheet, Image as RNImage } from 'react-native';
import LottieView from 'lottie-react-native';

const ICON_SIZE = 120;
const ANIMATION_SIZE = 220;
const READY_FALLBACK_MS = 1500;
const SPLASH_BG = '#F8FAFC';

/**
 * Full-screen loading screen shown while auth + onboarding state resolve.
 * The native splash is hidden once the bundled Lottie animation has loaded;
 * a static icon remains visible if animation loading fails.
 */
export function DidwaLottieSplash({ onReady }: { onReady?: () => void }): React.JSX.Element {
  const fired = useRef(false);

  const reportReady = useCallback(() => {
    if (fired.current) return;
    fired.current = true;
    onReady?.();
  }, [onReady]);

  useEffect(() => {
    const timer = setTimeout(reportReady, READY_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [reportReady]);

  return (
    <View style={styles.container} accessible accessibilityRole="progressbar" accessibilityLabel="Loading DiDwa">
      <LottieView
        source={require('../../assets/lottie/splash-animation.json')}
        autoPlay
        loop
        onAnimationLoaded={reportReady}
        resizeMode="contain"
        style={styles.animation}
      />
      <RNImage
        source={require('../../assets/icon.png')}
        style={styles.icon}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: SPLASH_BG,
    alignItems: 'center',
    justifyContent: 'center',
  },
  animation: {
    position: 'absolute',
    width: ANIMATION_SIZE,
    height: ANIMATION_SIZE,
  },
  icon: {
    width: ICON_SIZE,
    height: ICON_SIZE,
  },
});
