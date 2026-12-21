import type { NavigationProp } from '@react-navigation/native';
import { useNavigation } from '@react-navigation/native';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { branchLine, MAIN_NAME, whereWords } from '../lib/branchRecord';
import type { SignedInStackParamList } from '../navigation/types';
import { useBranchStore, useHere } from '../store/branchStore';
import { type ThemeColors, useTheme } from '../theme';
import PickSheet from './PickSheet';

/** Says whether this is the main story or a branch, and lets the writer go from one to the other (impact build R7). */
export default function BranchBar({ projectId, fixed }: { projectId: string; fixed?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const navigation = useNavigation<NavigationProp<SignedInStackParamList>>();
  const { branches, load, goTo } = useBranchStore();
  const here = useHere(projectId);
  const [open, setOpen] = useState(false);
  useEffect(() => { void load(projectId); }, [projectId, load]);

  const live = (branches ?? []).filter((b) => b.status === 'active');
  if (fixed) return here ? <Text style={[styles.words, styles.branch]}>{whereWords(branches ?? [], here)}</Text> : null;
  return (
    <View>
      <Pressable style={[styles.bar, !!here && { borderColor: colors.gold }]} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityHint="Changes to another branch">
        <Text style={[styles.words, !!here && styles.branch]}>{whereWords(branches ?? [], here)}  ▾</Text>
      </Pressable>
      {open && (
        <PickSheet
          title="Where do you want to be?" onClose={() => setOpen(false)}
          options={[{ id: '', label: MAIN_NAME }, ...live.map((b) => ({ id: b.id, label: b.name, under: branchLine(b) })), { id: 'all', label: 'All branches…' }]}
          onPick={(o) => { setOpen(false); if (o.id === 'all') navigation.navigate('Branches', { projectId }); else goTo(projectId, o.id || null); }}
        />
      )}
    </View>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    bar: { borderWidth: 1, borderColor: colors.border, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 10, alignSelf: 'flex-start' },
    words: { color: colors.textDim, fontSize: 13.5 },
    branch: { color: colors.gold },
  });
}
