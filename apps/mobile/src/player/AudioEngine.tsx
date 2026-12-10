import { useEffect, useRef } from 'react';
import { StyleSheet } from 'react-native';
import Video, { type VideoRef } from 'react-native-video';
import { currentTrack, usePlayer } from './player-store';
import { noteSourceLoaded, noteSourceStart } from './source-health';

/**
 * The one audio element of the app (rendered once, in App.tsx). react-native-video uses Android's ExoPlayer
 * (Media3): it streams FLAC/MP3/AAC from the https web seed or plays a saved file, keeps playing in the background,
 * and shows notification and lock-screen controls.
 */
export function AudioEngine() {
  const ref = useRef<VideoRef>(null);
  const track = usePlayer(currentTrack);
  const paused = usePlayer((s) => s.paused);
  const seekTo = usePlayer((s) => s.seekTo);

  useEffect(() => {
    if (seekTo) ref.current?.seek(seekTo.at);
  }, [seekTo]);

  if (!track) return null;
  const p = usePlayer.getState();
  return (
    <Video
      key={track.id} // a new song is a new source: start from the beginning
      ref={ref}
      source={{
        uri: track.url,
        metadata: { title: track.title, artist: track.artist, subtitle: track.album },
      }}
      paused={paused}
      volume={track.volume} // loud songs turned down to a common level (the phone's own volume still applies)
      playInBackground
      playWhenInactive
      // iPhone: keep playing with the ring/silent switch on silent, like any music app (Android ignores this)
      ignoreSilentSwitch="ignore"
      showNotificationControls
      progressUpdateInterval={500}
      onLoadStart={() => noteSourceStart(track.url)}
      onLoad={(e) => {
        noteSourceLoaded(track.url);
        p.onLoad(e.duration);
      }}
      onProgress={(e) => p.onProgress(e.currentTime)}
      onBuffer={(e) => p.onBuffer(e.isBuffering)}
      onEnd={p.onEnd}
      onError={() => p.onError('This song could not be played.')}
      // headphones unplugged: pause instead of blasting the speaker
      onAudioBecomingNoisy={() => usePlayer.setState({ paused: true })}
      style={s.hidden}
    />
  );
}

const s = StyleSheet.create({ hidden: { width: 0, height: 0, position: 'absolute' } });
