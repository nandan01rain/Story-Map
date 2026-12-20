import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { FONTS, type ThemeColors, useTheme } from '../theme';
import FoggedSheet from './FoggedSheet';

export type PickOption = { id: string; label: string; under?: string };

/** One out of a list that may be long, found by typing. */
export default function PickSheet({ title, options, onPick, onClose }: { title: string; options: PickOption[]; onPick: (o: PickOption) => void; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [find, setFind] = useState('');
  const shown = options.filter((o) => o.label.toLowerCase().includes(find.trim().toLowerCase()));
  return (
    <FoggedSheet onClose={onClose}>
      <View style={styles.sheet}>
        <Text style={styles.title}>{title}</Text>
        {options.length > 7 && <TextInput style={styles.input} value={find} onChangeText={setFind} placeholder="Find" placeholderTextColor={colors.textFaint} />}
        <FlatList
          keyboardShouldPersistTaps="handled" data={shown} keyExtractor={(o) => o.id}
          ListEmptyComponent={<Text style={styles.small}>None.</Text>}
          renderItem={({ item: o }) => (
            <Pressable style={styles.row} onPress={() => onPick(o)} accessibilityRole="button">
              <Text style={styles.label}>{o.label}</Text>{!!o.under && <Text style={styles.small}>{o.under}</Text>}
            </Pressable>
          )}
        />
      </View>
    </FoggedSheet>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    sheet: { width: '100%', maxHeight: '75%', backgroundColor: colors.panel, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 10 },
    title: { color: colors.text, fontFamily: FONTS.heading, fontSize: 16 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 8, color: colors.text, fontSize: 14.5, backgroundColor: colors.bg },
    row: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderDim },
    label: { color: colors.text, fontSize: 14.5, lineHeight: 21 },
    small: { color: colors.textFaint, fontFamily: FONTS.mono, fontSize: 11, lineHeight: 17 },
  });
}
