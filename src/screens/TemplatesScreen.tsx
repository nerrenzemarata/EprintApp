import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  FlatList, Alert, ActivityIndicator,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp, useRoute } from '@react-navigation/native';
import { RootStackParamList, AppState, Template } from '../types';
import {
  getTemplates, makeTemplatePermanent, toggleTemplateVisibility,
  purgeExpiredTemplates, getSubscriptionInfo, getSetting,
  SUBSCRIPTION_PLANS,
} from '../database';
import { T, shadow, common } from '../theme';
import HexBackground from '../components/HexBackground';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Templates'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

function formatExpiry(expiresAt: string | null, isPermanent: number): {
  label: string; color: string; bg: string;
} {
  if (isPermanent === 1) return { label: 'Permanent', color: '#16a34a', bg: 'rgba(34,197,94,0.12)' };
  if (!expiresAt) return { label: 'Permanent', color: '#16a34a', bg: 'rgba(34,197,94,0.12)' };
  const diff = new Date(expiresAt).getTime() - Date.now();
  if (diff <= 0) return { label: 'Expired', color: '#dc2626', bg: 'rgba(239,68,68,0.12)' };
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  const label = h > 0 ? `${h}h ${m}m left` : `${m}m left`;
  return { label, color: '#b45309', bg: 'rgba(240,180,41,0.14)' };
}

function getFileTypeLabel(type: string): string {
  if (type.includes('pdf')) return 'PDF';
  if (type.includes('word') || type.includes('document')) return 'DOC';
  if (type.includes('jpeg') || type.includes('jpg')) return 'JPG';
  if (type.includes('png')) return 'PNG';
  return 'FILE';
}

function getFileTypeColor(type: string): string {
  if (type.includes('pdf')) return '#e53e3e';
  if (type.includes('word') || type.includes('document')) return '#2563eb';
  if (type.includes('image')) return '#7c3aed';
  return '#475569';
}

