import { useMemo, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { searchTracks } from '@swarmplay/core';
import { SearchIcon } from '../components/icons';
import { TrackList } from '../components/TrackList';
import { useCatalog } from '../state/catalog-store';
import { colors, radius, space, type } from '../theme';

/** Search over the catalog on the phone, with the same matching and ranking as the web (core's searchTracks). */
export function SearchScreen() {
  const tracks = useCatalog((s) => s.tracks);
  const [q, setQ] = useState('');
  const shown = useMemo(() => searchTracks(tracks, q), [tracks, q]);

  const header = (
    <View style={s.header}>
      <Text style={type.title}>Search</Text>
      <View style={s.box}>
        <SearchIcon width={18} height={18} color={colors.muted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Songs, artists, albums, licenses"
          placeholderTextColor={colors.subtle}
          style={s.input}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search"
          clearButtonMode="while-editing"
        />
      </View>
    </View>
  );

  return (
    <TrackList
      tracks={shown}
      header={header}
      empty={q.trim() ? `No songs match "${q.trim()}".` : 'The catalog is empty.'}
    />
  );
}

const s = StyleSheet.create({
  header: { paddingTop: space.lg, paddingBottom: space.md, gap: space.md },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.input,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
  },
  input: { flex: 1, color: colors.fg, fontSize: 16, paddingVertical: 12 },
});
