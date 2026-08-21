import React, { useState, useEffect, useRef } from 'react';
import { NavigationContainer, NavigationState, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ActivityIndicator, View, Alert, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FileServer, FsRemotePrint } from './modules/file-server';
import * as KeepAwake from 'expo-keep-awake';
import { RootStackParamList } from './src/types';

const navigationRef = createNavigationContainerRef<RootStackParamList>();

import { initDatabase, getSetting } from './src/database';
import { startAdminServer } from './src/services/adminServer';
import { isAutoDetectEnabled, startAutoDetectLoop } from './src/services/readinessCheck';
import { sweepAbandonedUploads } from './src/services/fileCleanup';
import { startSmsCommandListener } from './src/services/smsCommands';
import { AppState, PrintOptions } from './src/types';

const NAV_STATE_KEY = 'NAV_STATE';
const CAMERA_PORT = 8082;

import HomeScreen from './src/screens/HomeScreen';
import FileSendOptionsScreen from './src/screens/FileSendOptionsScreen';
import FileSelectionScreen from './src/screens/FileSelectionScreen';
import PrintOptionsScreen from './src/screens/PrintOptionsScreen';
import PaymentScreen from './src/screens/PaymentScreen';
import PrintingScreen from './src/screens/PrintingScreen';
import SurveyScreen from './src/screens/SurveyScreen';
import CompletedScreen from './src/screens/CompletedScreen';
import PhotocopyScreen from './src/screens/PhotocopyScreen';
import BluetoothScreen from './src/screens/BluetoothScreen';
import QrScreen from './src/screens/QrScreen';
import UsbInsertScreen from './src/screens/UsbInsertScreen';
import AdminLoginScreen from './src/screens/admin/AdminLoginScreen';
import AdminDashboardScreen from './src/screens/admin/AdminDashboardScreen';
import TemplatesScreen from './src/screens/TemplatesScreen';
import SubscriptionScreen from './src/screens/SubscriptionScreen';
import TemplateLoginScreen from './src/screens/TemplateLoginScreen';
import Photo2x2Screen from './src/screens/Photo2x2Screen';
import Photo2x2PackagesScreen from './src/screens/Photo2x2PackagesScreen';
import Photo2x2PrintScreen from './src/screens/Photo2x2PrintScreen';
import IdleScreenSaver from './src/components/IdleScreenSaver';
import { Kiosk } from 'kiosk';

const Stack = createNativeStackNavigator<RootStackParamList>();

const defaultPrintOptions: PrintOptions = {
  paperSize: 'A4',
  color: false,
  copies: 1,
  orientation: 'portrait',
  selectedPages: [],
  totalPages: 1,
  fitToPage: true,
};

const defaultAppState: AppState = {
  selectedFiles: [],
  printOptions: defaultPrintOptions,
  estimatedPrice: 0,
};

