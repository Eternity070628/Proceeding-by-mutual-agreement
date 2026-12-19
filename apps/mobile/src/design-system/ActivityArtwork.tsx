import { ImageBackground, StyleSheet, View } from 'react-native';
import { Glass } from './Glass';
import { Copy } from './primitives';
import { color, radius, space } from './theme';

/** Decorative artwork shared by all activities. It never represents a venue or live weather. */
export function ActivityArtwork({ showLabel = true }: { showLabel?: boolean }) {
  return <ImageBackground source={require('./assets/outdoor-atmosphere.jpg')} resizeMode="cover" style={styles.image}
    accessible={false} imageStyle={styles.photo}>
    {showLabel && <View style={styles.overlay}><Glass><View style={styles.label}><Copy variant="small">当前活动</Copy></View></Glass></View>}
  </ImageBackground>;
}

const styles = StyleSheet.create({
  image: { height: 178, width: '100%', backgroundColor: color.primarySoft, borderRadius: radius.card },
  photo: { borderRadius: radius.card },
  overlay: { alignSelf: 'flex-start', margin: space.md },
  label: { paddingHorizontal: space.md, paddingVertical: 6 },
});
