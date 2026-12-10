import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';

import CharacterWheel, { WHEEL_DEFAULTS } from '../components/CharacterWheel';
import { MarkdownBlock, type MarkdownLook } from '../components/MarkdownBlock';
import { parseMarkdown, type Block } from '../lib/markdown';
import { isRetiredDoc } from '../lib/history';
import type { SignedInStackParamList } from '../navigation/types';
import { useAuthStore } from '../store/authStore';
import { documentType, type StoryDocument, useDocumentStore } from '../store/documentStore';
import { CAST_COLORS, type CharacterField, useStoryboardStore } from '../store/storyboardStore';
import { FONTS, type ThemeColors, useTheme, withOpacity } from '../theme';

type Props = NativeStackScreenProps<SignedInStackParamList, 'Character'>;

// A character's page (2026-10-11; the wheel 2026-12-08): the name and a one-line tagline, then
// THE CHARACTER WHEEL -- their picture in the hub, a wedge for each field around it -- then their
// character bible rendered below as the article, with its contents listed and tappable.
//
// The wedges are the project's own fields (character_fields): "+ Add a segment" adds one to EVERY
// character, each writing its own; tap a wedge to write in it, hold it to rename or remove it.
// The tagline is the same few words the flashcard shows. The picture comes from the phone through
// the file picker the app already carries, so no new build was needed for it.
export default function CharacterScreen({ route, navigation }: Props) {
  const { projectId, characterId } = route.params;
  const user = useAuthStore((s) => s.user);
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const { width } = useWindowDimensions();
  const board = useStoryboardStore();
  const { documents, fetchDocuments, fetchDocument } = useDocumentStore();
  const member = board.cast.find((c) => c.id === characterId) ?? null;

  const [name, setName] = useState(member?.name ?? '');
  const [tagline, setTagline] = useState(member?.description ?? '');
  const [values, setValues] = useState<Record<string, string>>(member?.fields ?? {});
  const [uploading, setUploading] = useState(false);
  const [showColours, setShowColours] = useState(false);
  const [linking, setLinking] = useState(false);
  const [newField, setNewField] = useState<string | null>(null);
  // The wedge open for writing (or, held, for renaming).
  const [wedge, setWedge] = useState<{ field: CharacterField; text: string; name: string; renaming: boolean } | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [bible, setBible] = useState<StoryDocument | null>(null);
  const [showContents, setShowContents] = useState(true);
  const scrollRef = useRef<ScrollView>(null);
  const headingY = useRef<Record<number, number>>({});
  const articleY = useRef(0);

  useEffect(() => {
    navigation.setOptions({ title: '' });
    if (board.projectId !== projectId) void board.fetch(projectId);
    if (documents.length === 0) void fetchDocuments(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (!member) return;
    setName(member.name);
    setTagline(member.description ?? '');
    setValues(member.fields ?? {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member?.id]);

  // The article: the linked bible, fetched whole (the library list carries no text).
  useEffect(() => {
    let alive = true;
    setBible(null);
    if (member?.document_id) void fetchDocument(member.document_id).then(({ document }) => alive && setBible(document));
    return () => {
      alive = false;
    };
  }, [member?.document_id, fetchDocument]);

  const blocks = useMemo<Block[]>(() => (bible ? parseMarkdown(bible.content ?? '') : []), [bible]);
  const contents = useMemo(
    () => blocks.map((b, i) => ({ b, i })).filter((x): x is { b: Extract<Block, { kind: 'heading' }>; i: number } => x.b.kind === 'heading' && x.b.level <= 2),
    [blocks],
  );
  const look: MarkdownLook = useMemo(
    () => ({ colors, fontFamily: FONTS.literary, fontSize: 16, lineHeight: 25, align: 'left' }),
    [colors],
  );

  if (!member) {
    return (
      <View style={[styles.screen, styles.centered]}>
        <ActivityIndicator color={colors.gold} />
      </View>
    );
  }

  const bibleChoices = documents.filter(
    (d) => !isRetiredDoc(d) && (documentType(d.type) === 'Character Bible' || /Character —/.test(d.title)),
  );
  const wheelSize = Math.min(width - 36, 420);
  const needsMigration = !board.charactersSupported;

  async function pickPicture() {
    if (!user) return;
    if (needsMigration) return Alert.alert('One step first', 'Paste supabase/migrations/20261011c_characters.sql into the Supabase SQL editor once.');
    const res = await DocumentPicker.getDocumentAsync({ type: 'image/*', copyToCacheDirectory: true, multiple: false });
    if (res.canceled || !res.assets?.[0]) return;
    const a = res.assets[0];
    const ext = (a.name.split('.').pop() || 'jpg').toLowerCase();
    setUploading(true);
    const { error } = await board.setCastImage({ userId: user.id, castId: member!.id, uri: a.uri, mimeType: a.mimeType ?? `image/${ext}`, ext });
    setUploading(false);
    if (error) Alert.alert('Picture not saved', error);
  }

  // The wedge sheet saves what changed when it closes: this character's words, and the segment's
  // name (for every character) if it was renamed.
  function closeWedge() {
    const w = wedge;
    setWedge(null);
    if (!w || !member) return;
    const text = w.text.trim();
    if (text !== (member.fields?.[w.field.id] ?? '')) {
      setValues({ ...values, [w.field.id]: text });
      void board.setFieldValue(member.id, w.field.id, text);
    }
    if (w.renaming && w.name.trim() && w.name.trim() !== w.field.name) void board.renameCharacterField(w.field.id, w.name.trim());
  }
  function removeWedge() {
    const w = wedge;
    if (!w) return;
    Alert.alert(`Set "${w.field.name}" aside?`, "It leaves every character's wheel. What each character wrote in it is kept, and comes back if you restore it from Characters → Set aside.", [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Set aside',
        onPress: async () => {
          setWedge(null);
          const { error } = await board.setAsideCharacterField(w.field.id);
          if (error) Alert.alert('Not set aside', error);
        },
      },
    ]);
  }
  // The usual wheel, for a project with no segments yet.
  async function seedWheel() {
    if (!user || seeding) return;
    if (needsMigration) return Alert.alert('One step first', 'Paste supabase/migrations/20261011c_characters.sql into the Supabase SQL editor once.');
    setSeeding(true);
    for (const name of WHEEL_DEFAULTS) {
      const { error } = await board.addCharacterField({ projectId, userId: user.id, name });
      if (error) { Alert.alert('Not added', error); break; }
    }
    setSeeding(false);
  }

  async function addField() {
    if (!user || !newField?.trim()) return setNewField(null);
    const { error } = await board.addCharacterField({ projectId, userId: user.id, name: newField.trim() });
    if (error) Alert.alert('Field not added', error);
    setNewField(null);
  }

  function remove() {
    Alert.alert(`Set ${member!.name || 'this character'} aside?`, 'They leave the character list, and their notes on the storyboard show plain until they are back. Nothing about them is lost: their picture, wheel and bible link are kept, and they can be restored from Characters → Set aside.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Set aside',
        onPress: async () => {
          const { error } = await board.setAsideCast(member!.id);
          if (error) Alert.alert('Not set aside', error);
          else navigation.goBack();
        },
      },
    ]);
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <TextInput
          style={styles.title}
          value={name}
          onChangeText={setName}
          onEndEditing={() => name.trim() !== member.name && void board.updateCast(member.id, { name: name.trim() })}
          placeholder="Name"
          placeholderTextColor={colors.textFaint}
          multiline
        />
        <TextInput
          style={styles.tagline}
          value={tagline}
          onChangeText={setTagline}
          onEndEditing={() => tagline !== (member.description ?? '') && void board.updateCast(member.id, { description: tagline.trim() })}
          placeholder="A few words — the line on their card"
          placeholderTextColor={colors.textFaint}
          multiline
        />

        {/* The wheel. */}
        <View style={styles.wheelWrap}>
          <CharacterWheel
            member={member}
            fields={board.characterFields}
            values={values}
            size={wheelSize}
            onEdit={(f) => setWedge({ field: f, text: values[f.id] ?? '', name: f.name, renaming: false })}
            onHold={(f) => setWedge({ field: f, text: values[f.id] ?? '', name: f.name, renaming: true })}
            onPicture={pickPicture}
          />
          {uploading && <Text style={styles.hint}>Uploading the picture…</Text>}
          {board.characterFields.length === 0 ? (
            <Pressable onPress={seedWheel} disabled={seeding} style={styles.seed}>
              <Text style={styles.seedText}>{seeding ? 'Adding…' : 'Start with the usual segments'}</Text>
              <Text style={styles.hint}>{WHEEL_DEFAULTS.join(' · ')} — for every character. Rename or remove any of them after.</Text>
            </Pressable>
          ) : (
            <Text style={styles.hint}>Tap a segment to write in it · hold it to rename or remove · tap the picture to change it</Text>
          )}
          {newField !== null ? (
            <View style={styles.fieldEdit}>
              <TextInput
                style={styles.fieldEditInput}
                value={newField}
                onChangeText={setNewField}
                placeholder="Segment name, e.g. Alias"
                placeholderTextColor={colors.textFaint}
                autoFocus
                onSubmitEditing={addField}
              />
              <Pressable onPress={addField} hitSlop={8}>
                <Text style={styles.small}>Add</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable onPress={() => (needsMigration ? Alert.alert('One step first', 'Paste supabase/migrations/20261011c_characters.sql into the Supabase SQL editor once.') : setNewField(''))} style={styles.addField}>
              <Text style={styles.small}>+ Add a segment (for every character)</Text>
            </Pressable>
          )}
        </View>

        <Pressable onPress={() => setShowColours(!showColours)} style={styles.colourRow}>
          <Text style={styles.fieldLabelText}>Colour on the storyboard</Text>
          <View style={[styles.dot, { backgroundColor: member.color }]} />
        </Pressable>
        {showColours && (
          <View style={styles.swatches}>
            {CAST_COLORS.map((c) => (
              <Pressable
                key={c}
                onPress={() => void board.updateCast(member.id, { color: c })}
                style={[styles.swatch, { backgroundColor: c }, member.color === c && { borderColor: colors.text }]}
              />
            ))}
          </View>
        )}

        {/* The article: their bible. */}
        <View style={styles.bibleHead}>
          <Text style={styles.bibleLabel}>Character bible</Text>
          <Pressable onPress={() => setLinking(!linking)} hitSlop={8}>
            <Text style={styles.small}>{linking ? 'Close' : member.document_id ? 'Change' : 'Link one'}</Text>
          </Pressable>
        </View>
        {linking && (
          <View style={styles.chips}>
            {bibleChoices.map((d) => (
              <Pressable
                key={d.id}
                style={[styles.chip, d.id === member.document_id && styles.chipOn]}
                onPress={() => {
                  void board.updateCast(member.id, { document_id: d.id });
                  setLinking(false);
                }}
              >
                <Text style={styles.chipText} numberOfLines={1}>
                  {d.title}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {member.document_id && !bible ? <ActivityIndicator color={colors.gold} style={{ marginTop: 20 }} /> : null}
        {bible && (
          <View onLayout={(e) => (articleY.current = e.nativeEvent.layout.y)}>
            {contents.length > 2 && (
              <View style={styles.contents}>
                <Pressable onPress={() => setShowContents(!showContents)} style={styles.contentsHead}>
                  <Text style={styles.contentsTitle}>Contents</Text>
                  <Text style={styles.small}>{showContents ? 'hide' : 'show'}</Text>
                </Pressable>
                {showContents &&
                  contents.map((c, n) => (
                    <Pressable
                      key={c.i}
                      onPress={() => {
                        const y = headingY.current[c.i];
                        if (y != null) scrollRef.current?.scrollTo({ y: articleY.current + y - 10, animated: true });
                      }}
                    >
                      <Text style={[styles.contentsItem, c.b.level === 2 && { paddingLeft: 16 }]} numberOfLines={1}>
                        {`${n + 1}. ${c.b.plain}`}
                      </Text>
                    </Pressable>
                  ))}
              </View>
            )}
            {blocks.map((b, i) => (
              <View key={`${i}:${b.at}`} onLayout={b.kind === 'heading' ? (e) => (headingY.current[i] = e.nativeEvent.layout.y) : undefined}>
                <MarkdownBlock block={b} look={look} />
              </View>
            ))}
          </View>
        )}

        {needsMigration && (
          <Text style={styles.warn}>
            Pictures, fields, the tagline and the bible link save once supabase/migrations/20261011c_characters.sql has been pasted into the Supabase SQL editor.
          </Text>
        )}

        <Pressable onPress={remove} style={{ marginTop: 34 }} hitSlop={8}>
          <Text style={styles.small}>Set this character aside</Text>
        </Pressable>
      </ScrollView>

      <Modal visible={!!wedge} transparent animationType="fade" onRequestClose={closeWedge}>
        <KeyboardAvoidingView style={styles.sheetWrap} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={closeWedge} />
          <View style={styles.sheet}>
            {wedge?.renaming ? (
              <TextInput
                style={styles.sheetName}
                value={wedge.name}
                onChangeText={(t) => setWedge({ ...wedge, name: t })}
                autoFocus
                placeholder="Segment name"
                placeholderTextColor={colors.textFaint}
              />
            ) : (
              <Text style={styles.sheetLabel}>{wedge?.field.name}</Text>
            )}
            <TextInput
              style={styles.sheetText}
              value={wedge?.text ?? ''}
              onChangeText={(t) => wedge && setWedge({ ...wedge, text: t })}
              autoFocus={!wedge?.renaming}
              multiline
              placeholder={`${member.name || 'Their'} — ${wedge?.field.name ?? ''}`}
              placeholderTextColor={colors.textFaint}
            />
            <View style={styles.sheetRow}>
              {wedge?.renaming ? (
                <Pressable onPress={removeWedge} hitSlop={8}>
                  <Text style={styles.small}>Set segment aside</Text>
                </Pressable>
              ) : (
                <Pressable onPress={() => wedge && setWedge({ ...wedge, renaming: true })} hitSlop={8}>
                  <Text style={styles.small}>Rename segment</Text>
                </Pressable>
              )}
              <View style={{ flex: 1 }} />
              <Pressable onPress={closeWedge} style={styles.doneBtn}>
                <Text style={styles.doneText}>Done</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

function makeStyles(colors: ThemeColors) {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: colors.bg },
    centered: { alignItems: 'center', justifyContent: 'center' },
    body: { padding: 18, paddingBottom: 60 },
    title: { color: colors.text, fontFamily: FONTS.headingBold, fontSize: 28, letterSpacing: 0.5, paddingVertical: 2 },
    tagline: { color: colors.textDim, fontFamily: FONTS.literaryItalic, fontSize: 16, lineHeight: 23, paddingVertical: 2, marginBottom: 14 },
    wheelWrap: { alignItems: 'center', gap: 8, marginTop: 4 },
    seed: { alignItems: 'center', paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.gold, gap: 4 },
    seedText: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    fieldLabelText: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14 },
    sheetWrap: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
    sheet: { backgroundColor: colors.panel, borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16, gap: 10, borderWidth: 1, borderColor: colors.border },
    sheetLabel: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 13, letterSpacing: 1.5, textTransform: 'uppercase' },
    sheetName: { color: colors.text, fontFamily: FONTS.heading, fontSize: 15, borderBottomWidth: 1, borderBottomColor: colors.gold, paddingVertical: 4 },
    sheetText: { minHeight: 110, maxHeight: 260, color: colors.text, fontFamily: FONTS.handBody, fontSize: 18, lineHeight: 23, textAlignVertical: 'top', borderWidth: 1, borderColor: colors.borderDim, borderRadius: 8, padding: 10 },
    sheetRow: { flexDirection: 'row', alignItems: 'center' },
    doneBtn: { backgroundColor: colors.gold, borderRadius: 8, paddingHorizontal: 20, paddingVertical: 9 },
    doneText: { color: '#2b1a05', fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    fieldEdit: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 10, paddingVertical: 6, alignSelf: 'stretch' },
    fieldEditInput: { flex: 1, color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 14, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.gold },
    addField: { paddingVertical: 8, paddingHorizontal: 10 },
    hint: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 11.5, paddingHorizontal: 10, textAlign: 'center' },
    colourRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, paddingHorizontal: 4, marginTop: 14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.borderDim },
    dot: { width: 18, height: 18, borderRadius: 9 },
    swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingHorizontal: 10, paddingBottom: 12 },
    swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: 'transparent' },
    bibleHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 24, marginBottom: 6, borderBottomWidth: 1, borderBottomColor: colors.borderDim, paddingBottom: 6 },
    bibleLabel: { color: colors.gold, fontFamily: FONTS.heading, fontSize: 13, letterSpacing: 2 },
    small: { color: colors.gold, fontFamily: FONTS.bodySemiBold, fontSize: 13.5 },
    dangerSmall: { color: colors.error, fontFamily: FONTS.body, fontSize: 13.5 },
    chips: { gap: 6, marginBottom: 10 },
    chip: { paddingVertical: 7, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.borderDim },
    chipOn: { borderColor: colors.gold, backgroundColor: withOpacity(colors.gold, 0.12) },
    chipText: { color: colors.textDim, fontFamily: FONTS.body, fontSize: 14 },
    contents: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 12, marginVertical: 12, backgroundColor: colors.panel },
    contentsHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
    contentsTitle: { color: colors.text, fontFamily: FONTS.bodySemiBold, fontSize: 15 },
    contentsItem: { color: colors.textDim, fontFamily: FONTS.body, fontSize: 14.5, paddingVertical: 4 },
    warn: { color: colors.textFaint, fontFamily: FONTS.body, fontSize: 12.5, lineHeight: 18, marginTop: 18 },
    danger: { color: colors.error, fontFamily: FONTS.body, fontSize: 14 },
  });
}
