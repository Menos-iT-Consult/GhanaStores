import React, { useCallback, useRef, useState } from 'react';
import { FlatList, Image, ImageBackground, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text, useTheme } from 'react-native-paper';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useRouter } from 'expo-router';
import { ONBOARDING_SLIDES, type OnboardingSlide } from '@/onboarding/slides';
import { OnboardingDots } from '@/onboarding/OnboardingDots';
import { setOnboarded } from '@/onboarding/onboarded';

/** Feature-led first-run carousel with locally bundled merchant and product photos. */
export default function WelcomeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const listRef = useRef<FlatList<OnboardingSlide>>(null);
  const [index, setIndex] = useState(0);
  const isLast = index === ONBOARDING_SLIDES.length - 1;
  const heroHeight = Math.max(230, Math.min(height * 0.43, 400));
  const titleSize = width >= 720 ? 32 : 28;
  const bodySize = width >= 720 ? 17 : 15;

  const goToLogin = useCallback(() => {
    void setOnboarded().finally(() => router.replace('/(auth)/login'));
  }, [router]);

  const goNext = useCallback(() => {
    if (isLast) {
      goToLogin();
      return;
    }
    listRef.current?.scrollToIndex({ index: index + 1, animated: true });
  }, [index, isLast, goToLogin]);

  const goToSlide = useCallback((i: number) => {
    listRef.current?.scrollToIndex({ index: i, animated: true });
  }, []);

  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60 }).current;
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: { index?: number | null }[] }) => {
      const first = viewableItems[0];
      if (first?.index != null) setIndex(first.index);
    },
  ).current;

  const renderItem = useCallback(
    ({ item }: { item: OnboardingSlide }) => (
      <View style={[styles.slide, { width }]}>
        <ImageBackground
          source={item.image}
          style={[styles.hero, { height: heroHeight }]}
          imageStyle={styles.heroImage}
          resizeMode="cover"
          accessible={false}
        >
          <View pointerEvents="none" style={styles.imageTint} />
          <View style={styles.heroHeader}>
            <View style={styles.featureBadge}>
              <MaterialCommunityIcons name={item.icon} size={16} color="#FFFFFF" />
              <Text style={styles.featureBadgeText}>{item.eyebrow}</Text>
            </View>
            <Text style={styles.slideNumber}>{String(index + 1).padStart(2, '0')} / 03</Text>
          </View>
          <View style={styles.featurePanel}>
            <Text style={styles.featureCaption}>BUILT INTO YOUR SELLER APP</Text>
            <View style={styles.featureList}>
              {item.features.map((feature) => (
                <View key={feature} style={styles.featureChip}>
                  <Text style={styles.featureChipText}>{feature}</Text>
                </View>
              ))}
            </View>
          </View>
        </ImageBackground>
        <View style={styles.copy}>
          <Text style={styles.eyebrow}>{item.eyebrow}</Text>
          <Text style={[styles.title, { fontSize: titleSize }]}>{item.title}</Text>
          <Text style={[styles.body, { fontSize: bodySize }]}>{item.body}</Text>
        </View>
      </View>
    ),
    [width, heroHeight, titleSize, bodySize, index],
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <View style={styles.brandLockup}>
          <Image source={require('../../assets/icon.png')} style={styles.brandIcon} resizeMode="contain" />
          <Text style={styles.brand}>DiDwa <Text style={styles.brandSeller}>SELLER</Text></Text>
        </View>
        {!isLast ? (
          <Pressable onPress={goToLogin} hitSlop={12} accessibilityRole="button" style={styles.skipButton}>
            <Text style={styles.skip}>Skip</Text>
          </Pressable>
        ) : null}
      </View>

      <FlatList
        ref={listRef}
        data={ONBOARDING_SLIDES}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={onViewableItemsChanged}
      />

      <View style={styles.footer}>
        <OnboardingDots count={ONBOARDING_SLIDES.length} activeIndex={index} color="#79AFFF" />
        <Pressable
          onPress={goNext}
          accessibilityRole="button"
          accessibilityLabel={isLast ? 'Get started' : 'Next'}
          style={({ pressed }) => [styles.cta, { backgroundColor: colors.primary }, pressed && styles.ctaPressed]}
        >
          <Text variant="titleMedium" style={[styles.ctaText, { color: colors.onPrimary }]}>
            {isLast ? 'Get Started' : 'Next'}
          </Text>
        </Pressable>
        {!isLast ? (
          <Pressable onPress={() => goToSlide(ONBOARDING_SLIDES.length - 1)} hitSlop={8} style={styles.allset}>
            <Text style={styles.allsetText}>I've seen this before</Text>
          </Pressable>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B1120' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 8,
  },
  brandLockup: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  brandIcon: { width: 30, height: 30, borderRadius: 9 },
  brand: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', letterSpacing: 0.7 },
  brandSeller: { color: '#9AA9C1', fontSize: 10, letterSpacing: 1.4 },
  skipButton: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.09)' },
  skip: { color: '#D8E1EF', fontSize: 13, fontWeight: '700' },
  slide: { flex: 1, justifyContent: 'center', paddingHorizontal: 20, paddingBottom: 10 },
  hero: { width: '100%', justifyContent: 'space-between', overflow: 'hidden', borderRadius: 26, backgroundColor: '#1E293B' },
  heroImage: { borderRadius: 26 },
  imageTint: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(5, 12, 24, 0.14)' },
  heroHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 },
  featureBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 18, backgroundColor: 'rgba(9, 17, 31, 0.72)' },
  featureBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  slideNumber: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 1.4, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 16, overflow: 'hidden', backgroundColor: 'rgba(9, 17, 31, 0.58)' },
  featurePanel: { margin: 12, padding: 14, borderRadius: 18, backgroundColor: 'rgba(9, 17, 31, 0.78)' },
  featureCaption: { color: '#A8C9FF', fontSize: 9, fontWeight: '800', letterSpacing: 1.4, marginBottom: 10 },
  featureList: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  featureChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)', backgroundColor: 'rgba(255,255,255,0.09)' },
  featureChipText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  copy: { paddingTop: 18 },
  eyebrow: { color: '#79AFFF', fontSize: 10, fontWeight: '800', letterSpacing: 1.5, marginBottom: 8 },
  title: { color: '#FFFFFF', fontWeight: '900', letterSpacing: -0.5, lineHeight: 34 },
  body: { color: '#B5C0D0', marginTop: 9, lineHeight: 22 },
  footer: { alignItems: 'center', paddingHorizontal: 24, paddingTop: 4, paddingBottom: 12 },
  cta: {
    marginTop: 20,
    width: '100%',
    maxWidth: 480,
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
  },
  ctaPressed: { opacity: 0.85 },
  ctaText: { fontWeight: '800' },
  allset: { marginTop: 12, padding: 4 },
  allsetText: { color: '#99A6BA', fontSize: 12 },
});
