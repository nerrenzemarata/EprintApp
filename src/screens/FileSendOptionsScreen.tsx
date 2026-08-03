import React from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView, Alert,
} from 'react-native';
import Svg, { Rect, Path, Circle } from 'react-native-svg';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'FileSendOptions'>;
};

function UsbIcon() {
  return (
    <Svg width={60} height={60} viewBox="0 0 60 60" fill="none">
      <Rect x="15" y="6" width="30" height="18" rx="4" fill="#263238"/>
      <Rect x="20" y="9" width="8" height="12" rx="2" fill="#b0bec5"/>
      <Rect x="32" y="9" width="8" height="12" rx="2" fill="#b0bec5"/>
      <Rect x="12" y="24" width="36" height="30" rx="5" fill="#37474f"/>
      <Circle cx="30" cy="42" r="4" fill="#22c55e"/>
    </Svg>
  );
}

function BtIcon() {
  return (
    <Svg width={60} height={60} viewBox="0 0 60 60" fill="none">
      <Path
        d="M30 8L30 52 M30 8L44 22L30 36L44 50 M30 52L16 38L30 24L16 10"
        stroke={T.navy}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function QrIcon() {
  return (
    <Svg width={60} height={60} viewBox="0 0 60 60" fill="none">
      <Rect x="8" y="8" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="13" y="13" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="34" y="8" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="39" y="13" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="8" y="34" width="18" height="18" rx="2" fill="none" stroke={T.navy} strokeWidth="3"/>
      <Rect x="13" y="39" width="8" height="8" rx="1" fill={T.navy}/>
      <Rect x="34" y="34" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="42" y="34" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="34" y="42" width="5" height="5" rx="1" fill={T.navy}/>
      <Rect x="42" y="42" width="10" height="10" rx="1" fill={T.navy}/>
    </Svg>
  );
}

export default function FileSendOptionsScreen({ navigation }: Props) {
  const handleBluetoothPress = () => {
    Alert.alert(
      'Bluetooth Under Maintenance',
      'Bluetooth file transfer is temporarily unavailable. Please use QR Code instead.',
      [{ text: 'OK' }]
    );
  };

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Choose How to Send Files</Text>
        <Text style={styles.sub}>Select your preferred method to transfer files for printing</Text>

        <View style={styles.optsRow}>

          {/* USB / Browse Files */}
          <TouchableOpacity
            style={styles.optBtn}
            onPress={() => navigation.navigate('UsbInsert')}
            activeOpacity={0.85}
          >
            <View style={styles.optIcon}>
              <UsbIcon />
            </View>
            <Text style={styles.optLbl}>USB Drive</Text>
            <Text style={styles.optDesc}>Insert your USB flash drive</Text>
          </TouchableOpacity>

          {/* Bluetooth — under maintenance, confirm before proceeding */}
          <TouchableOpacity
            style={styles.optBtn}
            onPress={handleBluetoothPress}
            activeOpacity={0.85}
          >
            <View style={styles.optIcon}>
              <BtIcon />
            </View>
            <Text style={styles.optLbl}>Bluetooth</Text>
            <Text style={styles.optDesc}>Send files from your phone</Text>
          </TouchableOpacity>

          {/* QR Code */}
          <TouchableOpacity
            style={styles.optBtn}
            onPress={() => navigation.navigate('QrUpload')}
            activeOpacity={0.85}
          >
            <View style={styles.optIcon}>
              <QrIcon />
            </View>
            <Text style={styles.optLbl}>QR Code</Text>
            <Text style={styles.optDesc}>Scan to upload files</Text>
          </TouchableOpacity>

        </View>
      </View>

      <StepBar active={1} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: T.bg,
  },
  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingHorizontal: 60,
    paddingBottom: 20,
    paddingTop: 120,
    gap: 20,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: T.navy,
  },
  sub: {
    fontSize: 13,
    color: T.muted,
    marginTop: -8,
  },
  optsRow: {
    flexDirection: 'row',
    gap: 24,
    marginTop: 8,
  },
  optBtn: {
    width: 200,
    paddingVertical: 28,
    paddingHorizontal: 18,
    backgroundColor: T.card,
    borderRadius: 24,
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    gap: 12,
    ...shadow,
  },
  optIcon: {
    width: 100,
    height: 100,
    backgroundColor: T.bg,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 2,
    shadowColor: T.navy,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
  },
  optLbl: {
    fontSize: 18,
    fontWeight: '800',
    color: T.navy,
  },
  optDesc: {
    fontSize: 12,
    color: T.muted,
    textAlign: 'center',
  },
});
