/* Native modules have no implementation under Jest: replace them with small fakes. */

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest'),
);

jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: {
    fs: {
      dirs: { DocumentDir: '/test/documents' },
      exists: jest.fn(async () => false),
      mkdir: jest.fn(async () => undefined),
      unlink: jest.fn(async () => undefined),
      hash: jest.fn(async () => ''),
      stat: jest.fn(async () => ({ size: 0 })),
    },
    config: jest.fn(() => ({ fetch: jest.fn() })),
  },
}));

jest.mock('react-native-track-player', () => {
  const noop = jest.fn(async () => undefined);
  return {
    __esModule: true,
    default: {
      setupPlayer: noop,
      updateOptions: noop,
      reset: noop,
      add: noop,
      skip: noop,
      play: noop,
      pause: noop,
      seekTo: noop,
      skipToNext: noop,
      skipToPrevious: noop,
      addEventListener: jest.fn(),
      registerPlaybackService: jest.fn(),
      getPlaybackState: jest.fn(async () => ({ state: 'paused' })),
    },
    useActiveTrack: () => undefined,
    useIsPlaying: () => ({ playing: false, bufferingDuringPlay: false }),
    useProgress: () => ({ position: 0, duration: 0, buffered: 0 }),
    Capability: { Play: 0, Pause: 1, SkipToNext: 2, SkipToPrevious: 3, SeekTo: 4, Stop: 5 },
    AppKilledPlaybackBehavior: { StopPlaybackAndRemoveNotification: 'stop' },
    State: { Playing: 'playing', Buffering: 'buffering', Loading: 'loading' },
    Event: {},
  };
});

// SafeAreaProvider renders nothing until it has measured the screen, which never happens under Jest.
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);
