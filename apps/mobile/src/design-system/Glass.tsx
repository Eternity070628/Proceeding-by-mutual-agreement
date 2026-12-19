import type { ReactNode } from 'react';
import { BlurView } from 'expo-blur';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { color, radius } from './theme';

export function Glass({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const blur = Platform.OS === 'ios' || Platform.OS === 'web';
  return <View style={[styles.edge, style]}>
    <View style={[styles.body, !blur && styles.solid]}>
      {blur && <BlurView intensity={42} tint="light" style={StyleSheet.absoluteFill} pointerEvents="none" />}
      {children}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  edge: { borderRadius: radius.dock, backgroundColor: color.glassTint, shadowColor: color.shadow, shadowOpacity: 0.16,
    shadowRadius: 15, shadowOffset: { width: 0, height: 4 }, elevation: 5 },
  body: { borderRadius: radius.dock, overflow: 'hidden', borderWidth: 1, borderColor: color.rim, backgroundColor: color.glassTint },
  solid: { backgroundColor: color.glass, borderColor: color.line },
});
