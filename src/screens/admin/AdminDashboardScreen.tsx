import React, { useState, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, TextInput, FlatList, Alert, PermissionsAndroid, Linking, Platform,
  BackHandler,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { WebView } from 'react-native-webview';
import * as DocumentPicker from 'expo-document-picker';
import { RootStackParamList, Transaction, Template, Subscription, SurveyResponse } from '../../types';
import {
  getTransactions, getTotalRevenue, getTodayRevenue,
  getAllPricing, updatePricing,
  createVoucher, createVouchers, getAllVouchers, deleteVoucher,
  getAllTemplates, getAllSubscriptions, deleteTemplate,
  getSetting, setSetting,
  getAdminUsername, updateAdminPassword,
  getSurveyStats, getSurveyResponses,
  createBackup, resetAllData, restoreBackup, getBackups, BackupInfo,
  getSalesReport, SalesReport, SalesDayStats,
} from '../../database';
import { printSurveyReport } from '../../services/surveyReport';
import { printSalesReport } from '../../services/salesReport';
import { SURVEY_QUESTION_FIELDS, SURVEY_QUESTION_DEFAULTS, SurveyQuestionKey } from '../../services/surveyQuestions';
import { Voucher } from '../../types';
import { T, shadow } from '../../theme';
import HexBackground from '../../components/HexBackground';
import { UsbPrinter, DiscoveredPrinter } from '../../../modules/usb-printer';
import { getPrinterConfig, setPrinterConfig, PrinterConfig } from '../../services/printerConfig';
import { Kiosk } from 'kiosk';
import {
  loadESP32IP, saveESP32IP, discoverESP32Devices, connectToESP32,
} from '../../bluetooth/ESP32Service';
import { FileServer } from '../../../modules/file-server';
import { ADMIN_PORT } from '../../services/adminServer';
import {
  isAutoDetectEnabled, setAutoDetectEnabled, checkAndAutoToggleSystem,
} from '../../services/readinessCheck';
import { getMachineName, setMachineName, getNotifyNumber, setNotifyNumber } from '../../services/smsAlerts';
import { getBatteryStatus, BatteryStatus } from '../../services/battery';
import { formatDate, formatDateTime } from '../../utils/formatDate';
import { PHOTO2X2_PACKAGES, photo2x2PriceKey } from '../../services/photo2x2Packages';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'AdminDashboard'>;
};

type Tab = 'overview' | 'transactions' | 'pricing' | 'vouchers' | 'templates' | 'printer' | 'remote' | 'survey' | 'camera' | 'backup';

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'overview',     label: 'Overview',     icon: '📊' },
  { key: 'transactions', label: 'Transactions',  icon: '🧾' },
  { key: 'pricing',      label: 'Pricing',       icon: '💰' },
  { key: 'vouchers',     label: 'Vouchers',      icon: '🎟️' },
  { key: 'templates',    label: 'Templates',     icon: '📋' },
  { key: 'printer',      label: 'Printer',       icon: '🖨️' },
  { key: 'remote',       label: 'Remote',        icon: '📱' },
  { key: 'survey',       label: 'Survey',        icon: '📝' },
  { key: 'camera',       label: 'Camera',        icon: '📷' },
  { key: 'backup',       label: 'Backup',        icon: '💾' },
];

const CAMERA_PORT = 8082;

type TxPeriod = 'all' | 'today' | 'week' | 'month' | 'year';
const TX_PERIODS: { key: TxPeriod; label: string }[] = [
  { key: 'all',   label: 'All' },
  { key: 'today', label: 'Today' },
  { key: 'week',  label: 'This Week' },
  { key: 'month', label: 'This Month' },
  { key: 'year',  label: 'This Year' },
];

const filterTransactionsByPeriod = (txs: Transaction[], period: TxPeriod): Transaction[] => {
  if (period === 'all') return txs;
  const now = new Date();
  const startOfToday = new Date(now); startOfToday.setUTCHours(0, 0, 0, 0);
  let boundary: Date;
  if (period === 'today') boundary = startOfToday;
  else if (period === 'week') { boundary = new Date(startOfToday); boundary.setUTCDate(boundary.getUTCDate() - 6); }
  else if (period === 'month') boundary = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  else boundary = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
  return txs.filter(t => new Date(t.timestamp) >= boundary);
};

type VoucherFilter = 'all' | 'active' | 'expired' | 'used' | 'survey';
const VOUCHER_FILTERS: { key: VoucherFilter; label: string }[] = [
  { key: 'all',     label: 'All' },
  { key: 'active',  label: 'Active' },
  { key: 'expired', label: 'Expired' },
  { key: 'used',    label: 'Used' },
  { key: 'survey',  label: 'Survey' },
];

const filterVouchers = (vs: Voucher[], filter: VoucherFilter): Voucher[] => {
  if (filter === 'all') return vs;
  if (filter === 'survey') return vs.filter(v => v.source === 'survey');
  return vs.filter(v => v.status === filter);
};

