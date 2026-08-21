import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, Image, Alert, ActivityIndicator,
} from 'react-native';
import Svg, { Rect, Path, Text as SvgText } from 'react-native-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList, SelectedFile, AppState } from '../types';
import { UsbStorage, UsbFile } from '../../modules/usb-storage';
import { T, shadow, common } from '../theme';
import { saveTemplate, getSetting } from '../database';
import StepBar from '../components/StepBar';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'FileSelection'>;
  route: RouteProp<RootStackParamList, 'FileSelection'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};



function getFileColor(mimeType: string): string {
  if (mimeType.includes('pdf'))   return '#e53e3e';
  if (mimeType.includes('word') || mimeType.includes('document')) return '#2563eb';
  if (mimeType.includes('image')) return '#7c3aed';
  return '#475569';
}

function getFileLabel(mimeType: string): string {
  if (mimeType.includes('pdf'))  return 'PDF';
  if (mimeType.includes('word') || mimeType.includes('document')) return 'DOC';
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'JPG';
  if (mimeType.includes('png'))  return 'PNG';
  if (mimeType.includes('gif'))  return 'GIF';
  return 'FILE';
}

function FileThumbnail({ file, selected }: { file: UsbFile; selected: boolean }) {
  const isImage = file.mimeType.startsWith('image/');
  const color   = getFileColor(file.mimeType);
  const label   = getFileLabel(file.mimeType);

  return (
    <View style={[thumbStyles.wrap, selected && thumbStyles.wrapSelected]}>
      {isImage ? (
        <Image source={{ uri: `file://${file.path}` }} style={thumbStyles.img} resizeMode="cover" />
      ) : (
        <Svg width={86} height={104} viewBox="0 0 86 104">
          <Rect x="1" y="1" width="70" height="88" rx="8" fill={color}/>
          <Path d="M50 1 L72 23 L50 23 Z" fill="rgba(0,0,0,0.18)"/>
          <Path d="M50 1 L72 1 L72 23 Z" fill={color}/>
          <Path d="M22 68L34 38L46 68" stroke="white" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"/>
          <Path d="M26 58L42 58" stroke="white" strokeWidth="3.5" strokeLinecap="round"/>
          <SvgText x="13" y="86" fontFamily="sans-serif" fontSize="13" fontWeight="800" fill="white">
            {label}
          </SvgText>
        </Svg>
      )}
      {selected && (
        <View style={thumbStyles.overlay}>
          <Text style={thumbStyles.check}>✓</Text>
        </View>
      )}
    </View>
  );
}

