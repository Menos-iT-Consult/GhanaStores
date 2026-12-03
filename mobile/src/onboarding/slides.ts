import type { ImageSourcePropType } from 'react-native';
import type MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';

type IconName = keyof typeof MaterialCommunityIcons.glyphMap;

export interface OnboardingSlide {
  key: string;
  eyebrow: string;
  title: string;
  body: string;
  features: string[];
  icon: IconName;
  image: ImageSourcePropType;
}

/**
 * Feature-focused first-run slides. Photos are bundled locally so onboarding
 * remains available without a network connection.
 */
export const ONBOARDING_SLIDES: OnboardingSlide[] = [
  {
    key: 'store',
    eyebrow: 'YOUR STORE, UNDER CONTROL',
    title: 'Orders. Stock. Storefront.',
    body: 'Manage products, inventory and customer orders from one seller app.',
    features: ['Products', 'Orders', 'Stock'],
    icon: 'storefront-outline',
    image: require('../../assets/onboarding/store-management.jpg'),
  },
  {
    key: 'payments',
    eyebrow: 'A POS THAT KEEPS MOVING',
    title: 'Keep selling, even offline.',
    body: 'Ring up cash and MoMo sales offline. They sync automatically when you reconnect.',
    features: ['MoMo', 'Cash', 'Offline POS'],
    icon: 'cash-register',
    image: require('../../assets/onboarding/offline-pos.jpg'),
  },
  {
    key: 'growth',
    eyebrow: 'INSIGHTS THAT MOVE YOU FORWARD',
    title: 'See what drives growth.',
    body: 'Track revenue and top products, and reward repeat customers with built-in loyalty tools.',
    features: ['Analytics', 'Top products', 'Loyalty'],
    icon: 'chart-box-outline',
    image: require('../../assets/onboarding/analytics.jpg'),
  },
];