export default function AdminDashboardScreen({ navigation }: Props) {
  const [activeTab, setActiveTab]         = useState<Tab>('overview');
  const [txPeriod, setTxPeriod]           = useState<TxPeriod>('all');
  const [totalRevenue, setTotalRevenue]   = useState(0);
  const [todayRevenue, setTodayRevenue]   = useState(0);
  const [totalTx, setTotalTx]             = useState(0);
  const [transactions, setTransactions]   = useState<Transaction[]>([]);
  const [pricing, setPricing]             = useState<{ paperSize: string; colorMode: string; pricePerPage: number }[]>([]);
  const [editingPrice, setEditingPrice]   = useState<{ [key: string]: string }>({});
  const [photoPrices, setPhotoPrices]     = useState<{ [id: string]: { bw: string; color: string } }>({});
  const [vouchers, setVouchers]           = useState<Voucher[]>([]);
  const [voucherAmount, setVoucherAmount] = useState('');
  const [voucherQty, setVoucherQty] = useState('1');
  const [voucherExpiryDays, setVoucherExpiryDays] = useState('0');
  const [voucherFilter, setVoucherFilter] = useState<VoucherFilter>('all');
  const [allTemplates, setAllTemplates]   = useState<Template[]>([]);
  const [allSubs, setAllSubs]             = useState<Subscription[]>([]);
  const [expiryHoursInput, setExpiryHoursInput]   = useState('2');
  const [subPriceInput, setSubPriceInput]           = useState('99');

  const [printerConfig, setPrinterConfigState] = useState<PrinterConfig | null>(null);
  const [discovering, setDiscovering]           = useState(false);
  const [discovered, setDiscovered]             = useState<DiscoveredPrinter[]>([]);
  const [manualHost, setManualHost]             = useState('');
  const [manualPort, setManualPort]             = useState('631');
  const [testingPrint, setTestingPrint]         = useState(false);
  const [manualPrintFile, setManualPrintFile]   = useState<{ uri: string; name: string; mimeType: string } | null>(null);
  const [manualPrintCopies, setManualPrintCopies] = useState('1');
  const [manualPrintColor, setManualPrintColor]   = useState(true);
  const [manualPrinting, setManualPrinting]       = useState(false);

  const [esp32Ip, setEsp32IpState]         = useState('');
  const [esp32Scanning, setEsp32Scanning]  = useState(false);
  const [esp32ScanProgress, setEsp32ScanProgress] = useState(0);
  const [esp32Found, setEsp32Found]        = useState<string[]>([]);
  const [esp32ManualIp, setEsp32ManualIp]  = useState('');
  const [esp32Testing, setEsp32Testing]    = useState(false);
  const [wifiSsid, setWifiSsid]            = useState('');
  const [wifiPassword, setWifiPassword]    = useState('');
  const [savingWifi, setSavingWifi]        = useState(false);
  const [autoDetectOn, setAutoDetectOnState] = useState(false);
  const [autoDetectBusy, setAutoDetectBusy]  = useState(false);
  const [freePrintOn, setFreePrintOnState]   = useState(false);
  const [togglingFreePrint, setTogglingFreePrint] = useState(false);
  const [screenSaverModeOn, setScreenSaverModeOnState] = useState(false);
  const [togglingScreenSaverMode, setTogglingScreenSaverMode] = useState(false);
  const [dimDelayInput, setDimDelayInput] = useState('10');
  const [savingDimDelay, setSavingDimDelay] = useState(false);
  const [kioskLockOnLogout, setKioskLockOnLogoutState] = useState(true);
  const [togglingKioskLock, setTogglingKioskLock] = useState(false);
  const [homeCameraPreviewOn, setHomeCameraPreviewOnState] = useState(true);
  const [togglingHomeCameraPreview, setTogglingHomeCameraPreview] = useState(false);

  const [adminUsername, setAdminUsername]   = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword]       = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const [machineNameInput, setMachineNameInput] = useState('');
  const [notifyNumberInput, setNotifyNumberInput] = useState('');
  const [savingAlertSettings, setSavingAlertSettings] = useState(false);

  const [remoteUrl, setRemoteUrl] = useState('');
  const [tailscaleUrl, setTailscaleUrl] = useState('');
  const [checkingTailscale, setCheckingTailscale] = useState(false);
  const [systemEnabled, setSystemEnabledState] = useState(true);
  const [togglingSystem, setTogglingSystem] = useState(false);

  const [surveyEnabled, setSurveyEnabledState] = useState(true);
  const [togglingSurvey, setTogglingSurvey]     = useState(false);
  const [surveyStats, setSurveyStats] = useState({ total: 0, avgSpeed: 0, avgQuality: 0, avgEase: 0, wouldReturnPct: 0, reliabilityBreakdown: [] as { reliability: string; count: number }[] });

  const [creatingBackup, setCreatingBackup] = useState(false);
  const [resettingData, setResettingData]   = useState(false);
  const [restoringFile, setRestoringFile]   = useState<string | null>(null);
  const [backups, setBackups]               = useState<{ fileName: string; size: number; modifiedAt: number }[]>([]);

  const [rewardAmountInput, setRewardAmountInput]         = useState('10');
  const [rewardExpiryDaysInput, setRewardExpiryDaysInput] = useState('0');
  const [rewardEnabled, setRewardEnabledState] = useState(true);
  const [togglingReward, setTogglingReward]    = useState(false);
  const [questionInputs, setQuestionInputs] = useState<Record<SurveyQuestionKey, string>>({ ...SURVEY_QUESTION_DEFAULTS });
  const [savingQuestions, setSavingQuestions] = useState(false);
  const [surveyResponses, setSurveyResponses] = useState<SurveyResponse[]>([]);
  const [printingReport, setPrintingReport]   = useState(false);
  const [camError, setCamError] = useState('');
  const [camStreamKey, setCamStreamKey] = useState(0);
  const [camSettingUp, setCamSettingUp] = useState(false);

  const [salesReport, setSalesReport] = useState<SalesReport | null>(null);
  const [printingSales, setPrintingSales] = useState(false);
  const [inkLevels, setInkLevels] = useState<{ supported: boolean; markers: { name: string; color: string; type: string; level: number }[] } | null>(null);
  const [checkingInk, setCheckingInk] = useState(false);
  const [battery, setBattery] = useState<BatteryStatus | null>(null);

  // silent=true for the background poll below — skips the button's "…"
  // spinner state so it doesn't flicker every few seconds; the manual
  // Refresh button still shows it for immediate feedback on a tap.
  const refreshTailscale = (silent = false) => {
    if (!silent) setCheckingTailscale(true);
    FileServer.getTailscaleIp()
      .then(ip => setTailscaleUrl(ip && ip !== '0.0.0.0' ? `https://${ip}:${ADMIN_PORT}` : ''))
      .catch(() => setTailscaleUrl(''))
      .finally(() => { if (!silent) setCheckingTailscale(false); });
  };

  useEffect(() => {
    loadData(); loadPrinterConfig(); loadEsp32Ip(); loadWifiCreds();
    FileServer.getLocalIp().then(ip => { if (ip) setRemoteUrl(`https://${ip}:${ADMIN_PORT}`); }).catch(() => {});
    refreshTailscale();
    getAdminUsername().then(setAdminUsername).catch(() => {});
    getMachineName().then(setMachineNameInput).catch(() => {});
    getNotifyNumber().then(setNotifyNumberInput).catch(() => {});
    loadBackups();

    loadBattery();
    const batteryTimer = setInterval(loadBattery, 30_000);
    // Picks up Tailscale connecting/disconnecting on its own — no need to
    // tap Refresh. Just a local network-interface scan, so cheap enough to
    // poll often.
    const tailscaleTimer = setInterval(() => refreshTailscale(true), 5_000);
    return () => { clearInterval(batteryTimer); clearInterval(tailscaleTimer); };
  }, []);

  const loadBattery = () => {
    getBatteryStatus().then(setBattery).catch(() => {});
  };

  // A dropped MJPEG frame (camera briefly busy, server mid-restart) used to
  // leave this tab stuck on a dead frame with just a static error message —
  // no recovery short of switching tabs away and back. Auto-retry every 5s
  // while errored, bumping the key to force the WebView to reload the stream.
  useEffect(() => {
    if (!camError) return;
    const t = setTimeout(() => {
      setCamStreamKey(k => k + 1);
      setCamError('');
    }, 5000);
    return () => clearTimeout(t);
  }, [camError]);

  // One-time Camera setup: explicitly requests permission (Android only ever
  // shows the system dialog once — after a Deny it silently no-ops forever
  // unless the user is walked to Settings) and force-restarts the native
  // capture pipeline, rather than relying on the silent boot-time attempt in
  // App.tsx. Run once from the tablet during initial setup, or any time the
  // feed shows the error banner below.
  const handleCameraSetup = async () => {
    setCamSettingUp(true);
    try {
      if (Platform.OS === 'android') {
        const results = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.CAMERA,
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        ]);
        if (results[PermissionsAndroid.PERMISSIONS.CAMERA] !== PermissionsAndroid.RESULTS.GRANTED) {
          Alert.alert(
            'Camera Permission Needed',
            'EPrint needs Camera access for the live preview. Open Settings → Permissions → Camera, allow it, then tap Camera Setup again.',
            [
              { text: 'Open Settings', onPress: () => Linking.openSettings() },
              { text: 'Cancel', style: 'cancel' },
            ],
          );
          return;
        }
      }
      await FileServer.stopCameraServer().catch(() => {});
      await FileServer.startCameraServer(CAMERA_PORT);
      await setSetting('camera_setup_done', '1');
      setCamError('');
      setCamStreamKey(k => k + 1);
      Alert.alert('Camera Enabled', 'The camera is set up and will now start automatically every time the kiosk boots.');
    } catch (e: any) {
      Alert.alert('Setup Failed', e?.message ?? 'Could not start the camera. Make sure no other app is using it, then try again.');
    } finally {
      setCamSettingUp(false);
    }
  };

  const loadBackups = () => {
    getBackups().then(setBackups).catch(() => {});
  };

  const handleSaveAlertSettings = async () => {
    setSavingAlertSettings(true);
    try {
      await Promise.all([
        setMachineName(machineNameInput),
        setNotifyNumber(notifyNumberInput),
      ]);
      Alert.alert('Saved', 'Machine name and notify number updated.');
    } finally {
      setSavingAlertSettings(false);
    }
  };

  const handleChangePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      Alert.alert('Error', 'Fill in all three password fields.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Error', 'New password and confirmation do not match.');
      return;
    }
    setChangingPassword(true);
    try {
      const result = await updateAdminPassword(adminUsername, currentPassword, newPassword);
      if (result.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
        Alert.alert('Password Changed', 'Use the new password next time you log in.');
      } else {
        Alert.alert('Error', result.message ?? 'Could not change password.');
      }
    } finally {
      setChangingPassword(false);
    }
  };

  const loadData = async () => {
    const [rev, todayRev, txs, prices, vs, tmpl, subs, expiryH, subP, sysEnabled, surveyEn, surveyStatsResult, rewardAmt, rewardDays, rewardEn, freePrintEn, screenSaverEn, dimDelaySec, kioskLockEn, homeCameraPreviewEn] = await Promise.all([
      getTotalRevenue(), getTodayRevenue(), getTransactions(), getAllPricing(), getAllVouchers(),
      getAllTemplates(), getAllSubscriptions(),
      getSetting('template_expiry_hours', '2'), getSetting('subscription_price', '99'),
      getSetting('system_enabled', '1'),
      getSetting('survey_enabled', '1'), getSurveyStats(),
      getSetting('survey_reward_amount', '10'), getSetting('survey_reward_expiry_days', '0'),
      getSetting('survey_reward_enabled', '1'),
      getSetting('free_print_enabled', '0'),
      getSetting('screen_saver_mode', '0'),
      getSetting('screen_dim_delay_seconds', '10'),
      getSetting('kiosk_lock_enabled', '1'),
      getSetting('home_camera_preview_enabled', '1'),
    ]);
    getSurveyResponses(200).then(setSurveyResponses).catch(() => {});
    getSalesReport().then(setSalesReport).catch(() => {});
    Promise.all(PHOTO2X2_PACKAGES.flatMap(p => [
      getSetting(photo2x2PriceKey(p.id, 'bw'), String(p.defaultPriceBw)),
      getSetting(photo2x2PriceKey(p.id, 'color'), String(p.defaultPriceColor)),
    ])).then(values => {
      const next: { [id: string]: { bw: string; color: string } } = {};
      PHOTO2X2_PACKAGES.forEach((p, i) => { next[p.id] = { bw: values[i * 2], color: values[i * 2 + 1] }; });
      setPhotoPrices(next);
    }).catch(() => {});
    Promise.all(SURVEY_QUESTION_FIELDS.map(f => getSetting(f.key, SURVEY_QUESTION_DEFAULTS[f.key])))
      .then(values => {
        const next: Record<SurveyQuestionKey, string> = { ...SURVEY_QUESTION_DEFAULTS };
        SURVEY_QUESTION_FIELDS.forEach((f, i) => { next[f.key] = values[i]; });
        setQuestionInputs(next);
      }).catch(() => {});
    setTotalRevenue(rev);
    setTodayRevenue(todayRev);
    setTransactions(txs);
    setTotalTx(txs.length);
    setPricing(prices);
    setVouchers(vs);
    setAllTemplates(tmpl);
    setAllSubs(subs);
    setExpiryHoursInput(expiryH);
    setSubPriceInput(subP);
    setSystemEnabledState(sysEnabled !== '0');
    setSurveyEnabledState(surveyEn !== '0');
    setSurveyStats(surveyStatsResult);
    setRewardAmountInput(rewardAmt);
    setRewardExpiryDaysInput(rewardDays);
    setRewardEnabledState(rewardEn !== '0');
    setFreePrintOnState(freePrintEn === '1');
    setScreenSaverModeOnState(screenSaverEn === '1');
    setDimDelayInput(dimDelaySec);
    setKioskLockOnLogoutState(kioskLockEn !== '0');
    setHomeCameraPreviewOnState(homeCameraPreviewEn !== '0');
    isAutoDetectEnabled().then(setAutoDetectOnState).catch(() => {});
    const ep: { [k: string]: string } = {};
    prices.forEach(p => { ep[`${p.paperSize}-${p.colorMode}`] = p.pricePerPage.toString(); });
    setEditingPrice(ep);
  };

  const handleToggleSystem = () => {
    const goingDisabled = systemEnabled;
    Alert.alert(
      goingDisabled ? 'Disable System?' : 'Enable System?',
      goingDisabled
        ? 'Customers will see "Temporarily Unavailable" on the kiosk and won\'t be able to start a print, photocopy, or any other job until you re-enable it.'
        : 'The kiosk will accept customers again immediately.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: goingDisabled ? 'Disable' : 'Enable',
          style: goingDisabled ? 'destructive' : 'default',
          onPress: async () => {
            setTogglingSystem(true);
            try {
              await setSetting('system_enabled', goingDisabled ? '0' : '1');
              setSystemEnabledState(!goingDisabled);
            } finally {
              setTogglingSystem(false);
            }
          },
        },
      ]
    );
  };

  const handleToggleAutoDetect = async () => {
    const turningOn = !autoDetectOn;
    setAutoDetectBusy(true);
    try {
      await setAutoDetectEnabled(turningOn);
      setAutoDetectOnState(turningOn);
      if (turningOn) {
        // Run one check immediately so the toggle gives instant feedback
        // instead of waiting for the first background interval.
        const result = await checkAndAutoToggleSystem();
        setSystemEnabledState(result.systemEnabled);
        Alert.alert(
          result.systemEnabled ? 'Auto-Detect On — Everything Looks Good' : 'Auto-Detect On — Kiosk Auto-Disabled',
          `Printer: ${result.printerReady ? '✅' : '❌'} ${result.printerMessage}\n` +
          `Cash Acceptor: ${result.esp32Ready ? '✅' : '❌'} ${result.esp32Message}\n\n` +
          `Will keep re-checking every 30 seconds while this is on.`
        );
      }
    } catch (e: any) {
      Alert.alert('Failed', e?.message ?? 'Unknown error');
    } finally {
      setAutoDetectBusy(false);
    }
  };

  const handleToggleFreePrint = async () => {
    const turningOn = !freePrintOn;
    setTogglingFreePrint(true);
    try {
      await setSetting('free_print_enabled', turningOn ? '1' : '0');
      setFreePrintOnState(turningOn);
    } finally {
      setTogglingFreePrint(false);
    }
  };

  const handleToggleHomeCameraPreview = async () => {
    const turningOn = !homeCameraPreviewOn;
    setTogglingHomeCameraPreview(true);
    try {
      await setSetting('home_camera_preview_enabled', turningOn ? '1' : '0');
      setHomeCameraPreviewOnState(turningOn);
    } finally {
      setTogglingHomeCameraPreview(false);
    }
  };

  const handleToggleScreenSaverMode = async () => {
    const turningOn = !screenSaverModeOn;
    setTogglingScreenSaverMode(true);
    try {
      await setSetting('screen_saver_mode', turningOn ? '1' : '0');
      setScreenSaverModeOnState(turningOn);
    } finally {
      setTogglingScreenSaverMode(false);
    }
  };

  const handleSaveDimDelay = async () => {
    const val = parseFloat(dimDelayInput);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid number of seconds.'); return; }
    setSavingDimDelay(true);
    try {
      await setSetting('screen_dim_delay_seconds', String(val));
      Alert.alert('Saved', `Screen now dims after ${val}s idle.`);
    } finally {
      setSavingDimDelay(false);
    }
  };

  const handleToggleKioskLock = async () => {
    const turningOn = !kioskLockOnLogout;
    setTogglingKioskLock(true);
    try {
      await setSetting('kiosk_lock_enabled', turningOn ? '1' : '0');
      setKioskLockOnLogoutState(turningOn);
      // Turning it off mid-session should free the tablet immediately, not just on next logout.
      if (!turningOn) { try { await Kiosk.stopLockTask(); } catch (_) {} }
    } finally {
      setTogglingKioskLock(false);
    }
  };

  const handleToggleSurvey = async () => {
    const turningOn = !surveyEnabled;
    setTogglingSurvey(true);
    try {
      await setSetting('survey_enabled', turningOn ? '1' : '0');
      setSurveyEnabledState(turningOn);
    } finally {
      setTogglingSurvey(false);
    }
  };

  const handleToggleReward = async () => {
    const turningOn = !rewardEnabled;
    setTogglingReward(true);
    try {
      await setSetting('survey_reward_enabled', turningOn ? '1' : '0');
      setRewardEnabledState(turningOn);
    } finally {
      setTogglingReward(false);
    }
  };

  const handleSaveQuestions = async () => {
    setSavingQuestions(true);
    try {
      await Promise.all(
        SURVEY_QUESTION_FIELDS.map(f =>
          setSetting(f.key, questionInputs[f.key].trim() || SURVEY_QUESTION_DEFAULTS[f.key])
        )
      );
      Alert.alert('Saved', 'Survey question wording updated.');
    } finally {
      setSavingQuestions(false);
    }
  };

  const handleResetQuestions = () => {
    setQuestionInputs({ ...SURVEY_QUESTION_DEFAULTS });
  };

  const formatBackupSummary = (b: BackupInfo) =>
    `${b.fileName}\n\n` +
    `Transactions: ${b.counts.transactions}\n` +
    `Vouchers: ${b.counts.vouchers}\n` +
    `Templates: ${b.counts.templates}\n` +
    `Subscriptions: ${b.counts.subscriptions}\n` +
    `Survey Responses: ${b.counts.surveyResponses}`;

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      const backup = await createBackup();
      loadBackups();
      Alert.alert('Backup Created', formatBackupSummary(backup));
    } catch (e: any) {
      Alert.alert('Backup Failed', e?.message ?? 'Unknown error');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleResetAllData = () => {
    Alert.alert(
      'Reset All Data?',
      'This permanently deletes all transactions, vouchers, templates, subscriptions, and survey responses. ' +
      'Pricing, settings, and your admin login are kept.\n\n' +
      'A backup of everything is saved automatically first, so nothing is lost for good.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Backup & Reset',
          style: 'destructive',
          onPress: async () => {
            setResettingData(true);
            try {
              const { backup } = await resetAllData();
              loadBackups();
              Alert.alert('Backup & Reset Complete', formatBackupSummary(backup));
              await loadData();
            } catch (e: any) {
              Alert.alert('Reset Failed', e?.message ?? 'Unknown error');
            } finally {
              setResettingData(false);
            }
          },
        },
      ]
    );
  };

  const handleRestoreBackup = (fileName: string) => {
    if (restoringFile) return;
    Alert.alert(
      'Restore This Backup?',
      `Your CURRENT data will be replaced with what's in "${fileName}".\n\n` +
      'A fresh backup of what\'s here right now is saved first, so this is never a one-way trip. ' +
      'The app will close automatically once the restore finishes — reopen it to see the restored data.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          style: 'destructive',
          onPress: async () => {
            setRestoringFile(fileName);
            try {
              await restoreBackup(fileName);
              Alert.alert(
                'Restore Complete',
                'The app will now close. Reopen it from the home screen to see the restored data.',
                [{ text: 'OK', onPress: () => BackHandler.exitApp() }],
              );
            } catch (e: any) {
              Alert.alert('Restore Failed', e?.message ?? 'Unknown error');
              setRestoringFile(null);
            }
          },
        },
      ]
    );
  };

  const handleSaveSurveyReward = async () => {
    const amount = parseFloat(rewardAmountInput);
    if (isNaN(amount) || amount <= 0) { Alert.alert('Error', 'Enter a valid reward amount.'); return; }
    const days = parseInt(rewardExpiryDaysInput, 10);
    if (isNaN(days) || days < 0) { Alert.alert('Error', 'Enter a valid number of days (0 = never expires).'); return; }
    await Promise.all([
      setSetting('survey_reward_amount', String(amount)),
      setSetting('survey_reward_expiry_days', String(days)),
    ]);
    Alert.alert('Saved', `Survey reward set to ₱${amount} · ${days === 0 ? 'never expires' : `expires after ${days} day${days === 1 ? '' : 's'}`}.`);
  };

  const handlePrintReport = async () => {
    setPrintingReport(true);
    try {
      await printSurveyReport();
      Alert.alert('Report Sent', 'The daily sales & survey report was sent to the kiosk printer.');
    } catch (e: any) {
      Alert.alert('Print Failed', e?.message ?? 'Unknown error');
    } finally {
      setPrintingReport(false);
    }
  };

  const handlePrintSalesReport = async () => {
    setPrintingSales(true);
    try {
      await printSalesReport();
      Alert.alert('Report Sent', 'The sales report was sent to the kiosk printer.');
    } catch (e: any) {
      Alert.alert('Print Failed', e?.message ?? 'Unknown error');
    } finally {
      setPrintingSales(false);
    }
  };

  const handleCheckInkLevels = async () => {
    if (!printerConfig) { Alert.alert('No Printer Selected', 'Scan for a printer or enter one manually first.'); return; }
    setCheckingInk(true);
    try {
      const result = await UsbPrinter.getInkLevels(printerConfig.host, printerConfig.port);
      setInkLevels(result);
      if (!result.supported) {
        Alert.alert('Not Supported', "This printer doesn't report ink/toner levels." + (result.reason ? `\n\n${result.reason}` : ''));
      }
    } catch (e: any) {
      Alert.alert('Check Failed', e?.message ?? 'Unknown error');
    } finally {
      setCheckingInk(false);
    }
  };

  const loadPrinterConfig = async () => {
    const cfg = await getPrinterConfig();
    setPrinterConfigState(cfg);
    if (cfg) {
      setManualHost(cfg.host);
      setManualPort(String(cfg.port));
    }
  };

  const loadEsp32Ip = async () => {
    const ip = await loadESP32IP();
    setEsp32IpState(ip);
    setEsp32ManualIp(ip);
  };

  const handleScanForEsp32 = async () => {
    setEsp32Scanning(true);
    setEsp32ScanProgress(0);
    setEsp32Found([]);
    try {
      const results = await discoverESP32Devices((scanned, total) => {
        setEsp32ScanProgress(Math.round((scanned / total) * 100));
      });
      setEsp32Found(results);
      if (results.length === 0) {
        Alert.alert('No Cash Acceptor Found', 'No device answered on the payment port. Make sure the ESP32 is powered on and connected to the same Wi-Fi/LAN, or enter its IP manually below.');
      }
    } catch (e: any) {
      Alert.alert('Scan Failed', e?.message ?? 'Unknown error');
    } finally {
      setEsp32Scanning(false);
    }
  };

  const handleSelectEsp32 = async (ip: string) => {
    await saveESP32IP(ip);
    setEsp32IpState(ip);
    setEsp32ManualIp(ip);
    Alert.alert('Cash Acceptor Saved', `${ip} is now the active payment device.`);
  };

  const handleSaveManualEsp32 = async () => {
    const ip = esp32ManualIp.trim();
    if (!ip) { Alert.alert('Error', 'Enter the ESP32\'s IP address.'); return; }
    await saveESP32IP(ip);
    setEsp32IpState(ip);
    Alert.alert('Cash Acceptor Saved', `Payments will use ${ip}.`);
  };

  // ── WiFi auto-reconnect (see project_wifi_auto_reconnect memory) ──────────
  const loadWifiCreds = async () => {
    setWifiSsid(await getSetting('wifi_ssid', ''));
    setWifiPassword(await getSetting('wifi_password', ''));
  };

  const handleSaveWifiCreds = async () => {
    const ssid = wifiSsid.trim();
    const password = wifiPassword;
    if (!ssid || !password) { Alert.alert('Error', 'Enter both the network name (SSID) and password.'); return; }
    setSavingWifi(true);
    try {
      await setSetting('wifi_ssid', ssid);
      await setSetting('wifi_password', password);
      const applied = await FileServer.suggestWifiNetwork(ssid, password);
      Alert.alert(
        'WiFi Network Saved',
        applied
          ? `The tablet will now prioritize reconnecting to "${ssid}" automatically after the router or printer/cash-acceptor network drops.`
          : `Saved, but the OS didn't confirm it applied the auto-reconnect suggestion (this device may be on an older Android version — the general reconnect nudge still applies regardless).`,
      );
    } catch (e: any) {
      Alert.alert('Error', e?.message ?? 'Could not save WiFi network.');
    } finally {
      setSavingWifi(false);
    }
  };

  const handleTestEsp32 = async () => {
    if (!esp32Ip) { Alert.alert('No Device Selected', 'Scan for a cash acceptor or enter one manually first.'); return; }
    setEsp32Testing(true);
    try {
      const ok = await connectToESP32();
      Alert.alert(ok ? 'Connected' : 'Connection Failed', ok
        ? `Successfully connected to ${esp32Ip}.`
        : `Could not reach ${esp32Ip}. Check the device is powered on and on the same network.`);
    } finally {
      setEsp32Testing(false);
    }
  };

  const handleScanForPrinters = async () => {
    setDiscovering(true);
    setDiscovered([]);
    try {
      const results = await UsbPrinter.discoverNetworkPrinters(4000);
      setDiscovered(results);
      if (results.length === 0) {
        Alert.alert('No Printers Found', 'No IPP printers announced themselves on the network. Make sure the printer is powered on and connected to the same Wi-Fi/LAN, or enter its IP manually below.');
      }
    } catch (e: any) {
      Alert.alert('Scan Failed', e?.message ?? 'Unknown error');
    } finally {
      setDiscovering(false);
    }
  };

  const handleSelectPrinter = async (printer: DiscoveredPrinter) => {
    const cfg: PrinterConfig = { name: printer.name, host: printer.host, port: printer.port };
    await setPrinterConfig(cfg);
    setPrinterConfigState(cfg);
    setManualHost(cfg.host);
    setManualPort(String(cfg.port));
    Alert.alert('Printer Saved', `${printer.name || printer.host} is now the active printer.`);
  };

  const handleSaveManualPrinter = async () => {
    const host = manualHost.trim();
    const port = parseInt(manualPort, 10);
    if (!host) { Alert.alert('Error', 'Enter a printer IP address.'); return; }
    if (isNaN(port) || port <= 0) { Alert.alert('Error', 'Enter a valid port number.'); return; }
    const cfg: PrinterConfig = { name: host, host, port };
    await setPrinterConfig(cfg);
    setPrinterConfigState(cfg);
    Alert.alert('Printer Saved', `Printing will use ${host}:${port}.`);
  };

  const handleTestPrint = async () => {
    if (!printerConfig) { Alert.alert('No Printer Selected', 'Scan for a printer or enter one manually first.'); return; }
    setTestingPrint(true);
    try {
      await UsbPrinter.testPrint(printerConfig.host, printerConfig.port);
      Alert.alert('Test Print Sent', `Check ${printerConfig.name || printerConfig.host} for the test page.`);
    } catch (e: any) {
      Alert.alert('Test Print Failed', e?.message ?? 'Unknown error');
    } finally {
      setTestingPrint(false);
    }
  };

  const handlePickManualPrintFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'image/*'],
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    setManualPrintFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType || 'application/pdf' });
  };

  const handleManualPrint = async () => {
    if (!manualPrintFile) return;
    if (!printerConfig) { Alert.alert('No Printer Selected', 'Scan for a printer or enter one manually first.'); return; }
    const copies = Math.max(1, Math.min(parseInt(manualPrintCopies, 10) || 1, 50));
    setManualPrinting(true);
    try {
      await UsbPrinter.printDirect(printerConfig.host, manualPrintFile.uri, manualPrintFile.mimeType, [], copies, printerConfig.port, manualPrintColor);
      Alert.alert('Sent to Printer', `${manualPrintFile.name} was sent to ${printerConfig.name || printerConfig.host}.`);
      setManualPrintFile(null);
    } catch (e: any) {
      Alert.alert('Print Failed', e?.message ?? 'Unknown error');
    } finally {
      setManualPrinting(false);
    }
  };

  const handleGenerateVoucher = async () => {
    const val = parseFloat(voucherAmount);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid amount.'); return; }
    const qty = parseInt(voucherQty, 10);
    if (isNaN(qty) || qty < 1 || qty > 100) { Alert.alert('Error', 'Enter a quantity between 1 and 100.'); return; }
    const daysInput = parseInt(voucherExpiryDays, 10);
    const days = isNaN(daysInput) || daysInput < 0 ? 0 : daysInput;
    await createVouchers(qty, val, days, 'admin');
    setVoucherAmount('');
    setVoucherQty('1');
    await loadData();
    Alert.alert(
      'Vouchers Created',
      `${qty} voucher${qty > 1 ? 's' : ''} of ₱${val.toFixed(2)} generated` +
      (days > 0 ? `, expiring in ${days} day${days > 1 ? 's' : ''}.` : ', never expiring.')
    );
  };

  const handleDeleteVoucher = (code: string) => {
    Alert.alert('Delete Voucher', `Delete voucher ${code}?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await deleteVoucher(code); await loadData(); } },
    ]);
  };

  const handleSavePrice = async (paperSize: string, colorMode: string) => {
    const key = `${paperSize}-${colorMode}`;
    const val = parseFloat(editingPrice[key]);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid price.'); return; }
    await updatePricing(paperSize, colorMode, val);
    Alert.alert('Saved', 'Price updated.');
    loadData();
  };

  const handleSavePhotoPrice = async (id: string, mode: 'bw' | 'color') => {
    const val = parseFloat(photoPrices[id]?.[mode]);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid price.'); return; }
    await setSetting(photo2x2PriceKey(id, mode), String(val));
    Alert.alert('Saved', 'Price updated.');
    loadData();
  };

  const handleDeleteAdminTemplate = (id: number, name: string) => {
    Alert.alert('Delete Template', `Delete "${name}"?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => { await deleteTemplate(id); loadData(); } },
    ]);
  };

  const handleSaveExpiryHours = async () => {
    const val = parseFloat(expiryHoursInput);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid number of hours.'); return; }
    await setSetting('template_expiry_hours', expiryHoursInput);
    Alert.alert('Saved', `Template expiry set to ${expiryHoursInput} hours.`);
  };

  const handleSaveSubPrice = async () => {
    const val = parseFloat(subPriceInput);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid price.'); return; }
    await setSetting('subscription_price', subPriceInput);
    Alert.alert('Saved', `Subscription price set to ₱${subPriceInput}.`);
  };

  // ── Overview ──────────────────────────────────────────────────────────────
  const renderOverview = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <View style={styles.statsRow}>
        <StatCard icon="💰" value={`₱${totalRevenue.toFixed(0)}`} label="Total Revenue"  accent={T.gold} />
        <StatCard icon="📅" value={`₱${todayRevenue.toFixed(0)}`} label="Today"          accent="#22c55e" />
        <StatCard icon="🧾" value={`${totalTx}`}                  label="Transactions"   accent={T.navy} />
        <StatCard icon="📄" value={`${salesReport?.today.copies ?? 0}`} label="Copies Today" accent="#7c3aed" />
      </View>

      <TouchableOpacity style={styles.refreshBtn} onPress={loadData} activeOpacity={0.85}>
        <Text style={styles.refreshIcon}>↻</Text>
        <Text style={styles.refreshText}>Refresh Data</Text>
      </TouchableOpacity>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Sales Report</Text>
      <View style={styles.statsRow}>
        <StatCard icon="📆" value={`₱${(salesReport?.today.revenue ?? 0).toFixed(0)}`} label="Today"      accent="#22c55e" />
        <StatCard icon="📈" value={`₱${(salesReport?.week.revenue ?? 0).toFixed(0)}`}  label="This Week"  accent={T.navy} />
        <StatCard icon="🗓️" value={`₱${(salesReport?.month.revenue ?? 0).toFixed(0)}`} label="This Month" accent={T.gold} />
        <StatCard icon="📊" value={`₱${(salesReport?.year.revenue ?? 0).toFixed(0)}`}  label="This Year"  accent="#7c3aed" />
      </View>
      <TouchableOpacity
        style={[styles.refreshBtn, printingSales && { opacity: 0.6 }]}
        onPress={handlePrintSalesReport}
        activeOpacity={0.85}
        disabled={printingSales}
      >
        <Text style={styles.refreshIcon}>🖨️</Text>
        <Text style={styles.refreshText}>{printingSales ? 'Printing…' : 'Print Sales Report'}</Text>
      </TouchableOpacity>

      {salesReport && (
        <DailyReportChart data={salesReport.dailyBreakdown} busiestDow={salesReport.busiestDay?.dow ?? null} />
      )}

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Kiosk Status</Text>
      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: systemEnabled ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)' }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>{systemEnabled ? '🟢 System Online' : '🔴 System Disabled'}</Text>
          <Text style={styles.priceSize}>
            {systemEnabled ? 'Customers can print normally.' : 'Kiosk is showing "Temporarily Unavailable".'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, systemEnabled ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleSystem}
          activeOpacity={0.85}
          disabled={togglingSystem}
        >
          <Text style={styles.saveBtnText}>
            {togglingSystem ? '…' : systemEnabled ? 'Disable' : 'Enable'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: batteryBorderColor(battery) }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>{batteryIcon(battery)} Tablet Battery</Text>
          <Text style={styles.priceSize}>
            {battery === null
              ? 'Checking…'
              : battery.percent < 0
              ? 'Battery status unavailable on this device.'
              : `${battery.percent}%${battery.charging ? ' · Charging' : ''}`}
          </Text>
        </View>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: autoDetectOn ? 'rgba(34,197,94,0.3)' : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🔍 Auto-Detect Printer &amp; Cash Acceptor</Text>
          <Text style={styles.priceSize}>
            {autoDetectOn
              ? 'Checking every 30s — auto-disables the kiosk if either goes offline.'
              : 'Off — use the manual Disable/Enable above instead.'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, autoDetectOn ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleAutoDetect}
          activeOpacity={0.85}
          disabled={autoDetectBusy}
        >
          <Text style={styles.saveBtnText}>
            {autoDetectBusy ? '…' : autoDetectOn ? 'Turn Off' : 'Turn On'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: freePrintOn ? T.gold : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🆓 Free Print Mode</Text>
          <Text style={styles.priceSize}>
            {freePrintOn
              ? 'A "Free Print" button shows on Payment — skips payment for testing.'
              : 'Off — customers must pay normally.'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, freePrintOn ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleFreePrint}
          activeOpacity={0.85}
          disabled={togglingFreePrint}
        >
          <Text style={styles.saveBtnText}>
            {togglingFreePrint ? '…' : freePrintOn ? 'Turn Off' : 'Turn On'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: screenSaverModeOn ? T.gold : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🌙 Screen Saver Mode</Text>
          <Text style={styles.priceSize}>
            {screenSaverModeOn
              ? `After ${dimDelayInput}s idle, screen dims and shows black to look off.`
              : `After ${dimDelayInput}s idle, screen just dims — no black overlay.`}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, screenSaverModeOn ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleScreenSaverMode}
          activeOpacity={0.85}
          disabled={togglingScreenSaverMode}
        >
          <Text style={styles.saveBtnText}>
            {togglingScreenSaverMode ? '…' : screenSaverModeOn ? 'Turn Off' : 'Turn On'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>Dim Delay</Text>
          <Text style={styles.priceSize}>Seconds of inactivity before the screen dims</Text>
        </View>
        <View style={styles.priceRight}>
          <TextInput
            style={styles.priceInput}
            value={dimDelayInput}
            onChangeText={setDimDelayInput}
            keyboardType="decimal-pad"
            selectTextOnFocus
          />
          <Text style={styles.perPage}>sec</Text>
          <TouchableOpacity
            style={[styles.saveBtn, savingDimDelay && { opacity: 0.6 }]}
            onPress={handleSaveDimDelay}
            activeOpacity={0.85}
            disabled={savingDimDelay}
          >
            <Text style={styles.saveBtnText}>{savingDimDelay ? '…' : 'Save'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: kioskLockOnLogout ? T.gold : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🔒 Kiosk Lock on Logout</Text>
          <Text style={styles.priceSize}>
            {kioskLockOnLogout
              ? 'Logging out re-locks the tablet into EPrint — no escape to Android home/settings.'
              : 'Off — logging out leaves the tablet unlocked so you can reach Android Settings (e.g. Bluetooth one-time setup). Turn back on when done.'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, kioskLockOnLogout ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleKioskLock}
          activeOpacity={0.85}
          disabled={togglingKioskLock}
        >
          <Text style={styles.saveBtnText}>
            {togglingKioskLock ? '…' : kioskLockOnLogout ? 'Turn Off' : 'Turn On'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: homeCameraPreviewOn ? T.gold : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🤳 Standby Camera Preview</Text>
          <Text style={styles.priceSize}>
            {homeCameraPreviewOn
              ? 'Small live selfie preview shows on the Home screen before customers touch it.'
              : 'Off — Home screen has no camera preview.'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, homeCameraPreviewOn ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
          onPress={handleToggleHomeCameraPreview}
          activeOpacity={0.85}
          disabled={togglingHomeCameraPreview}
        >
          <Text style={styles.saveBtnText}>
            {togglingHomeCameraPreview ? '…' : homeCameraPreviewOn ? 'Turn Off' : 'Turn On'}
          </Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Machine Name &amp; SMS Alerts</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <View>
            <Text style={styles.priceSize}>Machine Name</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={machineNameInput}
              onChangeText={setMachineNameInput}
              placeholder="EPrint Kiosk"
              placeholderTextColor={T.muted}
            />
          </View>
          <View>
            <Text style={styles.priceSize}>Notify Number (SMS alerts)</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={notifyNumberInput}
              onChangeText={setNotifyNumberInput}
              placeholder="09550732496"
              placeholderTextColor={T.muted}
              keyboardType="phone-pad"
            />
            <Text style={[styles.priceSize, { marginTop: 6, fontSize: 11 }]}>
              This number can also text the kiosk: SALES, INK LEVEL, REMOTE LINK, or TAILSCALE to get an instant reply back.
            </Text>
          </View>
          <TouchableOpacity
            style={[styles.saveBtn, savingAlertSettings && { opacity: 0.6 }]}
            onPress={handleSaveAlertSettings}
            activeOpacity={0.85}
            disabled={savingAlertSettings}
          >
            <Text style={styles.saveBtnText}>{savingAlertSettings ? 'Saving…' : 'Save'}</Text>
          </TouchableOpacity>
        </View>
      </View>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Change Admin Password</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <View>
            <Text style={styles.priceSize}>Current Password</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={currentPassword}
              onChangeText={setCurrentPassword}
              placeholder="Current password"
              placeholderTextColor={T.muted}
              secureTextEntry
            />
          </View>
          <View>
            <Text style={styles.priceSize}>New Password</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={newPassword}
              onChangeText={setNewPassword}
              placeholder="At least 4 characters"
              placeholderTextColor={T.muted}
              secureTextEntry
            />
          </View>
          <View>
            <Text style={styles.priceSize}>Confirm New Password</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder="Retype new password"
              placeholderTextColor={T.muted}
              secureTextEntry
            />
          </View>
          <TouchableOpacity
            style={[styles.saveBtn, changingPassword && { opacity: 0.6 }]}
            onPress={handleChangePassword}
            activeOpacity={0.85}
            disabled={changingPassword}
          >
            <Text style={styles.saveBtnText}>{changingPassword ? 'Saving…' : 'Change Password'}</Text>
          </TouchableOpacity>
        </View>
      </View>

    </ScrollView>
  );

  // ── Remote Admin ─────────────────────────────────────────────────────────
  // ── Camera ────────────────────────────────────────────────────────────────
  // RN's <Image> can't render a multipart/x-mixed-replace MJPEG stream (it
  // only ever shows the first frame) — a WebView's embedded browser engine
  // can, via a plain <img> tag, which is what gives an actual real-time feed
  // instead of a series of still snapshots.
  const CAMERA_STREAM_HTML = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>html,body{margin:0;padding:0;background:#111;height:100%}
    img{width:100%;height:100%;object-fit:cover;display:block}</style></head>
    <body><img src="http://127.0.0.1:${CAMERA_PORT}/stream"
      onerror="window.ReactNativeWebView.postMessage('error')"
      onload="window.ReactNativeWebView.postMessage('loaded')"></body></html>`;

  const renderCamera = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <View style={[styles.priceCard, { flexDirection: 'column', alignItems: 'stretch', padding: 8 }]}>
        <View style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 10, overflow: 'hidden', backgroundColor: '#111' }}>
          <WebView
            key={camStreamKey}
            source={{ html: CAMERA_STREAM_HTML }}
            style={{ flex: 1, backgroundColor: '#111' }}
            scrollEnabled={false}
            onMessage={e => {
              if (e.nativeEvent.data === 'error') setCamError('Camera feed unavailable — the camera may be in use elsewhere, or permission was denied.');
              else setCamError('');
            }}
          />
        </View>
        {camError ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyIcon}>📷</Text>
            <Text style={styles.emptyText}>{camError}</Text>
            <Text style={[styles.emptyText, { fontSize: 11, opacity: 0.7 }]}>Retrying automatically…</Text>
            <Text style={[styles.emptyText, { fontSize: 11, opacity: 0.7, marginTop: 2 }]}>
              Still stuck? Run Camera Setup below.
            </Text>
          </View>
        ) : null}
      </View>
      <Text style={[styles.priceSize, { marginTop: 8 }]}>
        Live MJPEG video from the tablet's front camera — real-time, and always on (not tied to this tab). Pauses
        automatically if the 2x2 photo screen needs the camera, and resumes right after.
      </Text>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>One-Time Camera Setup</Text>
      <View style={[styles.priceCard, { flexDirection: 'column', alignItems: 'stretch', gap: 12 }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>🔧 Enable Camera</Text>
          <Text style={styles.priceSize}>
            Run this once when first setting up the tablet (or any time the feed above won't come up). It grants
            Camera permission and force-restarts the capture pipeline, so it keeps working automatically on every
            reboot from then on.
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, camSettingUp && { opacity: 0.6 }]}
          onPress={handleCameraSetup}
          activeOpacity={0.85}
          disabled={camSettingUp}
        >
          <Text style={[styles.saveBtnText, { textAlign: 'center' }]}>{camSettingUp ? 'Setting up…' : 'Run Camera Setup'}</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );

  // ── Backup ────────────────────────────────────────────────────────────────
  const formatBackupSize = (bytes: number) => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const renderBackup = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>💾 Backup & Reset</Text>
          <Text style={styles.priceSize}>
            Create a manual backup any time, or wipe transactions/vouchers/templates/subscriptions/survey data (backed up first automatically).
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <TouchableOpacity
          style={[styles.saveBtn, { flex: 1, backgroundColor: T.navy }, creatingBackup && { opacity: 0.6 }]}
          onPress={handleCreateBackup}
          activeOpacity={0.85}
          disabled={creatingBackup}
        >
          <Text style={styles.saveBtnText}>{creatingBackup ? 'Backing up…' : 'Create Backup Now'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.saveBtn, { flex: 1, backgroundColor: T.danger }, resettingData && { opacity: 0.6 }]}
          onPress={handleResetAllData}
          activeOpacity={0.85}
          disabled={resettingData}
        >
          <Text style={styles.saveBtnText}>{resettingData ? 'Resetting…' : 'Reset All Data'}</Text>
        </TouchableOpacity>
      </View>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Backup History ({backups.length})</Text>
      {backups.length > 0 && (
        <Text style={[styles.priceSize, { marginBottom: 4 }]}>Tap a backup to restore it.</Text>
      )}
      {backups.length === 0 ? (
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyIcon}>💾</Text>
          <Text style={styles.emptyText}>No backups yet — tap "Create Backup Now" above</Text>
        </View>
      ) : (
        backups.map(b => (
          <TouchableOpacity
            key={b.fileName}
            style={[styles.priceCard, { marginBottom: 8 }, restoringFile === b.fileName && { opacity: 0.6 }]}
            onPress={() => handleRestoreBackup(b.fileName)}
            activeOpacity={0.85}
            disabled={!!restoringFile}
          >
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode} numberOfLines={1}>{b.fileName}</Text>
              <Text style={styles.priceSize}>{formatDateTime(new Date(b.modifiedAt).toISOString())} · {formatBackupSize(b.size)}</Text>
            </View>
            <Text style={{ fontSize: 13, fontWeight: '700', color: T.navy }}>
              {restoringFile === b.fileName ? 'Restoring…' : '↺ Restore'}
            </Text>
          </TouchableOpacity>
        ))
      )}
    </ScrollView>
  );

  const renderRemote = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <Text style={styles.voucherSectionLabel}>Access from your phone — same WiFi</Text>
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>📶 Local Remote Admin URL</Text>
          <Text style={styles.priceSize}>
            {remoteUrl ? `Open ${remoteUrl} while on this WiFi` : 'Waiting for network…'}
          </Text>
        </View>
      </View>

      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Access from anywhere — Tailscale</Text>
      <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: tailscaleUrl ? 'rgba(34,197,94,0.3)' : T.border }]}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>{tailscaleUrl ? '🟢' : '⚪'} Tailscale Remote Admin URL</Text>
          <Text style={styles.priceSize}>
            {tailscaleUrl
              ? `Open ${tailscaleUrl} from anywhere — no shared WiFi needed`
              : 'Not connected — install Tailscale on this tablet and sign in, then tap Refresh.'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, checkingTailscale && { opacity: 0.6 }]}
          onPress={() => refreshTailscale()}
          activeOpacity={0.85}
          disabled={checkingTailscale}
        >
          <Text style={styles.saveBtnText}>{checkingTailscale ? '…' : 'Refresh'}</Text>
        </TouchableOpacity>
      </View>
      <Text style={[styles.priceSize, { marginTop: 4 }]}>
        Tailscale is a free VPN app — install it on this tablet AND on your phone, sign both into the same
        Tailscale account, and this URL works over any internet connection (WiFi, mobile data, cellular SIM
        on this tablet, etc.), not just when you're on the same WiFi. Turn on "Connect on startup" in the
        Tailscale app's settings so it reconnects automatically after the tablet reboots or loses signal.
      </Text>

      <Text style={[styles.priceSize, { marginTop: 12, color: T.danger }]}>
        ⚠️ On this tablet, keep mobile data OFF whenever WiFi is available — this tablet's cellular carrier
        can conflict with local printer/cash-acceptor access if both are on at once. Tailscale itself can
        stay connected permanently; it doesn't need to be turned off.
      </Text>

      <Text style={[styles.priceSize, { marginTop: 12 }]}>
        Either URL above: your browser will warn "connection not private" the first time — that's expected
        (it's a self-signed certificate for this local server, not a real security issue). Tap through it
        once to continue. Log in with the same admin username and password used here — you'll be able to
        manage pricing, vouchers, templates, the printer, the cash acceptor, and the live camera/mic, from
        your phone.
      </Text>
    </ScrollView>
  );

  // ── Survey ────────────────────────────────────────────────────────────────
  const renderSurvey = () => (
    <FlatList
      data={surveyResponses}
      keyExtractor={(item, i) => String(item.id ?? i)}
      contentContainerStyle={styles.tabScroll}
      ListHeaderComponent={
        <>
          <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: surveyEnabled ? 'rgba(34,197,94,0.3)' : T.border }]}>
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode}>📝 Post-Print Survey</Text>
              <Text style={styles.priceSize}>
                {surveyEnabled ? 'Shown after each print job, before Completed.' : 'Off — customers go straight to Completed.'}
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.saveBtn, surveyEnabled ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
              onPress={handleToggleSurvey}
              activeOpacity={0.85}
              disabled={togglingSurvey}
            >
              <Text style={styles.saveBtnText}>
                {togglingSurvey ? '…' : surveyEnabled ? 'Turn Off' : 'Turn On'}
              </Text>
            </TouchableOpacity>
          </View>

          <Text style={[styles.voucherSectionLabel, { marginTop: 16 }]}>Question Wording</Text>
          {SURVEY_QUESTION_FIELDS.map(f => (
            <View key={f.key} style={{ marginBottom: 10 }}>
              <Text style={styles.priceSize}>{f.label}</Text>
              <TextInput
                style={[styles.priceInput, { width: '100%', textAlign: 'left', marginTop: 2 }]}
                value={questionInputs[f.key]}
                onChangeText={t => setQuestionInputs(prev => ({ ...prev, [f.key]: t }))}
                placeholder={SURVEY_QUESTION_DEFAULTS[f.key]}
                placeholderTextColor={T.muted}
              />
            </View>
          ))}
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 16 }}>
            <TouchableOpacity style={[styles.saveBtn, { flex: 1, backgroundColor: T.navy }, savingQuestions && { opacity: 0.6 }]} onPress={handleSaveQuestions} disabled={savingQuestions}>
              <Text style={styles.saveBtnText}>{savingQuestions ? 'Saving…' : 'Save Wording'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.saveBtn, { flex: 1, backgroundColor: T.muted }]} onPress={handleResetQuestions}>
              <Text style={styles.saveBtnText}>Reset to Default</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.priceCard, { borderWidth: 1.5, borderColor: rewardEnabled ? 'rgba(34,197,94,0.3)' : T.border }]}>
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode}>🎟️ Reward Voucher</Text>
              <Text style={styles.priceSize}>
                {rewardEnabled ? 'Customers get a voucher for completing the survey.' : 'Off — survey runs without a reward voucher.'}
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.saveBtn, rewardEnabled ? { backgroundColor: T.danger } : { backgroundColor: T.success }]}
              onPress={handleToggleReward}
              activeOpacity={0.85}
              disabled={togglingReward}
            >
              <Text style={styles.saveBtnText}>
                {togglingReward ? '…' : rewardEnabled ? 'Turn Off' : 'Turn On'}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.priceCard, { marginTop: 8 }, !rewardEnabled && { opacity: 0.5 }]}>
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode}>Reward Voucher Amount</Text>
              <Text style={styles.priceSize}>Given to customers who complete the survey</Text>
            </View>
            <View style={styles.priceRight}>
              <Text style={styles.pesoSign}>₱</Text>
              <TextInput
                style={styles.priceInput}
                value={rewardAmountInput}
                onChangeText={setRewardAmountInput}
                keyboardType="decimal-pad"
                selectTextOnFocus
                editable={rewardEnabled}
              />
            </View>
          </View>
          <View style={[styles.priceCard, { marginTop: 8, marginBottom: 16 }, !rewardEnabled && { opacity: 0.5 }]}>
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode}>Reward Voucher Expiry</Text>
              <Text style={styles.priceSize}>Days before it expires (0 = never expires)</Text>
            </View>
            <View style={styles.priceRight}>
              <TextInput
                style={styles.priceInput}
                value={rewardExpiryDaysInput}
                onChangeText={setRewardExpiryDaysInput}
                keyboardType="number-pad"
                selectTextOnFocus
                editable={rewardEnabled}
              />
              <Text style={styles.perPage}>days</Text>
              <TouchableOpacity style={styles.saveBtn} onPress={handleSaveSurveyReward} disabled={!rewardEnabled}>
                <Text style={styles.saveBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.saveBtn, { alignSelf: 'flex-start', paddingHorizontal: 20, marginBottom: 16 }, printingReport && { opacity: 0.6 }]}
            onPress={handlePrintReport}
            activeOpacity={0.85}
            disabled={printingReport}
          >
            <Text style={styles.saveBtnText}>{printingReport ? 'Printing…' : '🖨️ Print Daily Report'}</Text>
          </TouchableOpacity>

          {surveyStats.total > 0 && (
            <View style={styles.statsRow}>
              <StatCard icon="⚡" value={surveyStats.avgSpeed.toFixed(1)}   label="Avg Speed"   accent={T.gold} />
              <StatCard icon="🖨️" value={surveyStats.avgQuality.toFixed(1)} label="Avg Quality"  accent="#22c55e" />
              <StatCard icon="👍" value={surveyStats.avgEase.toFixed(1)}    label="Avg Ease"     accent={T.navy} />
              <StatCard icon="🔁" value={`${surveyStats.wouldReturnPct.toFixed(0)}%`} label="Would Return" accent={T.gold} />
            </View>
          )}

          {surveyStats.reliabilityBreakdown.length > 0 && (
            <>
              <Text style={styles.voucherSectionLabel}>Machine Reliability Breakdown</Text>
              {surveyStats.reliabilityBreakdown.map(r => (
                <View key={r.reliability} style={[styles.priceCard, { marginBottom: 8, paddingVertical: 12 }]}>
                  <Text style={styles.priceMode}>{r.reliability}</Text>
                  <Text style={styles.priceMode}>{r.count}</Text>
                </View>
              ))}
            </>
          )}

          <Text style={[styles.voucherSectionLabel, { marginTop: 16 }]}>All Responses ({surveyResponses.length})</Text>
        </>
      }
      ListEmptyComponent={
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyIcon}>📝</Text>
          <Text style={styles.emptyText}>No survey responses yet</Text>
        </View>
      }
      renderItem={({ item }) => (
        <View style={styles.txCard}>
          <View style={styles.txTop}>
            <Text style={styles.txDate}>{formatDateTime(item.createdAt)}</Text>
            {item.voucherCode ? (
              <View style={styles.txAmountBadge}>
                <Text style={styles.txAmount}>{item.voucherCode}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.txGrid}>
            <TxCell label="Speed"      value={`${item.speedRating}★`} />
            <TxCell label="Quality"    value={`${item.printQualityRating}★`} />
            <TxCell label="Ease"       value={`${item.easeOfUseRating}★`} />
            <TxCell label="Payment"    value={item.paymentMethod} />
            <TxCell label="Reliability" value={item.reliability} />
            <TxCell label="Recommend" value={item.recommend} />
          </View>
          {item.comment ? (
            <Text style={[styles.priceSize, { marginTop: 6 }]}>"{item.comment}"</Text>
          ) : null}
        </View>
      )}
    />
  );

  // ── Transactions ─────────────────────────────────────────────────────────
  const renderTransactions = () => {
    const filtered = filterTransactionsByPeriod(transactions, txPeriod);
    const activePeriodLabel = TX_PERIODS.find(p => p.key === txPeriod)?.label ?? 'All';
    return (
      <FlatList
        data={filtered}
        keyExtractor={(_, i) => i.toString()}
        contentContainerStyle={styles.tabScroll}
        ListHeaderComponent={
          <View style={styles.txPeriodRow}>
            {TX_PERIODS.map(p => (
              <TouchableOpacity
                key={p.key}
                style={[styles.txPeriodPill, txPeriod === p.key && styles.txPeriodPillActive]}
                onPress={() => setTxPeriod(p.key)}
                activeOpacity={0.85}
              >
                <Text style={[styles.txPeriodLabel, txPeriod === p.key && styles.txPeriodLabelActive]}>{p.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        }
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyIcon}>🧾</Text>
            <Text style={styles.emptyText}>
              {txPeriod === 'all' ? 'No transactions yet' : `No transactions for ${activePeriodLabel.toLowerCase()}`}
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={styles.txCard}>
            <View style={styles.txTop}>
              <Text style={styles.txDate}>{formatDateTime(item.timestamp)}</Text>
              <View style={styles.txAmountBadge}>
                <Text style={styles.txAmount}>₱{item.totalAmount.toFixed(2)}</Text>
              </View>
            </View>
            <View style={styles.txGrid}>
              <TxCell label="Files"   value={String(item.fileCount)} />
              <TxCell label="Copies"  value={String(item.copies)} />
              <TxCell label="Payment" value={item.paymentMethod} />
              <TxCell label="Status"  value={item.paymentStatus} />
            </View>
          </View>
        )}
      />
    );
  };

  // ── Pricing ───────────────────────────────────────────────────────────────
  const renderPricing = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <Text style={styles.pricingNote}>Set the price per page for each print mode.</Text>
      {pricing.map((p) => {
        const key   = `${p.paperSize}-${p.colorMode}`;
        const label = p.colorMode === 'bw' ? 'Black & White' : 'Color';
        return (
          <View key={key} style={styles.priceCard}>
            <View style={styles.priceLeft}>
              <Text style={styles.priceMode}>{label}</Text>
              <Text style={styles.priceSize}>{p.paperSize}</Text>
            </View>
            <View style={styles.priceRight}>
              <Text style={styles.pesoSign}>₱</Text>
              <TextInput
                style={styles.priceInput}
                value={editingPrice[key]}
                onChangeText={val => setEditingPrice(prev => ({ ...prev, [key]: val }))}
                keyboardType="decimal-pad"
                selectTextOnFocus
              />
              <Text style={styles.perPage}>/pg</Text>
              <TouchableOpacity
                style={styles.saveBtn}
                onPress={() => handleSavePrice(p.paperSize, p.colorMode)}
                activeOpacity={0.85}
              >
                <Text style={styles.saveBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}

      <Text style={[styles.pricingNote, { marginTop: 20 }]}>2×2 / 1×1 / Passport Photo Formats</Text>
      {PHOTO2X2_PACKAGES.map(pkg => (
        <View key={pkg.id} style={[styles.priceCard, { flexDirection: 'column', alignItems: 'stretch', gap: 10 }]}>
          <View>
            <Text style={styles.priceMode}>{pkg.label}</Text>
            <Text style={styles.priceSize}>{pkg.desc}</Text>
          </View>
          {(['bw', 'color'] as const).map(mode => (
            <View key={mode} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={styles.priceSize}>{mode === 'bw' ? 'Black & White' : 'Color'}</Text>
              <View style={styles.priceRight}>
                <Text style={styles.pesoSign}>₱</Text>
                <TextInput
                  style={styles.priceInput}
                  value={photoPrices[pkg.id]?.[mode] ?? String(mode === 'bw' ? pkg.defaultPriceBw : pkg.defaultPriceColor)}
                  onChangeText={val => setPhotoPrices(prev => ({
                    ...prev,
                    [pkg.id]: {
                      bw: mode === 'bw' ? val : (prev[pkg.id]?.bw ?? String(pkg.defaultPriceBw)),
                      color: mode === 'color' ? val : (prev[pkg.id]?.color ?? String(pkg.defaultPriceColor)),
                    },
                  }))}
                  keyboardType="decimal-pad"
                  selectTextOnFocus
                />
                <TouchableOpacity
                  style={styles.saveBtn}
                  onPress={() => handleSavePhotoPrice(pkg.id, mode)}
                  activeOpacity={0.85}
                >
                  <Text style={styles.saveBtnText}>Save</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
  );

  // ── Vouchers ──────────────────────────────────────────────────────────────
  const renderVouchers = () => {
    const filtered = filterVouchers(vouchers, voucherFilter);
    const statusPillStyle = (status: string) =>
      status === 'active' ? styles.voucherActive : status === 'expired' ? styles.voucherExpired : styles.voucherUsed;
    const activeFilterLabel = VOUCHER_FILTERS.find(f => f.key === voucherFilter)?.label ?? 'All';

    return (
      <ScrollView contentContainerStyle={styles.tabScroll}>
        {/* Generate */}
        <View style={styles.voucherGenCard}>
          <Text style={styles.voucherGenTitle}>Generate Vouchers</Text>
          <View style={styles.voucherGenRow}>
            <Text style={styles.pesoSign}>₱</Text>
            <TextInput
              style={styles.voucherInput}
              value={voucherAmount}
              onChangeText={setVoucherAmount}
              keyboardType="decimal-pad"
              placeholder="0.00"
              placeholderTextColor={T.muted}
              selectTextOnFocus
            />
            <TouchableOpacity style={styles.genBtn} onPress={handleGenerateVoucher} activeOpacity={0.85}>
              <Text style={styles.genBtnText}>Generate</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.voucherGenExtraRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.priceSize}>Quantity</Text>
              <TextInput
                style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
                value={voucherQty}
                onChangeText={setVoucherQty}
                keyboardType="number-pad"
                placeholder="1"
                placeholderTextColor={T.muted}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.priceSize}>Expiry (days, 0 = never)</Text>
              <TextInput
                style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
                value={voucherExpiryDays}
                onChangeText={setVoucherExpiryDays}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor={T.muted}
              />
            </View>
          </View>
        </View>

        <View style={styles.txPeriodRow}>
          {VOUCHER_FILTERS.map(f => (
            <TouchableOpacity
              key={f.key}
              style={[styles.txPeriodPill, voucherFilter === f.key && styles.txPeriodPillActive]}
              onPress={() => setVoucherFilter(f.key)}
              activeOpacity={0.85}
            >
              <Text style={[styles.txPeriodLabel, voucherFilter === f.key && styles.txPeriodLabelActive]}>{f.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.voucherSectionLabel}>{activeFilterLabel} ({filtered.length})</Text>
        {filtered.length === 0
          ? <Text style={styles.voucherEmpty}>No vouchers here</Text>
          : filtered.map(v => (
            <View key={v.code} style={[styles.voucherCard, v.status !== 'active' && styles.voucherCardUsed]}>
              <View style={styles.voucherLeft}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={[styles.voucherCode, v.status !== 'active' && { color: T.muted }]}>{v.code}</Text>
                  {v.source === 'survey' && (
                    <View style={styles.voucherSourceTag}>
                      <Text style={styles.voucherSourceTagText}>SURVEY</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.voucherDate}>Created {formatDate(v.createdAt)}</Text>
                <Text style={styles.voucherDate}>
                  {v.expiresAt ? `${v.status === 'expired' ? 'Expired' : 'Expires'} ${formatDate(v.expiresAt)}` : 'Never expires'}
                </Text>
              </View>
              <View style={styles.voucherRight}>
                <View style={styles.voucherAmountBadge}>
                  <Text style={[styles.voucherAmount, v.status !== 'active' && { color: T.muted }]}>₱{v.amount.toFixed(2)}</Text>
                </View>
                <View style={[styles.voucherStatusBadge, statusPillStyle(v.status)]}>
                  <Text style={[styles.voucherStatusText, v.status !== 'active' && { color: T.muted }]}>{v.status.toUpperCase()}</Text>
                </View>
                <TouchableOpacity onPress={() => handleDeleteVoucher(v.code)} style={styles.deleteBtn}>
                  <Text style={styles.deleteBtnText}>✕</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        }
      </ScrollView>
    );
  };

  // ── Templates ─────────────────────────────────────────────────────────────
  const renderTemplates = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      {/* Settings */}
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>Template Expiry</Text>
          <Text style={styles.priceSize}>Hours before guest templates are purged</Text>
        </View>
        <View style={styles.priceRight}>
          <TextInput
            style={styles.priceInput}
            value={expiryHoursInput}
            onChangeText={setExpiryHoursInput}
            keyboardType="decimal-pad"
            selectTextOnFocus
          />
          <Text style={styles.perPage}>hrs</Text>
          <TouchableOpacity style={styles.saveBtn} onPress={handleSaveExpiryHours}>
            <Text style={styles.saveBtnText}>Save</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>Subscription Price</Text>
          <Text style={styles.priceSize}>One-time fee for permanent storage</Text>
        </View>
        <View style={styles.priceRight}>
          <Text style={styles.pesoSign}>₱</Text>
          <TextInput
            style={styles.priceInput}
            value={subPriceInput}
            onChangeText={setSubPriceInput}
            keyboardType="decimal-pad"
            selectTextOnFocus
          />
          <TouchableOpacity style={styles.saveBtn} onPress={handleSaveSubPrice}>
            <Text style={styles.saveBtnText}>Save</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* All templates */}
      <Text style={styles.voucherSectionLabel}>All Templates ({allTemplates.length})</Text>
      {allTemplates.length === 0
        ? <Text style={styles.voucherEmpty}>No templates saved yet</Text>
        : allTemplates.map(t => (
          <View key={t.id} style={styles.voucherCard}>
            <View style={styles.voucherLeft}>
              <Text style={styles.voucherCode} numberOfLines={1}>{t.name}</Text>
              <Text style={styles.voucherDate}>
                {t.accountId ? `Account: ${t.accountId}` : 'Guest'}
                {' · '}
                {t.isPermanent ? 'Permanent' : t.expiresAt ? `Expires ${formatDateTime(t.expiresAt)}` : ''}
              </Text>
            </View>
            <View style={styles.voucherRight}>
              <View style={[styles.voucherStatusBadge, t.isPermanent ? styles.voucherActive : styles.voucherUsed]}>
                <Text style={[styles.voucherStatusText, !t.isPermanent && { color: T.muted }]}>
                  {t.isPermanent ? 'PERM' : 'TEMP'}
                </Text>
              </View>
              <TouchableOpacity onPress={() => handleDeleteAdminTemplate(t.id, t.name)} style={styles.deleteBtn}>
                <Text style={styles.deleteBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      }

      {/* All subscriptions */}
      <Text style={[styles.voucherSectionLabel, { marginTop: 8 }]}>Subscriptions ({allSubs.length})</Text>
      {allSubs.length === 0
        ? <Text style={styles.voucherEmpty}>No subscriptions yet</Text>
        : allSubs.map(s => (
          <View key={s.id} style={styles.voucherCard}>
            <View style={styles.voucherLeft}>
              <Text style={styles.voucherCode}>{s.accountId}</Text>
              <Text style={styles.voucherDate}>{formatDate(s.createdAt)}</Text>
            </View>
            <View style={styles.voucherRight}>
              <View style={[styles.voucherStatusBadge, styles.voucherActive]}>
                <Text style={styles.voucherStatusText}>{s.status.toUpperCase()}</Text>
              </View>
            </View>
          </View>
        ))
      }
    </ScrollView>
  );

  // ── Printer ───────────────────────────────────────────────────────────────
  const renderPrinter = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>Active Printer</Text>
          <Text style={styles.priceSize}>
            {printerConfig ? `${printerConfig.name || printerConfig.host} — ${printerConfig.host}:${printerConfig.port}` : 'Not configured'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, !printerConfig && { opacity: 0.5 }]}
          onPress={handleTestPrint}
          activeOpacity={0.85}
          disabled={!printerConfig || testingPrint}
        >
          <Text style={styles.saveBtnText}>{testingPrint ? 'Sending…' : '🖨️ Test Print'}</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={[styles.refreshBtn, !printerConfig && { opacity: 0.5 }]}
        onPress={handleCheckInkLevels}
        activeOpacity={0.85}
        disabled={!printerConfig || checkingInk}
      >
        <Text style={styles.refreshIcon}>{checkingInk ? '…' : '🧪'}</Text>
        <Text style={styles.refreshText}>{checkingInk ? 'Checking…' : 'Check Ink / Toner Levels'}</Text>
      </TouchableOpacity>

      {inkLevels && (
        inkLevels.supported && inkLevels.markers.length > 0 ? (
          <View style={[styles.priceCard, { flexDirection: 'column', alignItems: 'stretch', gap: 12 }]}>
            {inkLevels.markers.map((m, i) => (
              <View key={i}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                  <Text style={styles.priceSize}>{m.name} ({m.color})</Text>
                  <Text style={[styles.priceSize, { fontWeight: '800' }]}>{m.level}%</Text>
                </View>
                <View style={{ height: 10, borderRadius: 5, backgroundColor: T.border, overflow: 'hidden' }}>
                  <View style={{
                    width: `${Math.max(0, Math.min(100, m.level))}%`, height: '100%',
                    backgroundColor: m.level <= 15 ? T.danger : m.level <= 35 ? T.gold : T.success, borderRadius: 5,
                  }} />
                </View>
              </View>
            ))}
          </View>
        ) : (
          <Text style={[styles.priceSize, { marginVertical: 6 }]}>This printer doesn't report ink/toner levels.</Text>
        )
      )}

      <TouchableOpacity
        style={styles.refreshBtn}
        onPress={handleScanForPrinters}
        activeOpacity={0.85}
        disabled={discovering}
      >
        <Text style={styles.refreshIcon}>{discovering ? '…' : '📡'}</Text>
        <Text style={styles.refreshText}>{discovering ? 'Scanning network…' : 'Scan for Printers'}</Text>
      </TouchableOpacity>

      {discovered.length > 0 && (
        <>
          <Text style={styles.voucherSectionLabel}>Found ({discovered.length})</Text>
          {discovered.map((p) => {
            const isActive = printerConfig?.host === p.host && printerConfig?.port === p.port;
            return (
              <TouchableOpacity
                key={`${p.host}:${p.port}`}
                style={styles.voucherCard}
                onPress={() => handleSelectPrinter(p)}
                activeOpacity={0.85}
              >
                <View style={styles.voucherLeft}>
                  <Text style={styles.voucherCode}>{p.name || 'IPP Printer'}</Text>
                  <Text style={styles.voucherDate}>{p.host}:{p.port}</Text>
                </View>
                <View style={styles.voucherRight}>
                  <View style={[styles.voucherStatusBadge, isActive ? styles.voucherActive : styles.voucherUsed]}>
                    <Text style={[styles.voucherStatusText, !isActive && { color: T.muted }]}>
                      {isActive ? 'ACTIVE' : 'SELECT'}
                    </Text>
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </>
      )}

      <Text style={[styles.voucherSectionLabel, { marginTop: 8 }]}>Manual Setup</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <View>
            <Text style={styles.priceSize}>Printer IP Address</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={manualHost}
              onChangeText={setManualHost}
              placeholder="192.168.1.50"
              placeholderTextColor={T.muted}
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
            />
          </View>
          <View>
            <Text style={styles.priceSize}>Port (default 631)</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={manualPort}
              onChangeText={setManualPort}
              placeholder="631"
              placeholderTextColor={T.muted}
              keyboardType="number-pad"
            />
          </View>
          <TouchableOpacity style={styles.saveBtn} onPress={handleSaveManualPrinter} activeOpacity={0.85}>
            <Text style={styles.saveBtnText}>Save Printer</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ── Manual Print — upload a file and print it directly, for testing (e.g. over Tailscale) ── */}
      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Manual Print</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <TouchableOpacity style={[styles.saveBtn, { backgroundColor: T.navy }]} onPress={handlePickManualPrintFile} activeOpacity={0.85}>
            <Text style={styles.saveBtnText}>{manualPrintFile ? 'Choose a Different File' : '📄 Choose File'}</Text>
          </TouchableOpacity>
          {manualPrintFile && (
            <>
              <Text style={styles.priceSize} numberOfLines={1}>Selected: {manualPrintFile.name}</Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.priceSize}>Copies</Text>
                  <TextInput
                    style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
                    value={manualPrintCopies}
                    onChangeText={setManualPrintCopies}
                    keyboardType="number-pad"
                    selectTextOnFocus
                  />
                </View>
                <TouchableOpacity
                  style={[styles.saveBtn, { flex: 1, alignSelf: 'flex-end', backgroundColor: manualPrintColor ? T.gold : T.muted }]}
                  onPress={() => setManualPrintColor(v => !v)}
                  activeOpacity={0.85}
                >
                  <Text style={styles.saveBtnText}>{manualPrintColor ? 'Color' : 'Black & White'}</Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity
                style={[styles.saveBtn, (!printerConfig || manualPrinting) && { opacity: 0.5 }]}
                onPress={handleManualPrint}
                activeOpacity={0.85}
                disabled={!printerConfig || manualPrinting}
              >
                <Text style={styles.saveBtnText}>{manualPrinting ? 'Printing…' : '🖨️ Print This File'}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>

      {/* ── Cash Acceptor (ESP32) ── */}
      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>Cash Acceptor (ESP32)</Text>
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>Active Device</Text>
          <Text style={styles.priceSize}>{esp32Ip ? `${esp32Ip}:8765` : 'Not configured'}</Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, !esp32Ip && { opacity: 0.5 }]}
          onPress={handleTestEsp32}
          activeOpacity={0.85}
          disabled={!esp32Ip || esp32Testing}
        >
          <Text style={styles.saveBtnText}>{esp32Testing ? 'Testing…' : '🔌 Test Connection'}</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={styles.refreshBtn}
        onPress={handleScanForEsp32}
        activeOpacity={0.85}
        disabled={esp32Scanning}
      >
        <Text style={styles.refreshIcon}>{esp32Scanning ? '…' : '📡'}</Text>
        <Text style={styles.refreshText}>
          {esp32Scanning ? `Scanning network… ${esp32ScanProgress}%` : 'Scan for Cash Acceptor'}
        </Text>
      </TouchableOpacity>

      {esp32Found.length > 0 && (
        <>
          <Text style={styles.voucherSectionLabel}>Found ({esp32Found.length})</Text>
          {esp32Found.map((ip) => {
            const isActive = esp32Ip === ip;
            return (
              <TouchableOpacity
                key={ip}
                style={styles.voucherCard}
                onPress={() => handleSelectEsp32(ip)}
                activeOpacity={0.85}
              >
                <View style={styles.voucherLeft}>
                  <Text style={styles.voucherCode}>ESP32 Cash Acceptor</Text>
                  <Text style={styles.voucherDate}>{ip}:8765</Text>
                </View>
                <View style={styles.voucherRight}>
                  <View style={[styles.voucherStatusBadge, isActive ? styles.voucherActive : styles.voucherUsed]}>
                    <Text style={[styles.voucherStatusText, !isActive && { color: T.muted }]}>
                      {isActive ? 'ACTIVE' : 'SELECT'}
                    </Text>
                  </View>
                </View>
              </TouchableOpacity>
            );
          })}
        </>
      )}

      <Text style={[styles.voucherSectionLabel, { marginTop: 8 }]}>Manual Setup</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <View>
            <Text style={styles.priceSize}>ESP32 IP Address</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={esp32ManualIp}
              onChangeText={setEsp32ManualIp}
              placeholder="192.168.0.100"
              placeholderTextColor={T.muted}
              keyboardType="numbers-and-punctuation"
              autoCapitalize="none"
            />
          </View>
          <TouchableOpacity style={styles.saveBtn} onPress={handleSaveManualEsp32} activeOpacity={0.85}>
            <Text style={styles.saveBtnText}>Save Cash Acceptor</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* ── WiFi Network (Auto-Reconnect) ── */}
      <Text style={[styles.voucherSectionLabel, { marginTop: 20 }]}>WiFi Network (Auto-Reconnect)</Text>
      <View style={styles.priceCard}>
        <View style={{ flex: 1, gap: 10 }}>
          <Text style={styles.priceSize}>
            After the router (and printer/cash-acceptor) loses power, the tablet needs to reconnect on its own —
            no manual tap on the network in Android Settings. Enter the kiosk's WiFi here once so it can prioritize
            reconnecting to this exact network.
          </Text>
          <View>
            <Text style={styles.priceSize}>Network Name (SSID)</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={wifiSsid}
              onChangeText={setWifiSsid}
              placeholder="TP-Link_1198"
              placeholderTextColor={T.muted}
              autoCapitalize="none"
            />
          </View>
          <View>
            <Text style={styles.priceSize}>Password</Text>
            <TextInput
              style={[styles.priceInput, { width: '100%', textAlign: 'left' }]}
              value={wifiPassword}
              onChangeText={setWifiPassword}
              placeholder="WiFi password"
              placeholderTextColor={T.muted}
              autoCapitalize="none"
              secureTextEntry
            />
          </View>
          <TouchableOpacity
            style={[styles.saveBtn, savingWifi && { opacity: 0.6 }]}
            onPress={handleSaveWifiCreds}
            activeOpacity={0.85}
            disabled={savingWifi}
          >
            <Text style={styles.saveBtnText}>{savingWifi ? 'Saving…' : 'Save WiFi Network'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </ScrollView>
  );

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      {/* ── Header ── */}
      <View style={styles.header}>
        <View>
          <Text style={styles.headerLogoE}>E<Text style={styles.headerLogoPrint}>PRINT</Text></Text>
          <Text style={styles.headerSub}>Admin Dashboard</Text>
        </View>
        <TouchableOpacity
          style={styles.logoutBtn}
          onPress={async () => {
            // Re-lock the kiosk the instant admin leaves — only login unlocks it.
            // Skipped while "Kiosk Lock on Logout" is turned off in Settings.
            if (kioskLockOnLogout) {
              try { await Kiosk.startLockTask(); } catch (_) {}
            }
            navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
          }}
          activeOpacity={0.85}
        >
          <Text style={styles.logoutText}>⏻  Logout</Text>
        </TouchableOpacity>
      </View>

      {/* ── Tab bar ── */}
      <View style={styles.tabBar}>
        {TABS.map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={styles.tabBtn}
            onPress={() => setActiveTab(tab.key)}
            activeOpacity={0.85}
          >
            <View style={[styles.tabPill, activeTab === tab.key && styles.tabPillActive]}>
              <Text style={styles.tabIcon}>{tab.icon}</Text>
              <Text style={[styles.tabLabel, activeTab === tab.key && styles.tabLabelActive]}>
                {tab.label}
              </Text>
            </View>
          </TouchableOpacity>
        ))}
      </View>

      {/* ── Content ── */}
      {activeTab === 'overview'     && renderOverview()}
      {activeTab === 'transactions' && renderTransactions()}
      {activeTab === 'pricing'      && renderPricing()}
      {activeTab === 'vouchers'     && renderVouchers()}
      {activeTab === 'templates'    && renderTemplates()}
      {activeTab === 'printer'      && renderPrinter()}
      {activeTab === 'remote'       && renderRemote()}
      {activeTab === 'survey'       && renderSurvey()}
      {activeTab === 'camera'       && renderCamera()}
      {activeTab === 'backup'       && renderBackup()}

    </SafeAreaView>
  );
}

function batteryIcon(battery: BatteryStatus | null): string {
  if (!battery || battery.percent < 0) return '🔋';
  if (battery.charging) return '⚡';
  if (battery.percent <= 20) return '🪫';
  return '🔋';
}

function batteryBorderColor(battery: BatteryStatus | null): string {
  if (!battery || battery.percent < 0) return T.border;
  if (battery.charging || battery.percent > 50) return 'rgba(34,197,94,0.3)';
  if (battery.percent > 20) return 'rgba(240,180,41,0.4)';
  return 'rgba(239,68,68,0.3)';
}

function StatCard({ icon, value, label, accent }: { icon: string; value: string; label: string; accent: string }) {
  return (
    <View style={[statStyles.card, { borderTopColor: accent }]}>
      <View style={[statStyles.iconRing, { backgroundColor: `${accent}1A` }]}>
        <Text style={statStyles.icon}>{icon}</Text>
      </View>
      <Text style={[statStyles.value, { color: accent }]}>{value}</Text>
      <Text style={statStyles.label}>{label}</Text>
    </View>
  );
}

const statStyles = StyleSheet.create({
  card: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 18,
    padding: 16,
    alignItems: 'center',
    gap: 6,
    borderTopWidth: 3,
    ...shadow,
  },
  iconRing: {
    width: 46, height: 46, borderRadius: 23,
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 2,
  },
  icon:  { fontSize: 22 },
  value: { fontSize: 20, fontWeight: '900' },
  label: { fontSize: 11, color: T.muted, fontWeight: '700', textAlign: 'center' },
});

const CHART_BAR_MAX = 108;

const formatCompactPeso = (n: number): string => {
  if (n >= 1000) return `₱${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return `₱${n.toFixed(0)}`;
};

function DailyReportChart({ data, busiestDow }: { data: SalesDayStats[]; busiestDow: number | null }) {
  const maxRevenue = Math.max(...data.map(d => d.revenue), 1);
  const busiestDay = data.find(d => d.dow === busiestDow) ?? null;

  return (
    <View style={chartStyles.card}>
      <View style={chartStyles.header}>
        <View>
          <Text style={chartStyles.title}>📊 Daily Report</Text>
          <Text style={chartStyles.subtitle}>Monday – Sunday · All-time</Text>
        </View>
        {busiestDay && (
          <View style={chartStyles.badge}>
            <Text style={chartStyles.badgeText}>🏆 {busiestDay.dayName}</Text>
          </View>
        )}
      </View>

      <View style={chartStyles.bars}>
        {data.map(d => {
          const isBusiest = d.dow === busiestDow;
          const barHeight = d.revenue > 0 ? Math.max(10, (d.revenue / maxRevenue) * CHART_BAR_MAX) : 3;
          return (
            <View key={d.dow} style={chartStyles.col}>
              <Text style={[chartStyles.value, isBusiest && chartStyles.valueBusiest]} numberOfLines={1}>
                {d.revenue > 0 ? formatCompactPeso(d.revenue) : '—'}
              </Text>
              <View style={chartStyles.track}>
                <View
                  style={[
                    chartStyles.bar,
                    { height: barHeight },
                    isBusiest ? chartStyles.barBusiest : chartStyles.barNormal,
                  ]}
                />
              </View>
              <Text style={[chartStyles.day, isBusiest && chartStyles.dayBusiest]}>
                {d.dayName.slice(0, 3)}
              </Text>
              <Text style={chartStyles.jobs}>{d.jobs}j</Text>
            </View>
          );
        })}
      </View>

      <View style={chartStyles.footer}>
        <Text style={chartStyles.footerText}>
          {busiestDay
            ? `Busiest day: ${busiestDay.dayName} · ${busiestDay.jobs} jobs · ${formatCompactPeso(busiestDay.revenue)} revenue`
            : 'Not enough data yet to determine the busiest day.'}
        </Text>
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  card: {
    backgroundColor: T.card,
    borderRadius: 18,
    padding: 18,
    ...shadow,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  title: { fontSize: 15, fontWeight: '800', color: T.navy },
  subtitle: { fontSize: 11, color: T.muted, fontWeight: '600', marginTop: 2 },
  badge: {
    backgroundColor: `${T.gold}22`,
    borderRadius: 20,
    paddingVertical: 5,
    paddingHorizontal: 12,
  },
  badgeText: { fontSize: 11, fontWeight: '800', color: T.navy },
  bars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderBottomWidth: 1.5,
    borderBottomColor: T.border,
    paddingBottom: 8,
  },
  col: { flex: 1, alignItems: 'center', gap: 4 },
  value: { fontSize: 9.5, fontWeight: '700', color: T.muted },
  valueBusiest: { color: T.gold, fontWeight: '800' },
  track: {
    width: 22,
    height: CHART_BAR_MAX,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(26,42,108,0.06)',
    borderRadius: 6,
    overflow: 'hidden',
  },
  bar: {
    width: '100%',
    borderRadius: 6,
  },
  barNormal: { backgroundColor: T.navy, opacity: 0.85 },
  barBusiest: { backgroundColor: T.gold },
  day: { fontSize: 11, fontWeight: '700', color: T.navy, marginTop: 6 },
  dayBusiest: { color: T.gold, fontWeight: '900' },
  jobs: { fontSize: 9, fontWeight: '600', color: T.muted },
  footer: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: T.border,
  },
  footerText: { fontSize: 11.5, color: T.muted, fontWeight: '600' },
});

function TxCell({ label, value }: { label: string; value: string }) {
  return (
    <View style={txCellStyles.wrap}>
      <Text style={txCellStyles.label}>{label}</Text>
      <Text style={txCellStyles.value}>{value}</Text>
    </View>
  );
}

const txCellStyles = StyleSheet.create({
  wrap:  { flex: 1, alignItems: 'center', paddingVertical: 6 },
  label: { fontSize: 9, fontWeight: '700', color: T.muted, textTransform: 'uppercase', letterSpacing: 0.8 },
  value: { fontSize: 13, fontWeight: '700', color: T.navy, marginTop: 2 },
});

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },

  // ── Header ──
  header: {
    backgroundColor: T.navy,
    paddingVertical: 18,
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerLogoE:    { fontSize: 23, fontWeight: '900', color: '#7b93e8' },
  headerLogoPrint:{ color: T.gold },
  headerSub:      { fontSize: 11, color: 'rgba(255,255,255,0.65)', fontWeight: '600', marginTop: 2, letterSpacing: 0.5 },
  logoutBtn: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.22)',
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  logoutText: { color: '#fff', fontSize: 13, fontWeight: '700' },

  // ── Tab bar ──
  tabBar: {
    flexDirection: 'row',
    backgroundColor: T.card,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 12,
    width: '100%',
    justifyContent: 'center',
  },
  tabPillActive: { backgroundColor: 'rgba(26,42,108,0.08)' },
  tabIcon:       { fontSize: 15 },
  tabLabel:      { fontSize: 11, fontWeight: '700', color: T.muted },
  tabLabelActive:{ color: T.navy },

  // ── Tab content ──
  tabScroll: { padding: 20, paddingBottom: 60, gap: 14 },

  // ── Overview ──
  statsRow:    { flexDirection: 'row', gap: 12 },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: T.card,
    borderRadius: 14,
    paddingVertical: 14,
    ...shadow,
  },
  refreshIcon: { fontSize: 18, color: T.navy, fontWeight: '800' },
  refreshText: { fontSize: 14, fontWeight: '700', color: T.navy },

  // ── Transactions ──
  emptyWrap: { alignItems: 'center', paddingTop: 60, gap: 12 },
  emptyIcon: { fontSize: 48 },
  emptyText: { fontSize: 15, fontWeight: '700', color: T.muted },

  txPeriodRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  txPeriodPill: {
    borderRadius: 20, borderWidth: 1.5, borderColor: T.border,
    paddingVertical: 8, paddingHorizontal: 16,
  },
  txPeriodPillActive: { backgroundColor: T.navy, borderColor: T.navy },
  txPeriodLabel: { fontSize: 13, fontWeight: '700', color: T.muted },
  txPeriodLabelActive: { color: '#fff' },

  txCard: {
    backgroundColor: T.card,
    borderRadius: 16,
    padding: 16,
    gap: 12,
    ...shadow,
  },
  txTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  txDate: { fontSize: 12, color: T.muted, fontWeight: '600' },
  txAmountBadge: {
    backgroundColor: 'rgba(26,42,108,0.08)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  txAmount: { fontSize: 15, fontWeight: '800', color: T.navy },
  txGrid: {
    flexDirection: 'row',
    borderTopWidth: 1,
    borderTopColor: T.border,
    paddingTop: 10,
  },

  // ── Pricing ──
  pricingNote: { fontSize: 13, color: T.muted, fontWeight: '600' },
  priceCard: {
    backgroundColor: T.card,
    borderRadius: 16,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    ...shadow,
  },
  priceLeft:  { gap: 3 },
  priceMode:  { fontSize: 15, fontWeight: '800', color: T.navy },
  priceSize:  { fontSize: 12, color: T.muted, fontWeight: '600' },
  priceRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  pesoSign:   { fontSize: 16, fontWeight: '800', color: T.navy },
  priceInput: {
    width: 72,
    backgroundColor: T.bg,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 16,
    fontWeight: '800',
    color: T.navy,
    textAlign: 'center',
  },
  perPage:  { fontSize: 12, color: T.muted, fontWeight: '600' },
  saveBtn:  {
    backgroundColor: T.navy,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  saveBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },

  // ── Vouchers ──
  voucherGenCard: {
    backgroundColor: T.card,
    borderRadius: 16,
    padding: 18,
    gap: 12,
    ...shadow,
  },
  voucherGenTitle: { fontSize: 15, fontWeight: '800', color: T.navy },
  voucherGenRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  voucherInput: {
    flex: 1,
    backgroundColor: T.bg,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 10,
    paddingHorizontal: 12,
    fontSize: 16,
    fontWeight: '800',
    color: T.navy,
    textAlign: 'center',
  },
  genBtn: {
    backgroundColor: T.gold,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  genBtnText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  voucherGenExtraRow: { flexDirection: 'row', gap: 12 },

  voucherSourceTag: {
    backgroundColor: 'rgba(124,58,237,0.12)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  voucherSourceTagText: { fontSize: 9, fontWeight: '800', color: '#7c3aed', letterSpacing: 0.5 },

  voucherSectionLabel: { fontSize: 12, fontWeight: '800', color: T.muted, textTransform: 'uppercase', letterSpacing: 1 },
  voucherEmpty: { fontSize: 13, color: T.muted, fontWeight: '600', paddingVertical: 8 },

  voucherCard: {
    backgroundColor: T.card,
    borderRadius: 14,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    ...shadow,
  },
  voucherCardUsed: { opacity: 0.65 },
  voucherLeft: { gap: 3 },
  voucherCode: { fontSize: 14, fontWeight: '800', color: T.navy, letterSpacing: 1 },
  voucherDate: { fontSize: 11, color: T.muted, fontWeight: '600' },
  voucherRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  voucherAmountBadge: {
    backgroundColor: 'rgba(26,42,108,0.08)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  voucherAmount: { fontSize: 14, fontWeight: '800', color: T.navy },
  voucherStatusBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  voucherActive:  { backgroundColor: 'rgba(34,197,94,0.15)' },
  voucherExpired: { backgroundColor: 'rgba(239,68,68,0.15)' },
  voucherUsed:    { backgroundColor: 'rgba(0,0,0,0.06)' },
  voucherStatusText: { fontSize: 9, fontWeight: '800', color: '#16a34a', letterSpacing: 0.8 },
  deleteBtn: { padding: 4 },
  deleteBtnText: { fontSize: 14, color: T.muted, fontWeight: '700' },
});
