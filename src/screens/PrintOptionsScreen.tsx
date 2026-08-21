import React, { useState, useEffect, useRef } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, FlatList, Image, Animated, ActivityIndicator,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList, AppState } from '../types';
import { getPricing, getSubscriptionInfo, deductSubscriptionCopies, saveTransaction } from '../database';
import { UsbPrinter } from '../../modules/usb-printer';
import { T, shadow, common } from '../theme';
import StepBar from '../components/StepBar';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'PrintOptions'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

const GOLD = '#f0b429';
const NAVY = '#1a2a6c';
const MUTED = '#6b7a99';

export default function PrintOptionsScreen({ navigation, appState, updateAppState }: Props) {
  const [color, setColor]             = useState(appState.printOptions.color);
  const [copies, setCopies]           = useState(appState.printOptions.copies);
  const [orientation, setOrientation] = useState(appState.printOptions.orientation);
  const [fitToPage, setFitToPage]     = useState(appState.printOptions.fitToPage ?? true);
  const [totalPages, setTotalPages]   = useState(1);
  const [pageMode, setPageMode]       = useState<'all' | 'custom'>('all');
  const [selectedSet, setSelectedSet] = useState<Set<number>>(new Set());
  const [currentPage, setCurrentPage] = useState(1);
  const [pageUris, setPageUris]       = useState<(string | null)[]>([]);
  const [previewError, setPreviewError]         = useState('');
  const [previewRetryTick, setPreviewRetryTick] = useState(0);
  const [bwPrice, setBwPrice]         = useState(2);
  const [colorPrice, setColorPrice]   = useState(8);
  const [subCredits, setSubCredits]   = useState<{ remainingBw: number; remainingColor: number } | null>(null);

  const file     = appState.selectedFiles[0];
  const hasPdf   = file?.type === 'application/pdf';
  const hasImage = file?.type?.startsWith('image/');
  const btReceiving = appState.btReceiving ?? false;
  const btProgress  = appState.btProgress ?? 0;
  // Progress % is only meaningful when the sender told us a total size up
  // front (file.size > 0) — some system-notification-path transfers never
  // report a size, in which case we fall back to an indeterminate bar
  // instead of showing a fake/stuck 0%.
  const btHasRealProgress = btReceiving && (file?.size ?? 0) > 0;

  const onViewableChanged = useRef(({ viewableItems }: any) => {
    if (viewableItems.length > 0) setCurrentPage((viewableItems[0].index ?? 0) + 1);
  }).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 40 }).current;

  // Indeterminate animation — only used when we have no real progress % to show
  const btAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!btReceiving || btHasRealProgress) return;
    const loop = Animated.loop(
      Animated.timing(btAnim, { toValue: 1, duration: 1400, useNativeDriver: false })
    );
    loop.start();
    return () => loop.stop();
  }, [btReceiving, btHasRealProgress]);

  // Real progress animation, driven by BluetoothScreen's onFileProgress via appState.btProgress
  const btProgressAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!btHasRealProgress) return;
    Animated.timing(btProgressAnim, { toValue: btProgress, duration: 200, useNativeDriver: false }).start();
  }, [btProgress, btHasRealProgress]);

  useEffect(() => {
    loadPricing();
    if (appState.subscriberAccountId) {
      getSubscriptionInfo(appState.subscriberAccountId).then(info => {
        if (info) setSubCredits({ remainingBw: info.remainingBw, remainingColor: info.remainingColor });
      });
    }
  }, []);

  // Load page count then render all pages when file is ready
  useEffect(() => {
    if (btReceiving || !file?.uri) return;
    if (!hasPdf) return;
    setPreviewError('');
    setPageUris([]);
    UsbPrinter.getPageCount(file.uri)
      .then(n => {
        setTotalPages(n);
        setPageUris(new Array(n).fill(null));
        // Render all pages sequentially
        for (let i = 0; i < n; i++) {
          const idx = i;
          UsbPrinter.renderPageToImage(file.uri, idx)
            .then(uri => setPageUris(prev => {
              const next = [...prev];
              next[idx] = uri;
              return next;
            }))
            .catch((e: any) => {
              // Only surface an error if EVERY page in the doc fails — a lone
              // bad page just stays a small spinner, not worth blocking the rest.
              setPageUris(prev => {
                const next = [...prev];
                next[idx] = 'error';
                if (next.every(p => p === 'error')) {
                  setPreviewError(e?.message ?? 'Could not render this file.');
                }
                return next;
              });
            });
        }
      })
      .catch((e: any) => {
        setTotalPages(1);
        setPageUris([]);
        setPreviewError(e?.message ?? 'Could not open this file — it may not have finished transferring correctly.');
      });
  }, [btReceiving, file?.uri, previewRetryTick]);

  const loadPricing = async () => {
    setBwPrice(await getPricing('A4', 'bw'));
    setColorPrice(await getPricing('A4', 'color'));
  };

  const togglePage = (idx: number) => {
    setSelectedSet(prev => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx); else next.add(idx);
      return next;
    });
  };

  const selectedPageIndices = pageMode === 'all'
    ? [] // empty = all pages in printDirect
    : Array.from(selectedSet).sort((a, b) => a - b);

  const printPageCount = pageMode === 'all'
    ? totalPages
    : (selectedSet.size > 0 ? selectedSet.size : totalPages);

  const totalPrice = printPageCount * copies * (color ? colorPrice : bwPrice);

  // Credits needed for this job
  const creditBw    = color ? 0 : printPageCount * copies;
  const creditColor = color ? printPageCount * copies : 0;
  const hasEnoughCredits = subCredits !== null
    && subCredits.remainingBw >= creditBw
    && subCredits.remainingColor >= creditColor;

  const handleContinue = async () => {
    const opts = {
      paperSize: 'A4' as const,
      color,
      copies,
      orientation,
      selectedPages: selectedPageIndices,
      totalPages,
      fitToPage,
    };
    updateAppState({ printOptions: opts, estimatedPrice: totalPrice });

    // Subscriber with enough credits → skip Payment entirely
    if (appState.subscriberAccountId && hasEnoughCredits) {
      await deductSubscriptionCopies(appState.subscriberAccountId, creditBw, creditColor);
      const txId = `TX-${Date.now()}`;
      await saveTransaction({
        timestamp: new Date().toISOString(),
        fileCount: appState.selectedFiles.length,
        totalPages: printPageCount * copies,
        colorPages: creditColor,
        bwPages: creditBw,
        paperSize: 'A4',
        copies,
        totalAmount: 0,
        paymentMethod: 'voucher',
        paymentStatus: 'completed',
        files: JSON.stringify(appState.selectedFiles.map(f => f.name)),
      });
      updateAppState({ transactionId: txId });
      navigation.navigate('Printing');
      return;
    }

    navigation.navigate('Payment');
  };

  return (
    <SafeAreaView style={styles.screen}>
      <TouchableOpacity style={common.backBtn} onPress={() => navigation.goBack()}>
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Print Options</Text>

        <View style={styles.body}>

          {/* ── LEFT: Preview ── */}
          <View style={styles.previewCard}>
            {/* Header */}
            <View style={styles.pageNav}>
              <Text style={styles.previewLabel} numberOfLines={1}>
                {file?.name}
              </Text>
              <Text style={styles.pageNavLabel}>
                {totalPages} page{totalPages !== 1 ? 's' : ''}
              </Text>
            </View>

            {/* Preview area */}
            <View style={styles.previewArea}>
              {btReceiving ? (
                /* ── Bluetooth receiving overlay ───────────────────────────── */
                <View style={styles.btOverlay}>
                  <ActivityIndicator size="large" color={NAVY} />
                  <Text style={styles.btOverlayTitle}>Receiving file…</Text>
                  <Text style={styles.btOverlayName} numberOfLines={2}>{file?.name}</Text>
                  {file?.size > 0 && (
                    <Text style={styles.btOverlaySub}>
                      {file.size >= 1048576
                        ? `${(file.size / 1048576).toFixed(1)} MB`
                        : `${(file.size / 1024).toFixed(0)} KB`}
                    </Text>
                  )}
                  <View style={styles.btTrack}>
                    {btHasRealProgress ? (
                      <Animated.View style={[styles.btBar, {
                        width: btProgressAnim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
                      }]} />
                    ) : (
                      <Animated.View style={[styles.btBar, {
                        width: '45%',
                        position: 'absolute',
                        left: btAnim.interpolate({ inputRange: [0, 1], outputRange: ['-45%', '100%'] }),
                      }]} />
                    )}
                  </View>
                  {btHasRealProgress ? (
                    <Text style={styles.btOverlaySub}>
                      {Math.round(btProgress * 100)}%
                      {file?.size > 0 ? ` · ${(btProgress * file.size / 1024).toFixed(0)} / ${(file.size / 1024).toFixed(0)} KB` : ''}
                    </Text>
                  ) : (
                    <Text style={styles.btOverlaySub}>Preview will load once fully received.</Text>
                  )}
                </View>
              ) : hasImage ? (
                /* ── Image preview ─────────────────────────────────────────── */
                <ScrollView
                  style={{ flex: 1 }}
                  contentContainerStyle={[
                    styles.imageScrollContent,
                    orientation === 'landscape' && styles.imageScrollLandscape,
                  ]}
                  showsVerticalScrollIndicator={false}
                  showsHorizontalScrollIndicator={false}
                >
                  <Image
                    source={{ uri: file.uri }}
                    style={[
                      styles.imagePreview,
                      orientation === 'landscape' && styles.imagePreviewLandscape,
                      !fitToPage && styles.imagePreviewActual,
                      !color && { filter: [{ grayscale: 1 }] } as any,
                    ]}
                    resizeMode={fitToPage ? 'contain' : 'center'}
                  />
                </ScrollView>
              ) : pageUris.length > 0 ? (
                /* ── PDF scrollable pages ──────────────────────────────────── */
                <FlatList
                  data={pageUris}
                  keyExtractor={(_, i) => String(i)}
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={styles.pdfScrollContent}
                  onViewableItemsChanged={onViewableChanged}
                  viewabilityConfig={viewabilityConfig}
                  extraData={color}
                  renderItem={({ item: uri, index }) => (
                    <View style={[
                      styles.pdfPage,
                      orientation === 'landscape' && styles.pdfPageLandscape,
                    ]}>
                      {uri && uri !== 'error' ? (
                        <Image
                          source={{ uri }}
                          style={[
                            styles.pdfPageImage,
                            orientation === 'landscape' && styles.pdfPageImageLandscape,
                            !fitToPage && styles.pdfPageImageActual,
                            !color && { filter: [{ grayscale: 1 }] } as any,
                          ]}
                          resizeMode={fitToPage ? 'contain' : 'center'}
                        />
                      ) : uri === 'error' ? (
                        <View style={styles.pageLoadingBox}>
                          <Text style={{ fontSize: 24 }}>⚠️</Text>
                          <Text style={styles.pageLoadingText}>Page {index + 1} failed to load</Text>
                        </View>
                      ) : (
                        <View style={styles.pageLoadingBox}>
                          <ActivityIndicator size="small" color={NAVY} />
                          <Text style={styles.pageLoadingText}>Page {index + 1}</Text>
                        </View>
                      )}
                    </View>
                  )}
                />
              ) : (
                <View style={styles.previewPlaceholder}>
                  <Text style={styles.previewIcon}>{previewError ? '⚠️' : '📄'}</Text>
                  <Text style={styles.previewName} numberOfLines={2}>{file?.name}</Text>
                  {previewError ? (
                    <>
                      <Text style={[styles.btOverlaySub, { marginTop: 8, textAlign: 'center', paddingHorizontal: 16 }]}>
                        {previewError}
                      </Text>
                      <TouchableOpacity
                        style={[common.navyBtn, { marginTop: 14, paddingHorizontal: 24 }]}
                        onPress={() => setPreviewRetryTick(t => t + 1)}
                      >
                        <Text style={common.navyBtnText}>Try Again</Text>
                      </TouchableOpacity>
                    </>
                  ) : file?.uri ? (
                    <ActivityIndicator size="small" color={NAVY} style={{ marginTop: 8 }} />
                  ) : null}
                </View>
              )}
            </View>

            {/* Page indicator */}
            {totalPages > 1 && (
              <Text style={styles.pageCounter}>Page {currentPage} of {totalPages}</Text>
            )}
          </View>

          {/* ── RIGHT: Options ── */}
          <ScrollView style={styles.optsCard} contentContainerStyle={styles.optsContent} showsVerticalScrollIndicator={false}>

            {/* Paper Size */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>PAPER SIZE</Text>
              <View style={styles.togRow}>
                <View style={[styles.togBtn, styles.togBtnActive]}>
                  <Text style={[styles.togBtnText, styles.togBtnTextActive]}>A4</Text>
                </View>
              </View>
            </View>

            {/* Color Mode */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>COLOR MODE</Text>
              <View style={styles.togRow}>
                <TouchableOpacity style={[styles.togBtn, !color && styles.togBtnActive]} onPress={() => setColor(false)}>
                  <Text style={[styles.togBtnText, !color && styles.togBtnTextActive]}>B &amp; W</Text>
                  <Text style={[styles.togBtnPrice, !color && styles.togBtnTextActive]}>₱{bwPrice}/pg</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.togBtn, color && styles.togBtnActive]} onPress={() => setColor(true)}>
                  <Text style={[styles.togBtnText, color && styles.togBtnTextActive]}>Color</Text>
                  <Text style={[styles.togBtnPrice, color && styles.togBtnTextActive]}>₱{colorPrice}/pg</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Orientation */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>ORIENTATION</Text>
              <View style={styles.togRow}>
                <TouchableOpacity style={[styles.togBtn, orientation === 'portrait' && styles.togBtnActive]} onPress={() => setOrientation('portrait')}>
                  <Text style={[styles.togBtnText, orientation === 'portrait' && styles.togBtnTextActive]}>Portrait</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.togBtn, orientation === 'landscape' && styles.togBtnActive]} onPress={() => setOrientation('landscape')}>
                  <Text style={[styles.togBtnText, orientation === 'landscape' && styles.togBtnTextActive]}>Landscape</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Fit to Page */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>FIT TO PAGE</Text>
              <View style={styles.togRow}>
                <TouchableOpacity
                  style={[styles.togBtn, fitToPage && styles.togBtnActive]}
                  onPress={() => setFitToPage(true)}
                >
                  <Text style={[styles.togBtnText, fitToPage && styles.togBtnTextActive]}>Fit to Page</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.togBtn, !fitToPage && styles.togBtnActive]}
                  onPress={() => setFitToPage(false)}
                >
                  <Text style={[styles.togBtnText, !fitToPage && styles.togBtnTextActive]}>Actual Size</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Pages to Print */}
            <View style={styles.section}>
              <View style={styles.pagesHeader}>
                <Text style={styles.secLbl}>PAGES TO PRINT</Text>
                {pageMode === 'custom' && (
                  <View style={styles.pagesHeaderActions}>
                    <TouchableOpacity
                      style={[styles.selectAllBtn, selectedSet.size === totalPages && styles.selectAllBtnActive]}
                      onPress={() => {
                        const allPages = new Set(Array.from({ length: totalPages }, (_, i) => i));
                        setSelectedSet(selectedSet.size === totalPages ? new Set() : allPages);
                      }}
                    >
                      <Text style={[styles.selectAllBtnText, selectedSet.size === totalPages && styles.selectAllBtnTextActive]}>
                        {selectedSet.size === totalPages ? 'Deselect All' : 'Select All'}
                      </Text>
                    </TouchableOpacity>
                    {selectedSet.size > 0 && selectedSet.size < totalPages && (
                      <TouchableOpacity
                        style={styles.clearBtn}
                        onPress={() => setSelectedSet(new Set())}
                      >
                        <Text style={styles.clearBtnText}>Clear</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}
              </View>
              <View style={styles.togRow}>
                <TouchableOpacity
                  style={[styles.togBtn, pageMode === 'all' && styles.togBtnActive]}
                  onPress={() => { setPageMode('all'); setSelectedSet(new Set()); }}
                >
                  <Text style={[styles.togBtnText, pageMode === 'all' && styles.togBtnTextActive]}>
                    All ({totalPages})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.togBtn, pageMode === 'custom' && styles.togBtnActive]}
                  onPress={() => setPageMode('custom')}
                >
                  <Text style={[styles.togBtnText, pageMode === 'custom' && styles.togBtnTextActive]}>
                    {pageMode === 'custom' && selectedSet.size > 0
                      ? `Selected: ${selectedSet.size}`
                      : 'Custom'}
                  </Text>
                </TouchableOpacity>
              </View>
              {pageMode === 'custom' && (
                <View style={styles.pageGrid}>
                  {Array.from({ length: totalPages }, (_, i) => (
                    <TouchableOpacity
                      key={i}
                      style={[styles.pageBtn, selectedSet.has(i) && styles.pageBtnActive]}
                      onPress={() => togglePage(i)}
                    >
                      <Text style={[styles.pageBtnText, selectedSet.has(i) && styles.pageBtnTextActive]}>
                        {i + 1}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </View>

            {/* Copies */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>COPIES</Text>
              <View style={styles.copiesRow}>
                <TouchableOpacity style={styles.copiesBtn} onPress={() => setCopies(c => Math.max(1, c - 1))}>
                  <Text style={styles.copiesBtnText}>−</Text>
                </TouchableOpacity>
                <Text style={styles.copiesVal}>{copies}</Text>
                <TouchableOpacity style={styles.copiesBtn} onPress={() => setCopies(c => Math.min(99, c + 1))}>
                  <Text style={styles.copiesBtnText}>+</Text>
                </TouchableOpacity>
                <Text style={styles.copiesCalc}>
                  × {printPageCount} pg × ₱{color ? colorPrice : bwPrice}
                </Text>
              </View>
            </View>

            {/* Subscriber credit summary */}
            {appState.subscriberAccountId && subCredits !== null && (
              <View style={[styles.creditBox, !hasEnoughCredits && styles.creditBoxWarn]}>
                <Text style={styles.creditBoxTitle}>
                  {hasEnoughCredits ? '🎫  Print Credits' : '⚠️  Insufficient Credits'}
                </Text>
                <View style={styles.creditBoxRow}>
                  <Text style={styles.creditBoxItem}>B&W: {subCredits.remainingBw} left</Text>
                  <Text style={styles.creditBoxSep}>·</Text>
                  <Text style={[styles.creditBoxItem, { color: '#b45309' }]}>Color: {subCredits.remainingColor} left</Text>
                  <Text style={styles.creditBoxSep}>·</Text>
                  <Text style={[styles.creditBoxItem, { color: hasEnoughCredits ? '#16a34a' : '#b91c1c' }]}>
                    Need: {color ? `${creditColor} Color` : `${creditBw} B&W`}
                  </Text>
                </View>
              </View>
            )}

            {/* Price box */}
            <View style={styles.priceBox}>
              <Text style={styles.priceLbl}>Total Amount</Text>
              <Text style={styles.priceVal}>₱{totalPrice.toFixed(2)}</Text>
            </View>

            {/* Actions */}
            <View style={styles.actions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => navigation.goBack()}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.contBtn, btReceiving && { opacity: 0.4 }]}
                onPress={handleContinue}
                disabled={btReceiving}
              >
                <Text style={styles.contBtnText}>
                  {btReceiving
                    ? 'Receiving file…'
                    : (appState.subscriberAccountId && hasEnoughCredits)
                      ? `🖨️  Print with Credits (${color ? creditColor + ' Color' : creditBw + ' B&W'})`
                      : 'Continue to Payment →'}
                </Text>
              </TouchableOpacity>
            </View>

          </ScrollView>
        </View>
      </View>

      <StepBar active={2} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen:  { flex: 1, backgroundColor: T.bg },
  main:    { flex: 1, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 4, gap: 12 },
  title:   { fontSize: 26, fontWeight: '800', color: NAVY },

  body: { flex: 1, flexDirection: 'row', gap: 14, minHeight: 0 },

  // ── Preview Card ──
  previewCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 24,
    padding: 16,
    gap: 10,
    alignItems: 'center',
    ...shadow,
  },
  pageNav:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' },
  pageNavLabel: { fontSize: 13, fontWeight: '700', color: NAVY },
  previewLabel: { fontSize: 11, fontWeight: '600', color: MUTED, flex: 1, marginRight: 8 },
  previewArea:  { flex: 1, width: '100%', backgroundColor: '#e8eaf6', borderRadius: 12, overflow: 'hidden', minHeight: 0 },

  // Image preview
  imageScrollContent:   { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 8 },
  imageScrollLandscape: { padding: 4 },
  imagePreview:         { width: '100%', aspectRatio: 0.707 },  // A4 portrait ratio
  imagePreviewLandscape:{ width: '100%', aspectRatio: 1.414 }, // A4 landscape ratio
  imagePreviewActual:   { width: undefined, height: undefined, flex: 1 },

  // PDF scrollable pages
  pdfScrollContent: { padding: 8, gap: 12, alignItems: 'center' },
  pdfPage: {
    width: '100%',
    aspectRatio: 0.707,  // A4 portrait
    backgroundColor: '#fff',
    borderRadius: 4,
    overflow: 'hidden',
    elevation: 2,
  },
  pdfPageLandscape: { aspectRatio: 1.414 },  // A4 landscape
  pdfPageImage:     { width: '100%', height: '100%' },
  pdfPageImageLandscape: { width: '100%', height: '100%' },
  pdfPageImageActual: { width: '100%', height: '100%' },

  pageLoadingBox:  { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  pageLoadingText: { fontSize: 11, color: MUTED, fontWeight: '600' },
  pageCounter:     { fontSize: 11, fontWeight: '700', color: MUTED },

  previewPlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16 },
  previewIcon:        { fontSize: 48 },
  previewName:        { fontSize: 12, fontWeight: '600', color: MUTED, textAlign: 'center' },

  // ── Options Card ──
  optsCard:    { flex: 1.2, backgroundColor: '#fff', borderRadius: 24, ...shadow },
  optsContent: { padding: 14, gap: 8 },
  section:     { gap: 3 },
  secLbl:      { fontSize: 9, fontWeight: '700', color: MUTED, letterSpacing: 1, textTransform: 'uppercase' },

  togRow: { flexDirection: 'row', gap: 6 },
  togBtn: {
    flex: 1, paddingVertical: 7, borderRadius: 8,
    borderWidth: 1.5, borderColor: T.border, alignItems: 'center', gap: 1,
  },
  togBtnActive:     { backgroundColor: NAVY, borderColor: NAVY },
  togBtnText:       { fontSize: 12, fontWeight: '700', color: MUTED },
  togBtnTextActive: { color: '#fff' },
  togBtnPrice:      { fontSize: 9, color: MUTED, fontWeight: '600' },

  pagesHeader:        { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  pagesHeaderActions: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  selectAllBtn: {
    height: 24, paddingHorizontal: 8, borderRadius: 8,
    borderWidth: 1.5, borderColor: T.border,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#f8f9ff',
  },
  selectAllBtnActive:    { backgroundColor: NAVY, borderColor: NAVY },
  selectAllBtnText:      { fontSize: 10, fontWeight: '700', color: MUTED },
  selectAllBtnTextActive:{ color: '#fff' },
  clearBtn: {
    height: 24, paddingHorizontal: 8, borderRadius: 8,
    borderWidth: 1.5, borderColor: T.border,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#f8f9ff',
  },
  clearBtnText: { fontSize: 10, fontWeight: '700', color: MUTED },
  pageGrid:     { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 2 },
  pageBtn: {
    width: 30, height: 30, borderRadius: 7,
    borderWidth: 1.5, borderColor: T.border,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#f8f9ff',
  },
  pageBtnActive:     { backgroundColor: NAVY, borderColor: NAVY },
  pageBtnText:       { fontSize: 12, fontWeight: '700', color: MUTED },
  pageBtnTextActive: { color: '#fff' },

  copiesRow:     { flexDirection: 'row', alignItems: 'center', gap: 10 },
  copiesBtn:     { width: 30, height: 30, borderRadius: 8, borderWidth: 1.5, borderColor: T.border, alignItems: 'center', justifyContent: 'center' },
  copiesBtnText: { fontSize: 17, fontWeight: '700', color: NAVY },
  copiesVal:     { fontSize: 18, fontWeight: '800', color: NAVY, minWidth: 28, textAlign: 'center' },
  copiesCalc:    { fontSize: 10, color: MUTED, fontWeight: '600', flex: 1 },

  creditBox: {
    backgroundColor: 'rgba(26,42,108,0.05)',
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: 'rgba(26,42,108,0.15)',
    paddingVertical: 7,
    paddingHorizontal: 12,
    gap: 3,
  },
  creditBoxWarn: {
    backgroundColor: 'rgba(239,68,68,0.06)',
    borderColor: 'rgba(239,68,68,0.25)',
  },
  creditBoxTitle: { fontSize: 11, fontWeight: '800', color: NAVY },
  creditBoxRow:   { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  creditBoxItem:  { fontSize: 10, fontWeight: '700', color: MUTED },
  creditBoxSep:   { fontSize: 10, color: MUTED },

  priceBox: {
    backgroundColor: 'rgba(240,180,41,0.08)',
    borderRadius: 12, borderWidth: 1, borderColor: 'rgba(240,180,41,0.25)',
    paddingVertical: 9, paddingHorizontal: 16,
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  priceLbl: { fontSize: 12, color: MUTED, fontWeight: '600' },
  priceVal: { fontSize: 19, fontWeight: '800', color: GOLD },

  actions:       { flexDirection: 'row', gap: 10, marginTop: 2 },
  cancelBtn:     { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 2, borderColor: T.border, alignItems: 'center' },
  cancelBtnText: { fontSize: 13, fontWeight: '700', color: MUTED },
  contBtn:       { flex: 2, backgroundColor: NAVY, borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  contBtnText:   { color: '#fff', fontSize: 13, fontWeight: '700' },

  // BT receiving overlay
  btOverlay:     { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  btOverlayTitle:{ fontSize: 18, fontWeight: '800', color: NAVY },
  btOverlayName: { fontSize: 13, color: MUTED, textAlign: 'center' },
  btOverlaySub:  { fontSize: 12, color: MUTED, textAlign: 'center' },
  btTrack:       { width: '100%', height: 8, backgroundColor: 'rgba(26,42,108,0.10)', borderRadius: 4, overflow: 'hidden', position: 'relative' },
  btBar:         { height: '100%', backgroundColor: NAVY, borderRadius: 4 },
});
