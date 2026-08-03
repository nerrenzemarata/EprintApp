import { StyleSheet } from 'react-native';

export const T = {
  navy:      '#1a2a6c',
  navyDark:  '#0f1a4a',
  gold:      '#f0b429',
  goldLight: '#fcd96a',
  bg:        '#e8eaf0',
  card:      '#ffffff',
  muted:     '#6b7a99',
  border:    'rgba(26,42,108,0.12)',
  success:   '#22c55e',
  danger:    '#ef4444',
};

export const shadow = {
  elevation: 6,
  shadowColor: '#1a2a6c',
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.13,
  shadowRadius: 12,
};

export const cardStyle = {
  backgroundColor: T.card,
  borderRadius: 24,
  ...shadow,
};

export const common = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: T.bg,
  },
  backBtn: {
    position: 'absolute' as const,
    top: 16,
    right: 20,
    zIndex: 50,
    paddingVertical: 8,
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: 'rgba(26,42,108,0.18)',
    backgroundColor: 'rgba(255,255,255,0.85)',
  },
  backBtnText: {
    color: T.navy,
    fontSize: 13,
    fontWeight: '700',
  },
  screenTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: T.navy,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: T.muted,
    textTransform: 'uppercase' as const,
    letterSpacing: 1,
  },
  navyBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 24,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  navyBtnText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: T.border,
    alignItems: 'center' as const,
  },
  toggleBtnActive: {
    backgroundColor: T.navy,
    borderColor: T.navy,
  },
  toggleBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: T.muted,
  },
  toggleBtnTextActive: {
    color: '#fff',
  },
});
