import React, { useState, useEffect, useRef } from 'react';
import { NavigationContainer, NavigationState, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ActivityIndicator, View, Alert, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FileServer, FsRemotePrint } from './modules/file-server';
import { RootStackParamList } from './src/types';

const navigationRef = createNavigationContainerRef<RootStackParamList>();

import { initDatabase } from './src/database';
import { startAdminServer } from './src/services/adminServer';
import { isAutoDetectEnabled, startAutoDetectLoop } from './src/services/readinessCheck';
import { sweepAbandonedUploads } from './src/services/fileCleanup';
import { AppState, PrintOptions } from './src/types';

const NAV_STATE_KEY = 'NAV_STATE';

import HomeScreen from './src/screens/HomeScreen';
import FileSendOptionsScreen from './src/screens/FileSendOptionsScreen';
import FileSelectionScreen from './src/screens/FileSelectionScreen';
import PrintOptionsScreen from './src/screens/PrintOptionsScreen';
import PaymentScreen from './src/screens/PaymentScreen';
import PrintingScreen from './src/screens/PrintingScreen';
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
      await initDatabase();
      setDbReady(true);
      // Always-on so the tablet's price/vouchers/etc. can be managed from a
      // phone on the same WiFi at any time, not just while Admin is open.
      startAdminServer().catch(() => {});
      isAutoDetectEnabled().then(on => { if (on) startAutoDetectLoop(); }).catch(() => {});
      sweepAbandonedUploads().catch(() => {});
      // Requested silently at boot so SMS alerts (printer/ESP32/jam/low-ink)
      // can fire the moment a problem happens, without interrupting a
      // customer mid-flow to ask for permission later.
      if (Platform.OS === 'android') {
        PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.SEND_SMS).catch(() => {});
      }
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
        if (isOwner) await Kiosk.startLockTask();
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
  );
}
