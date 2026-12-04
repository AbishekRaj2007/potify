import { webSeedUrls } from '../manifest';

/**
 * Which web source the player should switch to when the <audio> element fails on `currentSrc` mid-play.
 *
 * Pure so it is unit-testable: returns the next source after the current one (wrapping to earlier ones it has
 * not tried yet), or null when the element was not playing a web source (cache blob, swarm stream) or every
 * source has been tried. The caller keeps `tried` per track so a flapping pair of mirrors cannot loop forever.
 */
export function nextWebSource(
  track: { webSeedUrl?: string | null; mirrors?: readonly string[] | null },
  currentSrc: string,
  tried: ReadonlySet<string>,
): string | null {
  const urls = webSeedUrls(track);
  const at = urls.indexOf(currentSrc);
  if (at < 0) return null;
  const order = [...urls.slice(at + 1), ...urls.slice(0, at)];
  return order.find((u) => u !== currentSrc && !tried.has(u)) ?? null;
}
