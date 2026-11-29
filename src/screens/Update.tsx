/** Shown instead of everything else when the PC's Botyard no longer answers an app this old. */
import { Linking, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_VERSION } from '../door';
import { BotBadge } from '../mascot/BotBadge';
import { portraitOf } from '../mascot/look';
import { useLook } from '../theme/prefs';
import { Button, Title, Txt } from '../ui/kit';

const HOST = portraitOf({ name: 'Lead', role: 'lead' });
const APP_PAGE = 'https://github.com/Venutian/botyard/releases/latest';

export function UpdateScreen({ onAgain }: { onAgain: () => void }) {
  const { t } = useLook();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.page, { paddingTop: insets.top + 48, paddingBottom: insets.bottom + 32 }]}>
      <View style={styles.hero}>
        <BotBadge who={HOST} size={132} state="waiting" />
      </View>
      <Title>Update the app</Title>
      <Txt color={t.ink2}>This app (version {APP_VERSION}) is too old for the Botyard on your PC. Install the newest app, then open it again. Your pairing is kept.</Txt>
      <Button label="Open the release page" onPress={() => { Linking.openURL(APP_PAGE).catch(() => undefined); }} />
      <Button label="Try again" kind="quiet" onPress={onAgain} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, gap: 14, paddingHorizontal: 22 },
  hero: { alignItems: 'center', marginBottom: 12 },
});
