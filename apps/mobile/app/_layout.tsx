import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { appStore } from '../src/services';
import { color } from '../src/design-system/theme';

export default function RootLayout() {
  useEffect(() => { void appStore.bootstrapSession(); }, []);
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.canvas }, animation: 'none' }}>
    <Stack.Screen name="(main)" />
    <Stack.Screen name="sign-in" />
  </Stack>;
}
