import { StyleSheet } from 'react-native';

export const color = {
  canvas: '#F1F5FC', surface: '#FFFFFF', line: '#DFE8F5', ink: '#101B2E',
  muted: '#4D5E74', primary: '#1959E7', primarySoft: '#E2ECFF', primaryTrack: '#DCE8FF',
  teal: '#076444', tealSoft: '#E0F5ED', amber: '#894709', amberSoft: '#FFF3DC',
  danger: '#A0263B', dangerSoft: '#FDEAF0', glass: 'rgba(247,251,255,0.92)',
  glassTint: 'rgba(247,251,255,0.62)', rim: 'rgba(255,255,255,0.96)',
  scrim: 'rgba(13,29,57,0.32)', shadow: '#183B78', map: '#E3F2EA',
  mapAccent: '#CBE9DF', mapLine: '#F6FFFA', white: '#FFFFFF', transparent: 'transparent',
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { field: 14, card: 22, dock: 28, pill: 99 } as const;
export const metrics = { minTarget: 44, contentWidth: 620, dockHeight: 66 } as const;

export const skin = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: space.md },
  fine: { gap: space.xs },
  centered: { alignItems: 'center' },
  divider: { borderBottomColor: color.line, borderBottomWidth: StyleSheet.hairlineWidth },
});
