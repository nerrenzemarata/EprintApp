import React, { useState, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, TextInput, FlatList, Alert,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, Transaction, Template, Subscription } from '../../types';
import {
  getTransactions, getTotalRevenue, getTodayRevenue,
  getAllPricing, updatePricing,
  createVoucher, getAllVouchers, deleteVoucher,
  getAllTemplates, getAllSubscriptions, deleteTemplate,
  getSetting, setSetting,
  getAdminUsername, updateAdminPassword,
} from '../../database';
import { Voucher } from '../../types';
import { T, shadow } from '../../theme';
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

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'AdminDashboard'>;
};

type Tab = 'overview' | 'transactions' | 'pricing' | 'vouchers' | 'templates' | 'printer' | 'remote';

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'overview',     label: 'Overview',     icon: '📊' },
  { key: 'transactions', label: 'Transactions',  icon: '🧾' },
  { key: 'pricing',      label: 'Pricing',       icon: '💰' },
  { key: 'vouchers',     label: 'Vouchers',      icon: '🎟️' },
  { key: 'templates',    label: 'Templates',     icon: '📋' },
  { key: 'printer',      label: 'Printer',       icon: '🖨️' },
  { key: 'remote',       label: 'Remote',        icon: '📱' },
];

export default function AdminDashboardScreen({ navigation }: Props) {
  const [activeTab, setActiveTab]         = useState<Tab>('overview');
  const [totalRevenue, setTotalRevenue]   = useState(0);
  const [todayRevenue, setTodayRevenue]   = useState(0);
  const [totalTx, setTotalTx]             = useState(0);
  const [transactions, setTransactions]   = useState<Transaction[]>([]);
  const [pricing, setPricing]             = useState<{ paperSize: string; colorMode: string; pricePerPage: number }[]>([]);
  const [editingPrice, setEditingPrice]   = useState<{ [key: string]: string }>({});
  const [vouchers, setVouchers]           = useState<Voucher[]>([]);
  const [voucherAmount, setVoucherAmount] = useState('');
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

  const [esp32Ip, setEsp32IpState]         = useState('');
  const [esp32Scanning, setEsp32Scanning]  = useState(false);
  const [esp32ScanProgress, setEsp32ScanProgress] = useState(0);
  const [esp32Found, setEsp32Found]        = useState<string[]>([]);
  const [esp32ManualIp, setEsp32ManualIp]  = useState('');
  const [esp32Testing, setEsp32Testing]    = useState(false);
  const [autoDetectOn, setAutoDetectOnState] = useState(false);
  const [autoDetectBusy, setAutoDetectBusy]  = useState(false);

  const [adminUsername, setAdminUsername]   = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword]       = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const [machineNameInput, setMachineNameInput] = useState('');
  const [notifyNumberInput, setNotifyNumberInput] = useState('');
  const [savingAlertSettings, setSavingAlertSettings] = useState(false);

  const [remoteUrl, setRemoteUrl] = useState('');
  const [systemEnabled, setSystemEnabledState] = useState(true);
  const [togglingSystem, setTogglingSystem] = useState(false);

  useEffect(() => {
    loadData(); loadPrinterConfig(); loadEsp32Ip();
    FileServer.getLocalIp().then(ip => { if (ip) setRemoteUrl(`http://${ip}:${ADMIN_PORT}`); }).catch(() => {});
    getAdminUsername().then(setAdminUsername).catch(() => {});
    getMachineName().then(setMachineNameInput).catch(() => {});
    getNotifyNumber().then(setNotifyNumberInput).catch(() => {});
  }, []);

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
    const [rev, todayRev, txs, prices, vs, tmpl, subs, expiryH, subP, sysEnabled] = await Promise.all([
      getTotalRevenue(), getTodayRevenue(), getTransactions(), getAllPricing(), getAllVouchers(),
      getAllTemplates(), getAllSubscriptions(),
      getSetting('template_expiry_hours', '2'), getSetting('subscription_price', '99'),
      getSetting('system_enabled', '1'),
    ]);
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

  const handleGenerateVoucher = async () => {
    const val = parseFloat(voucherAmount);
    if (isNaN(val) || val <= 0) { Alert.alert('Error', 'Enter a valid amount.'); return; }
    await createVoucher(val);
    setVoucherAmount('');
    await loadData();
    Alert.alert('Voucher Created', `A ₱${val.toFixed(2)} voucher has been generated.`);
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
      </View>

      <TouchableOpacity style={styles.refreshBtn} onPress={loadData} activeOpacity={0.85}>
        <Text style={styles.refreshIcon}>↻</Text>
        <Text style={styles.refreshText}>Refresh Data</Text>
      </TouchableOpacity>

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
  const renderRemote = () => (
    <ScrollView contentContainerStyle={styles.tabScroll}>
      <Text style={styles.voucherSectionLabel}>Access from your phone</Text>
      <View style={styles.priceCard}>
        <View style={styles.priceLeft}>
          <Text style={styles.priceMode}>📱 Remote Admin URL</Text>
          <Text style={styles.priceSize}>
            {remoteUrl ? `Open ${remoteUrl} in a browser while on this WiFi` : 'Waiting for network…'}
          </Text>
        </View>
      </View>
      <Text style={[styles.priceSize, { marginTop: 4 }]}>
        Your phone must be connected to the same WiFi network as this tablet. Log in with the same
        admin username and password used here — you'll be able to manage pricing, vouchers, templates,
        the printer, and the cash acceptor, plus view transactions, from your phone.
      </Text>
    </ScrollView>
  );

  // ── Transactions ─────────────────────────────────────────────────────────
  const renderTransactions = () => (
    <FlatList
      data={transactions}
      keyExtractor={(_, i) => i.toString()}
      contentContainerStyle={styles.tabScroll}
      ListEmptyComponent={
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyIcon}>🧾</Text>
          <Text style={styles.emptyText}>No transactions yet</Text>
        </View>
      }
      renderItem={({ item }) => (
        <View style={styles.txCard}>
          <View style={styles.txTop}>
            <Text style={styles.txDate}>{new Date(item.timestamp).toLocaleString()}</Text>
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
    </ScrollView>
  );

  // ── Vouchers ──────────────────────────────────────────────────────────────
  const renderVouchers = () => {
    const active = vouchers.filter(v => v.status === 'active');
    const used   = vouchers.filter(v => v.status !== 'active');
    return (
      <ScrollView contentContainerStyle={styles.tabScroll}>
        {/* Generate */}
        <View style={styles.voucherGenCard}>
          <Text style={styles.voucherGenTitle}>Generate Voucher</Text>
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
        </View>

        {/* Active vouchers */}
        <Text style={styles.voucherSectionLabel}>Active ({active.length})</Text>
        {active.length === 0
          ? <Text style={styles.voucherEmpty}>No active vouchers</Text>
          : active.map(v => (
            <View key={v.code} style={styles.voucherCard}>
              <View style={styles.voucherLeft}>
                <Text style={styles.voucherCode}>{v.code}</Text>
                <Text style={styles.voucherDate}>{new Date(v.createdAt).toLocaleDateString()}</Text>
              </View>
              <View style={styles.voucherRight}>
                <View style={styles.voucherAmountBadge}>
                  <Text style={styles.voucherAmount}>₱{v.amount.toFixed(2)}</Text>
                </View>
                <View style={[styles.voucherStatusBadge, styles.voucherActive]}>
                  <Text style={styles.voucherStatusText}>ACTIVE</Text>
                </View>
                <TouchableOpacity onPress={() => handleDeleteVoucher(v.code)} style={styles.deleteBtn}>
                  <Text style={styles.deleteBtnText}>✕</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))
        }

        {/* Used vouchers */}
        <Text style={[styles.voucherSectionLabel, { marginTop: 8 }]}>Used / Expired ({used.length})</Text>
        {used.length === 0
          ? <Text style={styles.voucherEmpty}>No used vouchers</Text>
          : used.map(v => (
            <View key={v.code} style={[styles.voucherCard, styles.voucherCardUsed]}>
              <View style={styles.voucherLeft}>
                <Text style={[styles.voucherCode, { color: T.muted }]}>{v.code}</Text>
                <Text style={styles.voucherDate}>{new Date(v.createdAt).toLocaleDateString()}</Text>
              </View>
              <View style={styles.voucherRight}>
                <View style={styles.voucherAmountBadge}>
                  <Text style={[styles.voucherAmount, { color: T.muted }]}>₱{v.amount.toFixed(2)}</Text>
                </View>
                <View style={[styles.voucherStatusBadge, styles.voucherUsed]}>
                  <Text style={[styles.voucherStatusText, { color: T.muted }]}>USED</Text>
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
                {t.isPermanent ? 'Permanent' : t.expiresAt ? `Expires ${new Date(t.expiresAt).toLocaleString()}` : ''}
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
              <Text style={styles.voucherDate}>{new Date(s.createdAt).toLocaleDateString()}</Text>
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
    </ScrollView>
  );

  return (
    <SafeAreaView style={styles.screen}>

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
            try { await Kiosk.startLockTask(); } catch (_) {}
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

    </SafeAreaView>
  );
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
  voucherActive: { backgroundColor: 'rgba(34,197,94,0.15)' },
  voucherUsed:   { backgroundColor: 'rgba(0,0,0,0.06)' },
  voucherStatusText: { fontSize: 9, fontWeight: '800', color: '#16a34a', letterSpacing: 0.8 },
  deleteBtn: { padding: 4 },
  deleteBtnText: { fontSize: 14, color: T.muted, fontWeight: '700' },
});
