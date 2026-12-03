// From Uiverse.io by andrew-manzyk - https://uiverse.io/andrew-manzyk/smart-ladybug-8
// MIT License, Copyright (c) andrew-manzyk (Andrew Manzyk)
import React, { useEffect, useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, Mask, Path, Polygon, Rect } from 'react-native-svg';
import Animated, {
  Easing,
  interpolate,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedGroup = Animated.createAnimatedComponent(G);
const LINES = Array.from({ length: 21 }, (_, index) => -40 + index * 9);

function useBubbleProps(value: SharedValue<number>) {
  return useAnimatedProps(() => {
    const progress = value.value;
    return {
      cx: progress < 0.5
        ? interpolate(progress, [0, 0.5], [20, 50])
        : interpolate(progress, [0.5, 1], [50, 80]),
      cy: progress < 0.5
        ? interpolate(progress, [0, 0.5], [60, 45])
        : interpolate(progress, [0.5, 1], [45, 60]),
      r: progress < 0.5
        ? interpolate(progress, [0, 0.5], [15, 20])
        : interpolate(progress, [0.5, 1], [20, 15]),
    };
  });
}

export function CloudSyncLoader({ size = 28 }: { size?: number }) {
  const suffix = useId().replace(/:/g, '');
  const shapesMask = `cloud-shapes-${suffix}`;
  const clippingMask = `cloud-clipping-${suffix}`;
  const firstBubble = useSharedValue(0);
  const secondBubble = useSharedValue(0);
  const thirdBubble = useSharedValue(0);
  const rotation = useSharedValue(0);
  const linePosition = useSharedValue(0);

  useEffect(() => {
    firstBubble.value = withRepeat(withTiming(1, { duration: 2000, easing: Easing.linear }), -1, false);
    secondBubble.value = withDelay(667, withRepeat(withTiming(1, { duration: 2000, easing: Easing.linear }), -1, false));
    thirdBubble.value = withDelay(1333, withRepeat(withTiming(1, { duration: 2000, easing: Easing.linear }), -1, false));
    rotation.value = withRepeat(withTiming(360, { duration: 1000, easing: Easing.linear }), -1, false);
    linePosition.value = withRepeat(withTiming(1, { duration: 752, easing: Easing.linear }), -1, true);
  }, [firstBubble, secondBubble, thirdBubble, linePosition, rotation]);

  const circleProps1 = useBubbleProps(firstBubble);
  const circleProps2 = useBubbleProps(secondBubble);
  const circleProps3 = useBubbleProps(thirdBubble);
  const rotationProps = useAnimatedProps(() => ({
    transform: `rotate(${rotation.value} 50 72.8938)`,
  }));
  const lineProps = useAnimatedProps(() => ({
    transform: `translate(0 ${interpolate(linePosition.value, [0, 1], [-10, 8])})`,
  }));

  return (
    <View accessible={false} style={[styles.container, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <Mask id={shapesMask}>
            <G fill="#fff">
              <Polygon points="50 37.5 80 75 20 75 50 37.5" />
              <Circle cx="20" cy="60" r="15" />
              <Circle cx="80" cy="60" r="15" />
              <G>
                <AnimatedCircle animatedProps={circleProps1} />
                <AnimatedCircle animatedProps={circleProps2} />
                <AnimatedCircle animatedProps={circleProps3} />
              </G>
            </G>
          </Mask>
          <Mask id={clippingMask} maskUnits="userSpaceOnUse">
            <G transform="rotate(-65 50 50)">
              <AnimatedGroup animatedProps={lineProps} mask={`url(#${shapesMask})`} stroke="#fff">
                {LINES.map((y) => (
                  <Line key={y} x1="-50" y1={y} x2="150" y2={y} strokeWidth="5" />
                ))}
              </AnimatedGroup>
            </G>
          </Mask>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" mask={`url(#${clippingMask})`} fill="#4387f4" />
        <AnimatedGroup animatedProps={rotationProps} fill="#80b1ff">
          <Path d="M33.52,68.12 C35.02,62.8 39.03,58.52 44.24,56.69 C49.26,54.93 54.68,55.61 59.04,58.4 C59.04,58.4 56.24,60.53 56.24,60.53 C55.45,61.13 55.68,62.37 56.63,62.64 C56.63,62.64 67.21,65.66 67.21,65.66 C67.98,65.88 68.75,65.3 68.74,64.5 C68.74,64.5 68.68,53.5 68.68,53.5 C68.67,52.51 67.54,51.95 66.75,52.55 C66.75,52.55 64.04,54.61 64.04,54.61 C57.88,49.79 49.73,48.4 42.25,51.03 C35.2,53.51 29.78,59.29 27.74,66.49 C27.29,68.08 28.22,69.74 29.81,70.19 C30.09,70.27 30.36,70.31 30.63,70.31 C31.94,70.31 33.14,69.44 33.52,68.12Z" />
          <Path d="M69.95,74.85 C68.35,74.4 66.7,75.32 66.25,76.92 C64.74,82.24 60.73,86.51 55.52,88.35 C50.51,90.11 45.09,89.43 40.73,86.63 C40.73,86.63 43.53,84.51 43.53,84.51 C44.31,83.91 44.08,82.67 43.13,82.4 C43.13,82.4 32.55,79.38 32.55,79.38 C31.78,79.16 31.02,79.74 31.02,80.54 C31.02,80.54 31.09,91.54 31.09,91.54 C31.09,92.53 32.22,93.09 33.01,92.49 C33.01,92.49 35.72,90.43 35.72,90.43 C39.81,93.63 44.77,95.32 49.84,95.32 C52.41,95.32 55,94.89 57.51,94.01 C64.56,91.53 69.99,85.75 72.02,78.55 C72.47,76.95 71.54,75.3 69.95,74.85Z" />
        </AnimatedGroup>
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', justifyContent: 'center' },
});
