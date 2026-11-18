module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['./jest.setup.js'],
  // pnpm keeps packages under node_modules/.pnpm/<name>@<version>/node_modules/<name>, so the preset's default
  // "skip node_modules" rule would also skip React Native's own (untranspiled) files. Transform React Native,
  // its native libraries, @noble and anything reached through .pnpm's store paths; skip every other package.
  transformIgnorePatterns: [
    '/node_modules/(?!(\\.pnpm|react-native|@react-native|@react-native-community|@react-native-async-storage|@noble)[/+@-])',
  ],
};
