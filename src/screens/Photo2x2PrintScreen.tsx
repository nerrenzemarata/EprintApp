import React, { useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  SafeAreaView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { T } from '../theme';
import { UsbPrinter } from '../../modules/usb-printer';
import { getPrinterConfig } from '../services/printerConfig';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Photo2x2Print'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

export default function Photo2x2PrintScreen({ navigation, appState, updateAppState }: Props) {
  useEffect(() => {
    (async () => {
      try {
        if (appState.photo2x2Html) {
          const printerConfig = await getPrinterConfig();
          if (!printerConfig) throw new Error('No printer configured. Ask an admin to set one up in Admin → Printer.');
          // printToFileAsync (not printAsync) so this goes straight to the
          // kiosk's own configured printer via the same direct-IPP path every
          // other print job in this app uses — printAsync instead opens
          // Android's OS print dialog, which picks whatever printer the OS
          // happens to auto-discover (not necessarily the admin-configured
          // one) and adds its own memory-hungry rendering pipeline on top.
          const { uri } = await Print.printToFileAsync({ html: appState.photo2x2Html });
          try {
            await UsbPrinter.printDirect(
              printerConfig.host, uri, 'application/pdf', [], 1,
              printerConfig.port, appState.photo2x2Color ?? true,
            );
          } finally {
            FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          }
        }
      } catch (e: any) {
        Alert.alert('Print Error', e?.message ?? String(e));
      } finally {
        // Clear photo2x2 state and go home
        updateAppState({ photo2x2Html: undefined, photo2x2Color: undefined, estimatedPrice: 0 });
        navigation.navigate('Home');
      }
    })();
  }, []);

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.centered}>
        <ActivityIndicator size="large" color={T.gold} />
        <Text style={styles.title}>Printing…</Text>
        <Text style={styles.subtitle}>Please wait while your photos are sent to the printer.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
    paddingHorizontal: 40,
  },
  title: {
    fontSize: 24,
    fontWeight: '800',
    color: T.navy,
  },
  subtitle: {
    fontSize: 14,
    color: T.muted,
    fontWeight: '600',
    textAlign: 'center',
  },
});
