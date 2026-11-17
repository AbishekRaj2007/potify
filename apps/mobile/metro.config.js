const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// The repo is a pnpm workspace. pnpm links every package into the root store (node_modules/.pnpm) and Metro only
// reads files inside folders it watches, so it watches the shared core package and that store as well as this app.
const root = path.resolve(__dirname, '../..');

/** @type {import('@react-native/metro-config').MetroConfig} */
const config = {
  watchFolders: [path.join(root, 'packages', 'core'), path.join(root, 'node_modules')],
  resolver: {
    nodeModulesPaths: [path.join(__dirname, 'node_modules'), path.join(root, 'node_modules')],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
