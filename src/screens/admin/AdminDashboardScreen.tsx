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
} from '../../database';
import { Voucher } from '../../types';
import { T, shadow } from '../../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'AdminDashboard'>;
};

type Tab = 'overview' | 'transactions' | 'pricing' | 'vouchers' | 'templates';

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'overview',     label: 'Overview',     icon: '📊' },
  { key: 'transactions', label: 'Transactions',  icon: '🧾' },
  { key: 'pricing',      label: 'Pricing',       icon: '💰' },
  { key: 'vouchers',     label: 'Vouchers',      icon: '🎟️' },
  { key: 'templates',    label: 'Templates',     icon: '📋' },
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

  useEffect(() => { loadData(); }, []);

  const loadData = async () => {
    const [rev, todayRev, txs, prices, vs, tmpl, subs, expiryH, subP] = await Promise.all([
      getTotalRevenue(), getTodayRevenue(), getTransactions(), getAllPricing(), getAllVouchers(),
      getAllTemplates(), getAllSubscriptions(),
      getSetting('template_expiry_hours', '2'), getSetting('subscription_price', '99'),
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
    const ep: { [k: string]: string } = {};
    prices.forEach(p => { ep[`${p.paperSize}-${p.colorMode}`] = p.pricePerPage.toString(); });
    setEditingPrice(ep);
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
          onPress={() => navigation.reset({ index: 0, routes: [{ name: 'Home' }] })}
          activeOpacity={0.85}
        >
          <Text style={styles.logoutText}>Logout</Text>
        </TouchableOpacity>
      </View>

      {/* ── Tab bar ── */}
      <View style={styles.tabBar}>
        {TABS.map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.tabBtn, activeTab === tab.key && styles.tabBtnActive]}
            onPress={() => setActiveTab(tab.key)}
            activeOpacity={0.85}
          >
            <Text style={styles.tabIcon}>{tab.icon}</Text>
            <Text style={[styles.tabLabel, activeTab === tab.key && styles.tabLabelActive]}>
              {tab.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* ── Content ── */}
      {activeTab === 'overview'     && renderOverview()}
      {activeTab === 'transactions' && renderTransactions()}
      {activeTab === 'pricing'      && renderPricing()}
      {activeTab === 'vouchers'     && renderVouchers()}
      {activeTab === 'templates'    && renderTemplates()}

    </SafeAreaView>
  );
}

function StatCard({ icon, value, label, accent }: { icon: string; value: string; label: string; accent: string }) {
  return (
    <View style={[statStyles.card, { borderTopColor: accent }]}>
      <Text style={statStyles.icon}>{icon}</Text>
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
    gap: 4,
    borderTopWidth: 3,
    ...shadow,
  },
  icon:  { fontSize: 26, marginBottom: 2 },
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
    paddingVertical: 16,
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerLogoE:    { fontSize: 22, fontWeight: '900', color: '#7b93e8' },
  headerLogoPrint:{ color: T.gold },
  headerSub:      { fontSize: 11, color: 'rgba(255,255,255,0.6)', fontWeight: '600', marginTop: 1 },
  logoutBtn: {
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  logoutText: { color: '#fff', fontSize: 13, fontWeight: '700' },

  // ── Tab bar ──
  tabBar: {
    flexDirection: 'row',
    backgroundColor: T.card,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    gap: 3,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  tabBtnActive:  { borderBottomColor: T.navy },
  tabIcon:       { fontSize: 16 },
  tabLabel:      { fontSize: 11, fontWeight: '700', color: T.muted },
  tabLabelActive:{ color: T.navy },

  // ── Tab content ──
  tabScroll: { padding: 20, gap: 14 },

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
