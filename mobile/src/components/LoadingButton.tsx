import React from 'react';
import { Button, type ButtonProps } from 'react-native-paper';
import { ScrollingLoader } from '@/components/ScrollingLoader';

interface LoadingButtonProps extends ButtonProps {
  loaderSize?: number;
}

export function LoadingButton({
  loading = false,
  icon,
  loaderSize = 6,
  ...props
}: LoadingButtonProps) {
  return (
    <Button
      {...props}
      icon={loading ? ({ color }) => <ScrollingLoader size={loaderSize} color={color} /> : icon}
      loading={false}
    />
  );
}
