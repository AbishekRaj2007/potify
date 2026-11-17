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

jest.mock('react-native-video', () => ({
  __esModule: true,
  default: () => null,
}));

// SafeAreaProvider renders nothing until it has measured the screen, which never happens under Jest.
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

// WebRTC and the relay library need a real network and native code; tests use pure functions instead.
jest.mock('react-native-webrtc', () => ({ RTCPeerConnection: jest.fn() }));
jest.mock('trystero/nostr', () => ({ joinRoom: jest.fn() }));
jest.mock('react-native-get-random-values', () => ({}));
