export const colors = {
  canvas: '#F9FAFB',
  surface: '#FFFFFF',
  surfaceSelected: '#F3F4F6',
  subtle: '#F3F4F6',
  surfaceDisabled: '#F3F4F6',
  text: '#111827',
  textSecondary: '#4B5563',
  muted: '#6B7280',
  textDisabled: '#6B7280',
  border: '#E5E7EB',
  disabledBorder: '#E5E7EB',
  control: '#D1D5DB',
  controlBorderStrong: '#6B7280',
  primary: '#0F766E',
  primaryPressed: '#115E59',
  primarySurface: '#F0FDFA',
  primaryBorder: '#CCFBF1',
  primaryText: '#115E59',
  link: '#0F766E',
  onPrimary: '#FFFFFF',
  inverseSurface: '#111827',
  inverseBorder: '#1F2937',
  inverseText: '#F9FAFB',
  inverseMuted: '#9CA3AF',
  focusHalo: 'rgba(15, 118, 110, 0.18)',
  overlayBackdrop: 'rgba(17, 24, 39, 0.45)',
  skeleton: '#E5E7EB',
  infoSurface: '#EFF6FF',
  infoBorder: '#BFDBFE',
  infoText: '#1D4ED8',
  successSurface: '#F0FDF4',
  successBorder: '#BBF7D0',
  successText: '#166534',
  warningSurface: '#FFFBEB',
  warningBorder: '#FDE68A',
  warningText: '#92400E',
  errorSurface: '#FEF2F2',
  errorBorder: '#FECACA',
  errorText: '#B91C1C',
  dangerPressed: '#991B1B',
  neutralSurface: '#EDEBE5',
  neutralBorder: '#B0ADA6',
  neutralText: '#4A4844',
} as const;

export type SemanticTone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const toneColors: Record<
  SemanticTone,
  { background: string; border: string; text: string }
> = {
  neutral: {
    background: colors.neutralSurface,
    border: colors.neutralBorder,
    text: colors.neutralText,
  },
  info: {
    background: colors.infoSurface,
    border: colors.infoBorder,
    text: colors.infoText,
  },
  success: {
    background: colors.successSurface,
    border: colors.successBorder,
    text: colors.successText,
  },
  warning: {
    background: colors.warningSurface,
    border: colors.warningBorder,
    text: colors.warningText,
  },
  error: {
    background: colors.errorSurface,
    border: colors.errorBorder,
    text: colors.errorText,
  },
};

export const fontFamilies = {
  regular: 'Inter_400Regular',
  medium: 'Inter_500Medium',
  semibold: 'Inter_600SemiBold',
  bold: 'Inter_700Bold',
  heading: 'BricolageGrotesque_600SemiBold',
  headingBold: 'BricolageGrotesque_700Bold',
  brand: 'BricolageGrotesque_700Bold',
  mono: 'IBMPlexMono_400Regular',
  monoMedium: 'IBMPlexMono_500Medium',
} as const;

export const typography = {
  brandWordmark: {
    fontFamily: fontFamilies.brand,
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.5,
  },
  pageTitle: {
    fontFamily: fontFamilies.heading,
    fontSize: 24,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  detailHeadline: {
    fontFamily: fontFamilies.heading,
    fontSize: 22,
    lineHeight: 30,
    letterSpacing: -0.3,
  },
  sectionTitle: {
    fontFamily: fontFamilies.heading,
    fontSize: 20,
    lineHeight: 28,
    letterSpacing: -0.25,
  },
  cardTitle: {
    fontFamily: fontFamilies.semibold,
    fontSize: 18,
    lineHeight: 26,
  },
  body: {
    fontFamily: fontFamilies.regular,
    fontSize: 16,
    lineHeight: 24,
  },
  bodySemibold: {
    fontFamily: fontFamilies.semibold,
    fontSize: 16,
    lineHeight: 24,
  },
  secondary: {
    fontFamily: fontFamilies.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  secondarySemibold: {
    fontFamily: fontFamilies.semibold,
    fontSize: 14,
    lineHeight: 20,
  },
  tabLabel: {
    fontFamily: fontFamilies.medium,
    fontSize: 12,
    lineHeight: 16,
  },
  priceDetail: {
    fontFamily: fontFamilies.headingBold,
    fontSize: 24,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  priceCard: {
    fontFamily: fontFamilies.heading,
    fontSize: 18,
    lineHeight: 26,
    letterSpacing: -0.2,
  },
  mono: {
    fontFamily: fontFamilies.mono,
    fontSize: 14,
    lineHeight: 20,
  },
} as const;

export type TextVariant = keyof typeof typography;

export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
  xxxl: 40,
} as const;

export const radius = {
  sm: 6,
  control: 10,
  card: 16,
  sheet: 20,
  pill: 9999,
} as const;

export const sizes = {
  minHitTarget: 48,
  controlHeight: 48,
  bottomCtaHeight: 52,
  tabBarContentHeight: 64,
  iconSm: 18,
  iconMd: 20,
  iconLg: 24,
  borderWidth: 1,
} as const;
