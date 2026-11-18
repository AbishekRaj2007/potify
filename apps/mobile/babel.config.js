module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // packages/core re-exports modules as namespaces (`export * as queue from './queue'`),
  // which React Native's preset does not transform on its own.
  plugins: ['@babel/plugin-transform-export-namespace-from'],
};