export default function TemplatesScreen({ navigation, appState, updateAppState }: Props) {
  const route = useRoute<RouteProp<RootStackParamList, 'Templates'>>();

  const [templates, setTemplates]     = useState<Template[]>([]);
  const [loading, setLoading]         = useState(true);
  const [accountId, setAccountId]     = useState<string | null>(null);
  const [subInfo, setSubInfo]         = useState<{ plan: string; remainingBw: number; remainingColor: number } | null>(null);
  const [expiryHours, setExpiryHours] = useState('2');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadTemplates = useCallback(async () => {
    await purgeExpiredTemplates();
    const rows = await getTemplates(accountId ?? undefined);
    setTemplates(rows);
    setLoading(false);
  }, [accountId]);

  useEffect(() => {
    getSetting('template_expiry_hours', '2').then(setExpiryHours);
    loadTemplates();
    pollRef.current = setInterval(loadTemplates, 60000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [loadTemplates]);

  // Pick up accountId passed back from TemplateLoginScreen
  useEffect(() => {
    const loggedInAs = (route.params as any)?.loggedInAs as string | undefined;
    if (loggedInAs && loggedInAs !== accountId) {
      setAccountId(loggedInAs);
      getSubscriptionInfo(loggedInAs).then(setSubInfo);
    }
  }, [(route.params as any)?.loggedInAs]);

  const handleToggleVisibility = async (tmpl: Template) => {
    const makePublic = tmpl.isPublic === 0;
    await toggleTemplateVisibility(tmpl.id, makePublic);
    loadTemplates();
  };

  const handlePrint = (tmpl: Template) => {
    updateAppState({
      selectedFiles: [{ name: tmpl.name, uri: tmpl.uri, size: tmpl.size, type: tmpl.type }],
      subscriberAccountId: accountId ?? undefined,
    });
    navigation.navigate('PrintOptions');
  };

  const handleMakePermanent = async (tmpl: Template) => {
    if (!accountId) {
      navigation.navigate('Subscription');
      return;
    }
    await makeTemplatePermanent(tmpl.id, accountId);
    loadTemplates();
  };

  const handleLogout = () => {
    setAccountId(null);
    setSubInfo(null);
    updateAppState({ subscriberAccountId: undefined });
    loadTemplates();
  };

  // ── Template list item ────────────────────────────────────────────────────
  const renderItem = ({ item }: { item: Template }) => {
    const expiry = formatExpiry(item.expiresAt, item.isPermanent);
    const typeColor = getFileTypeColor(item.type);
    const typeLabel = getFileTypeLabel(item.type);
    const isOwn = accountId !== null && item.accountId === accountId;
    const isPublic = item.isPublic === 1;

    return (
      <View style={styles.row}>
        <View style={[styles.typeBadge, { backgroundColor: typeColor }]}>
          <Text style={styles.typeBadgeText}>{typeLabel}</Text>
        </View>

        <View style={styles.rowInfo}>
          <Text style={styles.rowName} numberOfLines={1}>{item.name}</Text>
          <View style={styles.badgeRow}>
            <View style={[styles.expiryBadge, { backgroundColor: expiry.bg }]}>
              <Text style={[styles.expiryText, { color: expiry.color }]}>{expiry.label}</Text>
            </View>
            {/* Visibility badge — only show for subscriber-owned files */}
            {isOwn && (
              <View style={[styles.visBadge, isPublic ? styles.visBadgePublic : styles.visBadgePrivate]}>
                <Text style={[styles.visText, { color: isPublic ? '#16a34a' : '#6b7a99' }]}>
                  {isPublic ? '🌐 Public' : '🔒 Private'}
                </Text>
              </View>
            )}
          </View>
        </View>

        <View style={styles.rowActions}>
          <TouchableOpacity style={styles.actionBtn} onPress={() => handlePrint(item)}>
            <Text style={styles.actionBtnText}>🖨️ Print</Text>
          </TouchableOpacity>

          {/* Make permanent — only for non-permanent files */}
          {item.isPermanent === 0 && (
            <TouchableOpacity
              style={[styles.actionBtn, styles.actionBtnGold]}
              onPress={() => handleMakePermanent(item)}
            >
              <Text style={[styles.actionBtnText, { color: T.navy }]}>⭐ Keep</Text>
            </TouchableOpacity>
          )}

          {/* Visibility toggle — only for subscriber's own files */}
          {isOwn && (
            <TouchableOpacity
              style={[styles.actionBtn, isPublic ? styles.actionBtnGreen : styles.actionBtnMuted]}
              onPress={() => handleToggleVisibility(item)}
            >
              <Text style={[styles.actionBtnText, { color: isPublic ? '#16a34a' : '#6b7a99' }]}>
                {isPublic ? '🌐' : '🔒'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.pageTitle}>My Templates</Text>

        <View style={styles.columns}>

          {/* ── LEFT: Template list ── */}
          <View style={[styles.card, { flex: 1 }]}>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>Saved Files</Text>
            </View>

            {loading ? (
              <View style={styles.center}>
                <ActivityIndicator size="large" color={T.navy} />
              </View>
            ) : templates.length === 0 ? (
              <View style={styles.center}>
                <Text style={styles.emptyIcon}>📂</Text>
                <Text style={styles.emptyTitle}>No saved templates yet</Text>
                <Text style={styles.emptySub}>Upload a file to get started.</Text>
              </View>
            ) : (
              <FlatList
                data={templates}
                keyExtractor={item => item.id.toString()}
                renderItem={renderItem}
                contentContainerStyle={styles.listContent}
                ItemSeparatorComponent={() => <View style={styles.separator} />}
              />
            )}
          </View>

          {/* ── RIGHT: Upload + Account ── */}
          <View style={styles.rightCol}>

            {/* Upload section */}
            <View style={[styles.card, styles.uploadCard]}>
              <Text style={styles.cardTitle}>Save New Template</Text>
              <Text style={styles.uploadSub}>
                Files are saved for {expiryHours} hours unless you subscribe.
              </Text>

              <TouchableOpacity
                style={styles.uploadBtn}
                onPress={() => navigation.navigate('FileSelection', { source: 'local', templateMode: true })}
              >
                <Text style={styles.uploadBtnIcon}>📁</Text>
                <Text style={styles.uploadBtnText}>From USB</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.uploadBtn}
                onPress={() => navigation.navigate('Bluetooth', { templateMode: true })}
              >
                <Text style={styles.uploadBtnIcon}>📶</Text>
                <Text style={styles.uploadBtnText}>Bluetooth</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.uploadBtn}
                onPress={() => navigation.navigate('QrUpload', { templateMode: true })}
              >
                <Text style={styles.uploadBtnIcon}>📷</Text>
                <Text style={styles.uploadBtnText}>QR Code</Text>
              </TouchableOpacity>
            </View>

            {/* Account section */}
            <View style={[styles.card, styles.accountCard]}>
              {accountId ? (
                <>
                  {/* Plan badge */}
                  {subInfo && (() => {
                    const planDef = SUBSCRIPTION_PLANS.find(p => p.key === subInfo.plan);
                    return planDef ? (
                      <View style={[styles.planBadge, { backgroundColor: planDef.accent }]}>
                        <Text style={styles.planBadgeText}>{planDef.name}</Text>
                      </View>
                    ) : null;
                  })()}

                  <Text style={styles.accountId}>{accountId}</Text>

                  {/* Remaining copies */}
                  {subInfo && (
                    <View style={styles.copiesBox}>
                      <View style={styles.copiesCol}>
                        <Text style={styles.copiesNum}>{subInfo.remainingBw}</Text>
                        <Text style={styles.copiesLbl}>B&W left</Text>
                      </View>
                      <View style={styles.copiesDivider} />
                      <View style={styles.copiesCol}>
                        <Text style={[styles.copiesNum, { color: '#f0b429' }]}>{subInfo.remainingColor}</Text>
                        <Text style={styles.copiesLbl}>Color left</Text>
                      </View>
                    </View>
                  )}

                  <View style={styles.permBadge}>
                    <Text style={styles.permBadgeText}>✓ Permanent storage active</Text>
                  </View>

                  <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
                    <Text style={styles.logoutBtnText}>Logout</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  <Text style={styles.cardTitle}>Account</Text>
                  <Text style={styles.accountHint}>
                    Log in to access your private files and print credits.
                  </Text>
                  <TouchableOpacity
                    style={styles.loginBtn}
                    onPress={() => navigation.navigate('TemplateLogin')}
                    activeOpacity={0.85}
                  >
                    <Text style={styles.loginBtnText}>🔐  Subscriber Login</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.subscribeLink}
                    onPress={() => navigation.navigate('Subscription')}
                  >
                    <Text style={styles.subscribeLinkText}>Subscribe to get an account →</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>

        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  main: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 56,
    paddingBottom: 8,
    gap: 12,
  },
  pageTitle: {
    fontSize: 26,
    fontWeight: '900',
    color: T.navy,
  },
  columns: {
    flex: 1,
    flexDirection: 'row',
    gap: 14,
  },
  card: {
    backgroundColor: T.card,
    borderRadius: 24,
    overflow: 'hidden',
    ...shadow,
  },
  cardHeader: {
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: T.border,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: T.navy,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 32,
  },
  emptyIcon:  { fontSize: 46 },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: T.navy },
  emptySub:   { fontSize: 12, color: T.muted, textAlign: 'center' },

  // ── List ──
  listContent: { padding: 12 },
  separator: { height: 1, backgroundColor: T.border, marginVertical: 4 },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  typeBadge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 4,
    minWidth: 40,
    alignItems: 'center',
  },
  typeBadgeText: { fontSize: 9, fontWeight: '800', color: '#fff', letterSpacing: 0.5 },

  rowInfo: { flex: 1, gap: 4 },
  rowName: { fontSize: 13, fontWeight: '700', color: T.navy },
  expiryBadge: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  expiryText: { fontSize: 10, fontWeight: '700' },

  badgeRow: { flexDirection: 'row', gap: 6, alignItems: 'center', flexWrap: 'wrap' },

  visBadge:        { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3 },
  visBadgePublic:  { backgroundColor: 'rgba(34,197,94,0.12)' },
  visBadgePrivate: { backgroundColor: 'rgba(107,122,153,0.12)' },
  visText:         { fontSize: 10, fontWeight: '700' },

  rowActions: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  actionBtn: {
    backgroundColor: 'rgba(26,42,108,0.07)',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  actionBtnGold:  { backgroundColor: 'rgba(240,180,41,0.18)' },
  actionBtnGreen: { backgroundColor: 'rgba(34,197,94,0.12)' },
  actionBtnMuted: { backgroundColor: 'rgba(107,122,153,0.10)' },
  actionBtnText:  { fontSize: 12, fontWeight: '700', color: T.navy },

  // ── Right column ──
  rightCol: { width: 260, gap: 14 },
  uploadCard: {
    padding: 18,
    gap: 10,
  },
  uploadSub: {
    fontSize: 11,
    color: T.muted,
    fontWeight: '600',
    marginBottom: 4,
  },
  uploadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: T.bg,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1.5,
    borderColor: T.border,
  },
  uploadBtnIcon: { fontSize: 18 },
  uploadBtnText: { fontSize: 13, fontWeight: '700', color: T.navy },

  accountCard: {
    padding: 18,
    gap: 10,
    flex: 1,
  },
  planBadge: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5, alignSelf: 'flex-start' },
  planBadgeText: { fontSize: 11, fontWeight: '900', color: '#fff', letterSpacing: 0.5 },
  permBadge: {
    backgroundColor: 'rgba(34,197,94,0.14)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  permBadgeText: { fontSize: 11, fontWeight: '700', color: '#16a34a' },
  accountId: {
    fontSize: 16,
    fontWeight: '900',
    color: T.navy,
    letterSpacing: 2,
    fontFamily: 'monospace',
  },
  copiesBox: {
    flexDirection: 'row',
    backgroundColor: T.bg,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: T.border,
    padding: 10,
  },
  copiesCol:     { flex: 1, alignItems: 'center', gap: 2 },
  copiesNum:     { fontSize: 24, fontWeight: '900', color: T.navy },
  copiesLbl:     { fontSize: 10, fontWeight: '700', color: T.muted },
  copiesDivider: { width: 1, backgroundColor: T.border, marginHorizontal: 6 },
  logoutBtn: {
    backgroundColor: 'rgba(26,42,108,0.08)',
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: 'center',
  },
  logoutBtnText: { fontSize: 13, fontWeight: '700', color: T.navy },

  accountHint: { fontSize: 12, color: T.muted, fontWeight: '600', textAlign: 'center' },
  loginBtn: {
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    width: '100%',
  },
  loginBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  subscribeLink: { alignItems: 'center', paddingVertical: 4 },
  subscribeLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: T.navy,
    textDecorationLine: 'underline',
    opacity: 0.7,
  },
});
