import type { ComponentProps, ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ConfirmSheetProps } from '@agree-then-go/domain';
import { color, metrics, radius, skin, space } from './theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];
type Tone = 'primary' | 'muted' | 'teal' | 'amber' | 'danger' | 'white';
type Variant = 'hero' | 'heading' | 'title' | 'body' | 'small' | 'number';

export function Glyph({ name, size = 21, tone = 'muted' }: { name: IconName; size?: number; tone?: Tone }) {
  return <Ionicons name={name} size={size} color={color[tone]} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />;
}

export function Copy({ children, variant = 'body', tone, style, lines }: {
  children: ReactNode; variant?: Variant; tone?: Tone; style?: StyleProp<TextStyle>; lines?: number;
}) {
  return <Text accessibilityRole={variant === 'hero' || variant === 'heading' ? 'header' : undefined} numberOfLines={lines} style={[styles.text, typeScale[variant], tone && { color: color[tone] }, style]}>{children}</Text>;
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Button({ label, onPress, icon, kind = 'primary', disabled = false, loading = false }: {
  label: string; onPress: () => void; icon?: IconName; kind?: 'primary' | 'secondary' | 'plain'; disabled?: boolean; loading?: boolean;
}) {
  const tone = kind === 'primary' ? 'white' : 'primary';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: disabled || loading, busy: loading }}
    disabled={disabled || loading} onPress={onPress}
    style={({ pressed }) => [styles.button, styles[kind], (pressed || disabled || loading) && styles.dim]}>
    {loading ? <ActivityIndicator color={color[tone]} /> : <>{icon && <Glyph name={icon} tone={tone} />}<Copy variant="title" tone={tone}>{label}</Copy></>}
  </Pressable>;
}

export function IconButton({ label, icon, onPress, badge, disabled = false }: {
  label: string; icon: IconName; onPress: () => void; badge?: number; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={badge ? label + '，' + badge + ' 项' : label}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.iconButton, (pressed || disabled) && styles.dim]}>
    <Glyph name={icon} tone={disabled ? 'muted' : 'primary'} />
    {!!badge && <View style={styles.iconBadge}><Copy variant="small" tone="white">{badge > 99 ? '99+' : badge}</Copy></View>}
  </Pressable>;
}

export function Field({ label, error, ...props }: TextInputProps & { label: string; error?: string }) {
  return <View style={skin.fine}>
    <Copy variant="small">{label}</Copy>
    <TextInput {...props} accessibilityLabel={label} placeholderTextColor={color.muted}
      style={[styles.input, props.multiline && styles.multiline, error && styles.invalid, props.style]} />
    {error && <Copy variant="small" tone="danger">{error}</Copy>}
  </View>;
}

export function Banner({ children, tone = 'danger' }: { children: ReactNode; tone?: 'danger' | 'teal' | 'amber' }) {
  return <View accessibilityLiveRegion="polite" style={[styles.banner, { backgroundColor: color[tone + 'Soft' as 'dangerSoft' | 'tealSoft' | 'amberSoft'] }]}>
    <Glyph name={tone === 'teal' ? 'checkmark-circle-outline' : 'information-circle-outline'} tone={tone} />
    <Copy tone={tone} style={skin.grow}>{children}</Copy>
  </View>;
}

export function Notice({ icon, title, detail, action, actionLabel = '重试' }: {
  icon: IconName; title: string; detail?: string; action?: () => void; actionLabel?: string;
}) {
  return <Card style={styles.notice}>
    <View style={styles.noticeIcon}><Glyph name={icon} tone="primary" size={24} /></View>
    <Copy variant="title">{title}</Copy>
    {detail && <Copy tone="muted" style={styles.centerText}>{detail}</Copy>}
    {action && <Button label={actionLabel} kind="secondary" onPress={action} />}
  </Card>;
}

export function Screen({ children, refreshing = false, onRefresh, noDock = false }: {
  children: ReactNode; refreshing?: boolean; onRefresh?: () => void; noDock?: boolean;
}) {
  const safe = useSafeAreaInsets();
  return <ScrollView style={styles.screen} contentContainerStyle={[
    styles.scroll, { paddingTop: safe.top + space.lg, paddingBottom: safe.bottom + (noDock ? space.xl : metrics.dockHeight + space.xxl) },
  ]} keyboardShouldPersistTaps="handled"
    refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={color.primary} /> : undefined}>
    <View style={styles.content}>{children}</View>
  </ScrollView>;
}

