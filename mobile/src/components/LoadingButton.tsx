import React from 'react';
import { Button, type ButtonProps } from 'react-native-paper';

export function LoadingButton({ loading = false, disabled, ...props }: ButtonProps) {
  return <Button {...props} loading={loading} disabled={disabled || loading} />;
}
