// From Uiverse.io by andrew-manzyk - https://uiverse.io/andrew-manzyk/unlucky-mouse-21
// MIT License, Copyright (c) andrew-manzyk (Andrew Manzyk)
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { ClipPath, Defs, G, LinearGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import Animated, {
  Easing,
  interpolate,
  useAnimatedProps,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

const WIDTH = 292;
const HEIGHT = 40;
const SEGMENT_WIDTH = WIDTH / 9;
const AnimatedGroup = Animated.createAnimatedComponent(G);
const AnimatedRect = Animated.createAnimatedComponent(Rect);

const SEGMENTS = [
  { fontSize: 17, color: 'gradient-1' },
  { fontSize: 20, color: 'gradient-2' },
  { fontSize: 24, color: 'gradient-3' },
  { fontSize: 27, color: 'gradient-4' },
  { fontSize: 30, color: 'text' },
  { fontSize: 27, color: 'gradient-5' },
  { fontSize: 24, color: 'gradient-6' },
  { fontSize: 20, color: 'gradient-7' },
  { fontSize: 17, color: 'gradient-8' },
];

function useMovingTextProps(progress: SharedValue<number>, reduceMotion: boolean) {
  return useAnimatedProps(() => ({
    transform: `translate(${reduceMotion ? 0 : interpolate(progress.value, [0, 1], [-WIDTH, WIDTH])} 0)`,
  }));
}

function useWobbleProps(progress: SharedValue<number>, reduceMotion: boolean) {
  return useAnimatedProps(() => ({
    transform: `translate(${reduceMotion ? 0 : interpolate(progress.value, [0, 1], [-38, 38])} 0)`,
  }));
}

export interface ScrollingLoaderProps {
  size?: number;
  color?: string;
  shadowColor?: string;
  label?: string;
}

export function ScrollingLoader({
  size = 24,
  color = '#FFFFFF',
  shadowColor = '#AAAAAA',
  label = 'Loading',
}: ScrollingLoaderProps) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const lineProgress = useSharedValue(0);
  const id = React.useId().replace(/:/g, '');

  useEffect(() => {
    if (reduceMotion) {
      progress.value = 0;
      lineProgress.value = 0;
      return;
    }
    progress.value = withRepeat(withTiming(1, { duration: 2000, easing: Easing.linear }), -1, false);
    lineProgress.value = withRepeat(withTiming(1, { duration: 2000, easing: Easing.inOut(Easing.cubic) }), -1, true);
  }, [lineProgress, progress, reduceMotion]);

  const textProps = useMovingTextProps(progress, reduceMotion);
  const lineProps = useWobbleProps(lineProgress, reduceMotion);
  const width = size * (WIDTH / HEIGHT);

  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={[styles.root, { width, height: size }]}
    >
      <Svg width={width} height={size} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden>
        <Defs>
          {Array.from({ length: 8 }, (_, index) => {
            const gradientIndex = index + 1;
            const from = gradientIndex <= 4 ? color : shadowColor;
            const to = gradientIndex <= 4 ? shadowColor : color;
            const starts = [4, 9, 15, 20, 29, 34, 39, 45];
            const ends = [7, 13, 18, 23, 32, 37, 42, 48];
            return (
              <LinearGradient
                key={gradientIndex}
                id={`${id}-gradient-${gradientIndex}`}
                x1="0%"
                y1="0%"
                x2="200%"
                y2="0%"
              >
                <Stop offset={`${starts[index]}%`} stopColor={from} />
                <Stop offset={`${ends[index]}%`} stopColor={to} />
              </LinearGradient>
            );
          })}
          {SEGMENTS.map((_, index) => (
            <ClipPath key={index} id={`${id}-clip-${index}`}>
              <Rect x={SEGMENT_WIDTH * index} y="0" width={SEGMENT_WIDTH + 1} height={HEIGHT} />
            </ClipPath>
          ))}
        </Defs>
        <AnimatedGroup animatedProps={textProps}>
          {SEGMENTS.map((segment, index) => (
            <SvgText
              key={index}
              x={WIDTH / 2}
              y="31"
              textAnchor="middle"
              fontSize={segment.fontSize}
              fontWeight="900"
              fill={segment.color === 'text' ? color : `url(#${id}-${segment.color})`}
              clipPath={`url(#${id}-clip-${index})`}
            >
              Loading
            </SvgText>
          ))}
        </AnimatedGroup>
        <Rect x={WIDTH * 0.25} y="37" width={WIDTH * 0.5} height="2" rx="1" fill={color} opacity="0.3" />
        <AnimatedRect
          animatedProps={lineProps}
          x={WIDTH * 0.25}
          y="37"
          width={WIDTH * 0.5}
          height="2"
          rx="1"
          fill={color}
        />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
});
