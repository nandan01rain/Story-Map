import { useMemo } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

/** The plain button and the chip the checking screens use (impact build R6). */
export function Button({ label, onPress, solid, disabled }: { label: string; onPress: () => void; solid?: boolean; disabled?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable style={[styles.btn, solid && styles.btnSolid, disabled && { opacity: 0.45 }]} disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityState={{ disabled: !!disabled }}>
      <Text style={[styles.btnText, solid && styles.btnTextSolid]}>{label}</Text>
    </Pressable>
  );
}
export function Chip({ label, on, onPress }: { label: string; on?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable style={[styles.chip, on && styles.chipOn]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!on }}>
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    btn: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.gold, borderRadius: 9, paddingHorizontal: 15, paddingVertical: 10, marginTop: 4 },
    btnSolid: { backgroundColor: colors.gold },
    btnText: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    btnTextSolid: { color: '#2b1a05' },
    chip: { borderWidth: 1, borderColor: colors.border, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 7 },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.14) },
    chipText: { color: colors.textDim, fontSize: 13 },
    chipTextOn: { color: colors.gold },
  });
}