const thumbStyles = StyleSheet.create({
  wrap: {
    width: 86, height: 104,
    borderRadius: 10,
    overflow: 'hidden',
  },
  wrapSelected: {
    borderWidth: 3,
    borderColor: T.navy,
  },
  img: { width: '100%', height: '100%' },
  overlay: {
    position: 'absolute',
    top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(26,42,108,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: { fontSize: 32, color: '#fff', fontWeight: '900' },
});

function formatSize(bytes: number): string {
  if (!bytes) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function FileSelectionScreen({ navigation, route, appState, updateAppState }: Props) {
  const templateMode = route.params?.templateMode ?? false;
  const [files, setFiles]         = useState<UsbFile[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [loading, setLoading]     = useState(true);
  const [usbGone, setUsbGone]     = useState(false);

  // Load files from USB on mount
  useEffect(() => {
    loadFiles();

    const sub = UsbStorage.addUsbUnmountedListener(() => {
      // Drive pulled mid-selection — bounce straight back to the "Insert USB"
      // screen so a stale selectedIdx can't be used to Continue with a file
      // that no longer exists on disk.
      setUsbGone(true);
      setFiles([]);
      setSelectedIdx(null);
      navigation.replace('UsbInsert');
    });
    return () => sub.remove();
  }, []);

  const loadFiles = async () => {
    setLoading(true);
    setUsbGone(false);
    try {
      const usbFiles = await UsbStorage.getFiles();
      setFiles(usbFiles);
    } catch (e: any) {
      Alert.alert('Error', e?.message ?? 'Could not read USB drive.');
    } finally {
      setLoading(false);
    }
  };

  const handleContinue = async () => {
    if (selectedIdx === null) {
      Alert.alert('No File Selected', 'Tap a file to select it before continuing.');
      return;
    }
    const usbFile = files[selectedIdx];
    try {
      setLoading(true);
      const cachedUri = await UsbStorage.copyToCache(usbFile.path);

      if (templateMode) {
        await saveTemplate(usbFile.name, cachedUri, usbFile.size, usbFile.mimeType);
        const hoursStr = await getSetting('template_expiry_hours', '2');
        Alert.alert(
          'Template Saved',
          `"${usbFile.name}" has been saved as a template. It will be available for ${hoursStr} hours.`,
          [{ text: 'OK', onPress: () => navigation.navigate('Templates') }],
        );
      } else {
        const selected: SelectedFile = {
          name: usbFile.name,
          uri:  cachedUri,
          size: usbFile.size,
          type: usbFile.mimeType,
        };
        updateAppState({ selectedFiles: [selected] });
        navigation.navigate('PrintOptions');
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message ?? 'Could not read file from USB.');
    } finally {
      setLoading(false);
    }
  };

  const selLabel = selectedIdx !== null
    ? `1 file selected: ${files[selectedIdx]?.name ?? ''}`
    : files.length > 0
    ? 'Tap a file to select'
    : usbGone
    ? 'USB drive removed'
    : 'No printable files found';

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Choose Your File:</Text>

        {!usbGone && (
          <View style={styles.reminderBanner}>
            <Text style={styles.reminderText}>
              📄 Only PDF files are accepted. Convert other file types to PDF before inserting your USB drive.
            </Text>
          </View>
        )}

        <View style={styles.card}>
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={T.navy} />
              <Text style={styles.loadingText}>Reading USB drive…</Text>
            </View>
          ) : usbGone ? (
            <View style={styles.center}>
              <Text style={styles.emptyIcon}>⚠️</Text>
              <Text style={styles.emptyTitle}>USB Drive Removed</Text>
              <Text style={styles.emptySub}>Please re-insert your USB drive.</Text>
              <TouchableOpacity style={styles.retryBtn} onPress={loadFiles}>
                <Text style={styles.retryBtnText}>Retry</Text>
              </TouchableOpacity>
            </View>
          ) : files.length === 0 ? (
            <View style={styles.center}>
              <Text style={styles.emptyIcon}>💾</Text>
              <Text style={styles.emptyTitle}>No Printable Files</Text>
              <Text style={styles.emptySub}>
                No PDF files found.{'\n'}Only PDF files can be printed from USB drives.
              </Text>
              <TouchableOpacity style={styles.retryBtn} onPress={loadFiles}>
                <Text style={styles.retryBtnText}>Refresh</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
              {files.map((file, idx) => (
                <TouchableOpacity
                  key={file.path}
                  style={styles.fileItem}
                  onPress={() => setSelectedIdx(prev => (prev === idx ? null : idx))}
                  activeOpacity={0.85}
                >
                  <FileThumbnail file={file} selected={selectedIdx === idx} />
                  <Text style={styles.fileName} numberOfLines={2}>{file.name}</Text>
                  {file.size > 0 && (
                    <Text style={styles.fileSize}>{formatSize(file.size)}</Text>
                  )}
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>

        {/* Footer */}
        <View style={styles.footer}>
          <Text style={styles.selInfo}>{selLabel}</Text>
          <TouchableOpacity
            style={[styles.contBtn, selectedIdx === null && styles.contBtnDisabled]}
            onPress={handleContinue}
            disabled={selectedIdx === null || loading}
          >
            <Text style={styles.contBtnText}>{templateMode ? 'Save as Template →' : 'Continue to Print Options →'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <StepBar active={1} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },

  main: {
    flex: 1,
    paddingHorizontal: 60,
    paddingTop: 60,
    paddingBottom: 0,
    gap: 16,
  },

  title: {
    fontSize: 28,
    fontWeight: '800',
    color: T.navy,
  },

  reminderBanner: {
    backgroundColor: 'rgba(240,180,41,0.14)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(240,180,41,0.4)',
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  reminderText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: T.navyDark,
    lineHeight: 18,
  },

  card: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 24,
    overflow: 'hidden',
    ...shadow,
  },

  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 32,
  },
  loadingText: { fontSize: 15, fontWeight: '700', color: T.navy, marginTop: 8 },
  emptyIcon:   { fontSize: 52 },
  emptyTitle:  { fontSize: 18, fontWeight: '800', color: T.navy },
  emptySub:    { fontSize: 13, color: T.muted, textAlign: 'center', lineHeight: 20 },
  retryBtn: {
    marginTop: 8,
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 28,
  },
  retryBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },

  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 28,
    gap: 20,
    rowGap: 24,
  },

  fileItem: {
    alignItems: 'center',
    gap: 8,
    width: 90,
  },

  fileName: {
    fontSize: 12,
    fontWeight: '700',
    color: T.navy,
    textAlign: 'center',
    maxWidth: 90,
  },

  fileSize: {
    fontSize: 10,
    color: T.muted,
    fontWeight: '600',
  },

  footer: {
    backgroundColor: T.card,
    borderRadius: 16,
    paddingHorizontal: 24,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
    ...shadow,
  },

  selInfo: {
    fontSize: 14,
    fontWeight: '700',
    color: T.navy,
    flex: 1,
    marginRight: 12,
  },

  contBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  contBtnDisabled: { opacity: 0.35 },
  contBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
});