export function Sheet({ visible, title, children, onClose }: { visible: boolean; title: string; children: ReactNode; onClose: () => void }) {
  const safe = useSafeAreaInsets();
  return <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
    <KeyboardAvoidingView style={styles.modal} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="关闭面板" onPress={onClose} />
      <View accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(safe.bottom, space.lg) }]}>
        <View style={skin.spread}><Copy variant="heading">{title}</Copy><IconButton label="关闭" icon="close" onPress={onClose} /></View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={skin.stack}>{children}</ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

export function ConfirmSheet(props: ConfirmSheetProps) {
  return <Sheet visible={props.visible} title={props.title} onClose={props.loading ? () => undefined : props.onCancel}>
    <Copy tone="muted">{props.description}</Copy>
    <Button label={props.confirmLabel} onPress={props.onConfirm} loading={props.loading} />
    <Button label={props.cancelLabel ?? '取消'} kind="secondary" onPress={props.onCancel} disabled={props.loading} />
  </Sheet>;
}

const typeScale = StyleSheet.create({
  hero: { fontSize: 36, lineHeight: 44, fontWeight: '800', letterSpacing: -0.6 },
  heading: { fontSize: 25, lineHeight: 32, fontWeight: '800' },
  title: { fontSize: 16, lineHeight: 23, fontWeight: '700' },
  body: { fontSize: 15, lineHeight: 23 },
  small: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  number: { fontSize: 31, lineHeight: 37, fontWeight: '800', fontVariant: ['tabular-nums'] },
});

const styles = StyleSheet.create({
  text: { color: color.ink, flexShrink: 1 },
  card: { padding: space.lg, gap: space.md, backgroundColor: color.surface, borderColor: color.line, borderWidth: 1, borderRadius: radius.card },
  button: { minHeight: metrics.minTarget, paddingHorizontal: space.lg, paddingVertical: 10, borderRadius: radius.field,
    flexDirection: 'row', gap: space.sm, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: color.primary },
  secondary: { backgroundColor: color.primarySoft },
  plain: { backgroundColor: color.transparent },
  dim: { opacity: 0.7 },
  iconButton: { width: metrics.minTarget, height: metrics.minTarget, alignItems: 'center', justifyContent: 'center',
    backgroundColor: color.surface, borderWidth: 1, borderColor: color.line, borderRadius: radius.pill },
  iconBadge: { position: 'absolute', top: -3, right: -3, minWidth: 19, borderRadius: radius.pill, paddingHorizontal: 4,
    backgroundColor: color.primary, alignItems: 'center', borderWidth: 1, borderColor: color.white },
  input: { minHeight: 49, borderWidth: 1, borderColor: color.line, borderRadius: radius.field, color: color.ink,
    backgroundColor: color.surface, fontSize: 16, paddingHorizontal: space.md, paddingVertical: 10 },
  multiline: { minHeight: 92, textAlignVertical: 'top' },
  invalid: { borderColor: color.danger },
  banner: { borderRadius: radius.field, padding: space.md, flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  notice: { alignItems: 'center', paddingVertical: space.xl },
  noticeIcon: { width: 48, height: 48, borderRadius: radius.field, backgroundColor: color.primarySoft, alignItems: 'center', justifyContent: 'center' },
  centerText: { textAlign: 'center' },
  screen: { flex: 1, backgroundColor: color.canvas },
  scroll: { flexGrow: 1, alignItems: 'center', paddingHorizontal: space.lg },
  content: { width: '100%', maxWidth: metrics.contentWidth, gap: space.lg },
  modal: { flex: 1, backgroundColor: color.scrim, alignItems: 'center', justifyContent: 'flex-end' },
  sheet: { backgroundColor: color.canvas, width: '100%', maxWidth: metrics.contentWidth, maxHeight: '85%', borderTopLeftRadius: radius.dock,
    borderTopRightRadius: radius.dock, padding: space.lg, gap: space.md },
});
