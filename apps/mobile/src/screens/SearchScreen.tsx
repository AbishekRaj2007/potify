import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { searchTracks } from '@swarmplay/core';
import { CloseIcon, SearchIcon } from '../components/icons';
import { TrackList } from '../components/TrackList';
import { useAllTracks } from '../state/library';
import { useNav, type Route, type Tab } from '../state/nav-store';
import { colors, radius, space, type } from '../theme';

/** The web's "Browse all" tiles: licenses make natural categories for freely shared music. */
type Target = { query: string } | { tab: Tab } | { route: Route };
const BROWSE: Array<{ label: string; color: string; to: Target }> = [
  { label: 'CC0', color: '#8d67ab', to: { query: 'CC0' } },
  { label: 'CC BY', color: '#e8115b', to: { query: 'CC-BY-4.0' } },
  { label: 'CC BY-SA', color: '#1e3264', to: { query: 'CC-BY-SA-4.0' } },
  { label: 'CC BY-NC', color: '#dc148c', to: { query: 'CC-BY-NC-4.0' } },
  { label: 'Public domain', color: '#477d95', to: { query: 'public-domain' } },
  { label: 'Artist granted', color: '#e13300', to: { query: 'artist-granted' } },
  { label: 'Shared nearby', color: '#0d7377', to: { tab: 'nearby' } },
  { label: 'Saved offline', color: '#4000f4', to: { route: { name: 'offline' } } },
  { label: 'Liked songs', color: '#509bf5', to: { route: { name: 'liked' } } },
];

/** Search over every song the phone knows, with the web's matching and ranking (core's searchTracks). */
export function SearchScreen() {
  const all = useAllTracks();
  const { go, push } = useNav();
  const [q, setQ] = useState('');
  const shown = useMemo(() => searchTracks(all, q), [all, q]);
  const browsing = q.trim() === '';

  const open = (to: Target) => {
    if ('query' in to) setQ(to.query);
    else if ('tab' in to) go(to.tab);
    else push(to.route);
  };

  const header = (
    <View style={s.header}>
      <View style={s.box}>
        <SearchIcon width={18} height={18} color={colors.muted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="What do you want to listen to?"
          placeholderTextColor={colors.subtle}
          style={s.input}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          accessibilityLabel="Search"
        />
        {q ? (
          <Pressable onPress={() => setQ('')} hitSlop={8} accessibilityLabel="Clear search">
            <CloseIcon width={16} height={16} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      {browsing ? (
        <>
          <Text style={[type.heading, { marginTop: space.lg }]}>Browse all</Text>
          <View style={s.grid}>
            {BROWSE.map((b) => (
              <Pressable
                key={b.label}
                onPress={() => open(b.to)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  s.tile,
                  { backgroundColor: b.color },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <Text style={s.tileText}>{b.label}</Text>
                <View style={s.tileDeco} />
              </Pressable>
            ))}
          </View>
        </>
      ) : null}
    </View>
  );

  return (
    <TrackList
      tracks={browsing ? [] : shown}
      header={header}
      empty={browsing ? <View /> : `No songs match "${q.trim()}".`}
    />
  );
}

const s = StyleSheet.create({
  header: { paddingBottom: space.md },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.input,
    borderRadius: radius.pill,
    paddingHorizontal: space.lg,
    borderWidth: 1,
    borderColor: colors.glassBorder,
  },
  input: { flex: 1, color: colors.fg, fontSize: 16, paddingVertical: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, marginTop: space.md },
  tile: {
    width: '47.5%',
    height: 96,
    borderRadius: radius.md,
    padding: space.md,
    overflow: 'hidden',
  },
  tileText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  // the little tilted square in the corner, as on the web's tiles
  tileDeco: {
    position: 'absolute',
    right: -14,
    bottom: -8,
    width: 64,
    height: 64,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.25)',
    transform: [{ rotate: '25deg' }],
  },
});
