import { View } from 'react-native';

/** The two gradient hues for a song, from its file hash: the same formula as the web's Cover. */
export function coverHues(seed: string): [number, number] {
  const h1 = parseInt(seed.slice(0, 4) || '0', 16) % 360;
  const h2 = (h1 + 40 + (parseInt(seed.slice(4, 6) || '0', 16) % 80)) % 360;
  return [h1, h2];
}

/**
 * Cover art: a gradient derived from the file hash (no image requests, no copyright issues), exactly as the web app
 * draws a song without an embedded picture. Embedded pictures come later, with the offline cache.
 */
export function Cover({ seed, size = 44 }: { seed: string; size?: number }) {
  const [h1, h2] = coverHues(seed);
  return (
    <View
      accessible={false}
      style={{
        width: size,
        height: size,
        borderRadius: size > 100 ? 18 : 10,
        backgroundImage: `linear-gradient(135deg, hsl(${h1}, 70%, 60%), hsl(${h2}, 75%, 42%))`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35)',
      }}
    />
  );
}
