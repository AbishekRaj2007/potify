import { Pressable } from 'react-native';
import type { CatalogTrack } from '@swarmplay/core';
import { useTaste } from '../state/taste-store';
import { colors } from '../theme';
import { HeartIcon, HeartOutline } from './icons';

/** The web's heart: outline when not liked, filled red when liked. Kept on this phone only. */
export function HeartButton({ track, size = 20 }: { track: CatalogTrack; size?: number }) {
  const liked = useTaste((s) => Boolean(s.likes[track.infohash]));
  const toggle = useTaste((s) => s.toggleLike);
  return (
    <Pressable
      onPress={() => toggle(track)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={liked ? `Unlike ${track.title}` : `Like ${track.title}`}
      accessibilityState={{ selected: liked }}
    >
      {liked ? (
        <HeartIcon width={size} height={size} color={colors.accent} />
      ) : (
        <HeartOutline width={size} height={size} color={colors.muted} />
      )}
    </Pressable>
  );
}