export default function App() {
  const [dbReady, setDbReady] = useState(false);
  const [navReady, setNavReady] = useState(false);
  const [initialNavState, setInitialNavState] = useState<NavigationState | undefined>(undefined);
  const [appState, setAppState] = useState<AppState>(defaultAppState);

  useEffect(() => {
    const sub = FileServer.onRemotePrint((file: FsRemotePrint) => {
      Alert.alert('Remote Print', `Received: ${file.name}\nColor: ${file.color ? 'Yes' : 'No'}  Copies: ${file.copies}\nPrinting now...`);
      setAppState(prev => ({
        ...prev,
        selectedFiles: [{ name: file.name, uri: file.uri, size: file.size, type: file.type }],
        printOptions: {
          paperSize: 'A4',
          color: file.color,
          copies: file.copies,
          orientation: file.orientation,
          selectedPages: [],
          totalPages: 1,
          fitToPage: true,
        },
        estimatedPrice: 0,
      }));
      setTimeout(() => {
        if (navigationRef.isReady()) {
          navigationRef.reset({ index: 0, routes: [{ name: 'Home' }, { name: 'Printing' }] });
        }
      }, 300);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const init = async () => {
      // Kiosk display must never fully sleep — Android's own screen timeout
      // would otherwise power the display off and need the physical power
      // button to wake it back up, bypassing our own dim/idle handling
      // (IdleScreenSaver) entirely.
      KeepAwake.activateKeepAwakeAsync().catch(() => {});
      await initDatabase();
      setDbReady(true);
      // Always-on so the tablet's price/vouchers/etc. can be managed from a
      // phone on the same WiFi at any time, not just while Admin is open.
      startAdminServer().catch(() => {});
      // Keeps printer/ESP32 traffic on WiFi even once an always-on VPN
      // (Tailscale) takes over as the default network — see the native
      // function's own comment for why this is needed.
      FileServer.bindWifiForLocalTraffic().catch(() => {});
      // Reinforces auto-reconnect specifically to the kiosk's configured WiFi
      // network (Admin → Printer tab), on top of the generic reconnect nudge
      // above — see project_wifi_auto_reconnect memory. No-op if not yet
      // configured or on Android < 10.
      Promise.all([
        getSetting('wifi_ssid', ''),
        getSetting('wifi_password', ''),
      ]).then(([ssid, password]) => {
        if (ssid && password) FileServer.suggestWifiNetwork(ssid, password).catch(() => {});
      }).catch(() => {});
      isAutoDetectEnabled().then(on => { if (on) startAutoDetectLoop(); }).catch(() => {});
      sweepAbandonedUploads().catch(() => {});
      // Requested silently at boot so SMS alerts (printer/ESP32/jam/low-ink)
      // can fire the moment a problem happens, without interrupting a
      // customer mid-flow to ask for permission later.
      if (Platform.OS === 'android') {
        PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.SEND_SMS).catch(() => {});
        PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS)
          .then(result => { if (result === PermissionsAndroid.RESULTS.GRANTED) startSmsCommandListener(); })
          .catch(() => {});
      }
      // Camera monitor: always-on from boot (not tied to being on any
      // particular screen) so the remote admin's Camera view works any time,
      // matching the admin server above. Photo2x2Screen still pauses this
      // itself right before it needs the physical camera exclusively.
      //
      // openCamera() can transiently fail right at cold boot (camera HW /
      // CameraService not fully ready yet, briefly held by another app,
      // etc.) — that used to be a silent, permanent failure for the rest of
      // the session since nothing ever retried. Retry a few times with a
      // growing delay before giving up; the one-time Admin → Camera setup
      // flow (AdminDashboardScreen) is the fallback if it's a genuine
      // permission problem rather than a timing one.
      (async () => {
        try {
          if (Platform.OS === 'android') {
            const results = await PermissionsAndroid.requestMultiple([
              PermissionsAndroid.PERMISSIONS.CAMERA,
              PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
            ]);
            if (results[PermissionsAndroid.PERMISSIONS.CAMERA] !== PermissionsAndroid.RESULTS.GRANTED) return;
          }
          const delaysMs = [0, 2000, 4000];
          for (let i = 0; i < delaysMs.length; i++) {
            if (delaysMs[i] > 0) await new Promise(r => setTimeout(r, delaysMs[i]));
            try {
              await FileServer.startCameraServer(CAMERA_PORT);
              break;
            } catch (_) {
              if (i === delaysMs.length - 1) throw _;
            }
          }
        } catch (_) {}
      })();
      try {
        const saved = await AsyncStorage.getItem(NAV_STATE_KEY);
        if (saved) {
          setInitialNavState(JSON.parse(saved));
        }
      } catch (_) {}
      setNavReady(true);
      // Lock into kiosk mode on launch — only Admin login (see AdminLoginScreen)
      // can exit it. No-ops harmlessly if this device isn't Device Owner yet.
      try {
        const isOwner = await Kiosk.isDeviceOwner();
        const lockEnabled = (await getSetting('kiosk_lock_enabled', '1')) !== '0';
        if (isOwner && lockEnabled) await Kiosk.startLockTask();
      } catch (_) {}
    };
    init();
  }, []);

  const onNavStateChange = async (state: NavigationState | undefined) => {
    if (!state) return;
    // Don't persist Home screen — fresh start on next launch
    const currentRoute = state.routes[state.index]?.name;
    if (currentRoute === 'Home') {
      await AsyncStorage.removeItem(NAV_STATE_KEY);
    } else {
      await AsyncStorage.setItem(NAV_STATE_KEY, JSON.stringify(state));
    }
  };

  const updateAppState = (updates: Partial<AppState>) => {
    setAppState(prev => ({ ...prev, ...updates }));
  };

  const resetApp = () => {
    setAppState(defaultAppState);
  };

  if (!dbReady || !navReady) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#f0f2ff' }}>
        <ActivityIndicator size="large" color="#667eea" />
      </View>
    );
  }

  return (
    <IdleScreenSaver>
    <NavigationContainer ref={navigationRef} initialState={initialNavState} onStateChange={onNavStateChange}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Photocopy">
          {props => <PhotocopyScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="FileSendOptions" component={FileSendOptionsScreen} />
        <Stack.Screen name="UsbInsert" component={UsbInsertScreen} />
        <Stack.Screen name="Bluetooth">
          {props => <BluetoothScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="QrUpload">
          {props => <QrScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="FileSelection">
          {props => <FileSelectionScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="PrintOptions">
          {props => <PrintOptionsScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Payment">
          {props => <PaymentScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Printing">
          {props => <PrintingScreen {...props} appState={appState} />}
        </Stack.Screen>
        <Stack.Screen name="Survey">
          {props => <SurveyScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Completed">
          {props => <CompletedScreen {...props} appState={appState} resetApp={resetApp} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="AdminLogin" component={AdminLoginScreen} />
        <Stack.Screen name="AdminDashboard" component={AdminDashboardScreen} />
        <Stack.Screen name="Templates">
          {props => <TemplatesScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Subscription">
          {props => <SubscriptionScreen {...props} appState={appState} />}
        </Stack.Screen>
        <Stack.Screen name="TemplateLogin" component={TemplateLoginScreen} />
        <Stack.Screen name="Photo2x2">
          {props => <Photo2x2Screen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Photo2x2Packages">
          {props => <Photo2x2PackagesScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
        <Stack.Screen name="Photo2x2Print">
          {props => <Photo2x2PrintScreen {...props} appState={appState} updateAppState={updateAppState} />}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
    </IdleScreenSaver>
  );
}
