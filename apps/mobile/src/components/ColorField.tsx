import { StyleSheet, View } from 'react-native';
import { colors, field } from '../theme';

/**
 * The soft colour field behind every screen (the web's body::before): four blurred lights, red top-left, indigo
 * top-right, amber bottom-right, cyan bottom-left, so the glass in front has colour to show through.
 */
export function ColorField() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.canvas }]} />
      <View
        style={[
          s.lights,
          {
            backgroundImage: [
              `radial-gradient(circle at 18% 16%, ${field.red} 0%, transparent 46%)`,
              `radial-gradient(circle at 84% 22%, ${field.indigo} 0%, transparent 46%)`,
              `radial-gradient(circle at 70% 88%, ${field.amber} 0%, transparent 48%)`,
              `radial-gradient(circle at 22% 82%, ${field.cyan} 0%, transparent 42%)`,
            ].join(', '),
          },
        ]}
      />
    </View>
  );
}

const s = StyleSheet.create({
  // a little larger than the screen (like the web's inset: -30%), so the lights fade out past the edges
  lights: { position: 'absolute', top: '-15%', bottom: '-15%', left: '-30%', right: '-30%' },
});
