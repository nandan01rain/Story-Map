import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { type CharacterField, type StoryCast } from '../store/storyboardStore';
import { FONTS, withOpacity } from '../theme';
import { CharacterPicture } from './CharacterCard';

// THE CHARACTER WHEEL (2026-12-08), after the classroom character wheel: the character in the hub
// and a wedge for each of the project's fields around them -- the infobox rows, laid out as a
// wheel. The fields are the project's, the same wedges on every character; what is written in
// them is this character's. Tap a wedge to write in it, hold it to rename or remove it, tap the
// hub to change the picture. Shared shape with studio.html's characterWheel().

/** The usual wedges, offered when a project has none yet. */
export const WHEEL_DEFAULTS = ['Appearance', 'Personality', 'Likes', 'Dislikes', 'Family & friends', 'Goals', 'Fears', 'Secrets'];

const INK = '#5a4632';

export default function CharacterWheel({
  member,
  fields,
  values,
  size,
  onEdit,
  onHold,
  onPicture,
}: {
  member: StoryCast;
  fields: CharacterField[];
  values: Record<string, string>;
  size: number;
  onEdit: (f: CharacterField) => void;
  onHold: (f: CharacterField) => void;
  onPicture: () => void;
}) {
  const R = size / 2 - 3;
  const hub = R * 0.3;
  const c = size / 2;
  const n = fields.length;
  const span = n ? (2 * Math.PI) / n : 0;
  const at = (a: number, r: number) => [c + r * Math.cos(a), c + r * Math.sin(a)];
  // A wedge from the hub to the rim, starting at twelve o'clock and going clockwise.
  const wedge = (i: number) => {
    const a0 = -Math.PI / 2 + i * span, a1 = a0 + span, big = span > Math.PI ? 1 : 0;
    const [x0, y0] = at(a0, hub), [x1, y1] = at(a0, R), [x2, y2] = at(a1, R), [x3, y3] = at(a1, hub);
    return `M${x0} ${y0} L${x1} ${y1} A${R} ${R} 0 ${big} 1 ${x2} ${y2} L${x3} ${y3} A${hub} ${hub} 0 ${big} 0 ${x0} ${y0}Z`;
  };
  // Each wedge's words sit in a box at its middle, as wide as the wedge allows there.
  const mid = (hub + R) / 2;
  const boxW = n ? Math.min((2 * Math.PI * mid) / n * 0.8, R * 0.62) : 0;
  const boxH = (R - hub) * 0.8;
  const crowded = n > 12;

  return (
    <View style={{ width: size, height: size, alignSelf: 'center' }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={c} cy={c} r={R} fill="#fbf6ea" stroke={INK} strokeWidth={2.5} strokeDasharray={n ? undefined : '6 6'} />
        {fields.map((f, i) => (
          <Path key={f.id} d={wedge(i)} fill={withOpacity(member.color, i % 2 ? 0.34 : 0.18)} stroke={INK} strokeWidth={1.5} />
        ))}
        {n === 1 && <Circle cx={c} cy={c} r={R} fill={withOpacity(member.color, 0.18)} stroke={INK} strokeWidth={2.5} />}
        <Circle cx={c} cy={c} r={hub} fill="#ffffff" stroke={INK} strokeWidth={2} />
      </Svg>

      {fields.map((f, i) => {
        const a = -Math.PI / 2 + (i + 0.5) * span;
        const [x, y] = at(a, mid);
        const v = (values[f.id] ?? '').trim();
        return (
          <Pressable
            key={f.id}
            onPress={() => onEdit(f)}
            onLongPress={() => onHold(f)}
            delayLongPress={450}
            style={[styles.box, { left: x - boxW / 2, top: y - boxH / 2, width: boxW, height: boxH }]}
          >
            <Text style={styles.label} numberOfLines={2}>{f.name}</Text>
            {!crowded && (
              <Text style={[styles.value, !v && styles.empty]} numberOfLines={boxH > 90 ? 5 : 3}>
                {v || 'tap to write'}
              </Text>
            )}
          </Pressable>
        );
      })}

      <Pressable onPress={onPicture} style={[styles.hub, { left: c - hub + 4, top: c - hub + 4, width: (hub - 4) * 2, height: (hub - 4) * 2, borderRadius: hub }]}>
        <CharacterPicture member={member} size={(hub - 4) * 2} radius={hub} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  label: { fontFamily: FONTS.headingBold, fontSize: 10.5, letterSpacing: 0.4, color: '#3a2415', textAlign: 'center', textTransform: 'uppercase' },
  value: { fontFamily: FONTS.handBody, fontSize: 13.5, lineHeight: 15, color: '#2b2118', textAlign: 'center', marginTop: 2 },
  empty: { color: '#9a8466', fontStyle: 'italic' },
  hub: { position: 'absolute', overflow: 'hidden' },
});
