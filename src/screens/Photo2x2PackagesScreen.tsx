import React, { useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ScrollView, Image, ActivityIndicator,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';
import { RootStackParamList, AppState } from '../types';
import { T, shadow } from '../theme';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Photo2x2Packages'>;
  route: RouteProp<RootStackParamList, 'Photo2x2Packages'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

const PACKAGES = [
  { id: 'A', label: 'SET A', desc: '1×1 (8pcs) + 2×2 (2pcs)', price: 40 },
  { id: 'B', label: 'SET B', desc: '1×1 (4pcs) + 2×2 (3pcs)', price: 30 },
  { id: 'C', label: 'SET C', desc: '1×1 (8pcs) + 2×2 (6pcs)', price: 55 },
  { id: 'D', label: 'SET D', desc: '2×2 (8pcs)', price: 40 },
  { id: 'E', label: 'SET E', desc: 'Passport (5pcs)', price: 30 },
  { id: 'F', label: 'SET F', desc: '1×1 (4pcs) + 2×2 (3pcs) + Passport (5pcs)', price: 70 },
];

// Groups per package — size: sm=1×1, md=2×2, lg=passport
const PACKAGE_GROUPS: Record<string, Array<{ size: 'sm' | 'md' | 'lg'; count: number }>> = {
  A: [{ size: 'sm', count: 8 }, { size: 'md', count: 2 }],
  B: [{ size: 'sm', count: 4 }, { size: 'md', count: 3 }],
  C: [{ size: 'sm', count: 8 }, { size: 'md', count: 6 }],
  D: [{ size: 'md', count: 8 }],
  E: [{ size: 'lg', count: 5 }],
  F: [{ size: 'sm', count: 4 }, { size: 'md', count: 3 }, { size: 'lg', count: 5 }],
};

// ── A4 paper preview ──────────────────────────────────────────────────────────

function A4Preview({ packageId, photoUri, isColor }: {
  packageId: string;
  photoUri: string;
  isColor: boolean;
}) {
  const [paperWidth, setPaperWidth] = useState(0);
  const [imagesLoaded, setImagesLoaded] = useState(0);

  const groupsData  = PACKAGE_GROUPS[packageId] ?? [];
  const totalImages = groupsData.reduce((s, g) => s + g.count, 0);
  const isReady     = paperWidth > 0 && imagesLoaded >= totalImages;

  // Convert mm to pixels relative to A4 paper display width.
  // A4 = 210mm wide, 8mm margins each side → 194mm usable.
  // Paper view has 10px padding each side → usable = paperWidth - 20.
  const usable = paperWidth - 20;
  const px = (mm: number) => (usable > 0 ? (mm / 194) * usable : 0);

  const SIZE: Record<'sm' | 'md' | 'lg', { w: number; h: number }> = {
    sm: { w: px(25.4), h: px(25.4) }, // 1×1 inch
    md: { w: px(50.8), h: px(50.8) }, // 2×2 inch
    lg: { w: px(35),   h: px(45) },   // passport
  };

  const gap = Math.max(2, px(2));

  return (
    <View
      style={a4Styles.paper}
      onLayout={e => {
        setPaperWidth(e.nativeEvent.layout.width);
        setImagesLoaded(0); // reset on layout change
      }}
    >
      {/* Loading overlay — shown until layout measured + all images loaded */}
      {!isReady && (
        <View style={a4Styles.loadingOverlay}>
          <ActivityIndicator size="large" color={T.navy} />
          <Text style={a4Styles.loadingText}>Preparing preview…</Text>
        </View>
      )}

      <View style={[a4Styles.content, { gap: gap * 0.5 }, !isReady && { opacity: 0 }]}>
        {groupsData.map((group, gi) => (
          <React.Fragment key={gi}>
            {gi > 0 && <View style={a4Styles.divider} />}
            <View style={[a4Styles.group, { gap }]}>
              {Array.from({ length: group.count }).map((_, i) => {
                const d = SIZE[group.size];
                if (d.w <= 0) return null;
                return (
                  <View key={i} style={[a4Styles.cell, { width: d.w, height: d.h }]}>
                    <Image
                      source={{ uri: photoUri }}
                      style={a4Styles.cellImg}
                      resizeMode="cover"
                      onLoad={() => setImagesLoaded(n => n + 1)}
                    />
                    {!isColor && <View style={a4Styles.bwOverlay} />}
                  </View>
                );
              })}
            </View>
          </React.Fragment>
        ))}
      </View>
    </View>
  );
}

const a4Styles = StyleSheet.create({
  // White A4 sheet at portrait ratio (210:297 ≈ 0.707)
  paper: {
    width: '100%',
    aspectRatio: 0.707,
    backgroundColor: '#fff',
    borderRadius: 4,
    elevation: 3,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 6,
    overflow: 'hidden',
  },
  content: {
    flex: 1,
    padding: 10,
    flexDirection: 'column',
  },
  group: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  divider: {
    width: '100%',
    height: 1,
    borderTopWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#ddd',
    marginVertical: 3,
  },
  cell: {
    overflow: 'hidden',
    backgroundColor: '#f0f0f0',
    borderWidth: 0.5,
    borderColor: '#aaa',
    borderStyle: 'dashed',
  },
  cellImg: {
    width: '100%',
    height: '100%',
    transform: [{ scaleX: -1 }], // un-mirror selfie
  },
  bwOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0)',
    // We use opacity on the parent instead
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
    gap: 8,
    zIndex: 10,
  },
  loadingText: {
    fontSize: 12,
    color: T.muted,
    fontWeight: '600',
  },
});

// ── HTML builder ──────────────────────────────────────────────────────────────

function buildPrintHtml(setId: string, base64: string, mimeType: string, isColor: boolean): string {
  const dataUri = `data:${mimeType};base64,${base64}`;
  const img = (cls: string) => `<div class="${cls}"><img src="${dataUri}"></div>`;
  const divider = `<div class="divider"></div>`;
  const repeat = (cls: string, n: number) => Array.from({ length: n }).map(() => img(cls)).join('\n');

  let cells = '';
  switch (setId) {
    case 'A': cells = repeat('p11', 8) + '\n' + divider + '\n' + repeat('p22', 2); break;
    case 'B': cells = repeat('p11', 4) + '\n' + divider + '\n' + repeat('p22', 3); break;
    case 'C': cells = repeat('p11', 8) + '\n' + divider + '\n' + repeat('p22', 6); break;
    case 'D': cells = repeat('p22', 8); break;
    case 'E': cells = repeat('ppp', 5); break;
    case 'F':
      cells = repeat('p11', 4) + '\n' + divider + '\n' +
              repeat('p22', 3) + '\n' + divider + '\n' +
              repeat('ppp', 5);
      break;
    default:  cells = repeat('p22', 8);
  }

  const bwStyle = isColor ? '' : 'filter: grayscale(100%);';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  @page { size: A4 portrait; margin: 8mm; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: sans-serif; ${bwStyle} }
  .title  { font-size: 8pt; color: #999; text-align: center; margin-bottom: 3mm; }
  .sheet  { display: flex; flex-wrap: wrap; gap: 2mm; }
  .p11    { width: 25.4mm; height: 25.4mm; background: white; overflow: hidden; border: 0.3mm dashed #aaa; box-sizing: border-box; }
  .p22    { width: 50.8mm; height: 50.8mm; background: white; overflow: hidden; border: 0.3mm dashed #aaa; box-sizing: border-box; }
  .ppp    { width: 35mm;   height: 45mm;   background: white; overflow: hidden; border: 0.3mm dashed #aaa; box-sizing: border-box; }
  .p11 img, .p22 img, .ppp img { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); }
  .footer  { font-size: 6pt; color: #ccc; text-align: center; margin-top: 3mm; }
  .divider { width: 100%; height: 0; border-top: 0.3mm dashed #ddd; margin: 2mm 0; }
</style>
</head>
<body>
<div class="title">E-PRINT Photo — SET ${setId}${isColor ? '' : ' (B&amp;W)'}</div>
<div class="sheet">
${cells}
</div>
<div class="footer">Cut along borders</div>
</body>
</html>`;
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function Photo2x2PackagesScreen({ navigation, route, appState, updateAppState }: Props) {
  const { photoBase64, mimeType } = route.params;
  const [selectedId, setSelectedId] = useState('A');
  const [isColor, setIsColor]       = useState(true);

  const selectedPkg = PACKAGES.find(p => p.id === selectedId) ?? PACKAGES[0];
  const photoUri    = `data:${mimeType};base64,${photoBase64}`;

  const handleProceed = () => {
    const html = buildPrintHtml(selectedId, photoBase64, mimeType, isColor);
    updateAppState({ estimatedPrice: selectedPkg.price, photo2x2Html: html });
    navigation.navigate('Payment');
  };

  return (
    <SafeAreaView style={styles.screen}>

      {/* Back button (absolute, like PrintOptionsScreen) */}
      <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
        <Text style={styles.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Photo Print Options</Text>

        <View style={styles.body}>

          {/* ── LEFT: A4 paper preview ── */}
          <View style={styles.previewCard}>
            <View style={styles.previewHeader}>
              <Text style={styles.previewLabel}>A4 Preview</Text>
              <View style={[styles.colorBadge, isColor ? styles.colorBadgeOn : styles.colorBadgeOff]}>
                <Text style={styles.colorBadgeText}>{isColor ? '🎨 Color' : '⬛ B&W'}</Text>
              </View>
            </View>

            {/* Scrollable paper */}
            <ScrollView
              style={styles.previewArea}
              contentContainerStyle={styles.previewAreaContent}
              showsVerticalScrollIndicator={false}
            >
              <A4Preview packageId={selectedId} photoUri={photoUri} isColor={isColor} />
            </ScrollView>

            {/* Package label under preview */}
            <View style={styles.pkgBadge}>
              <Text style={styles.pkgBadgeText} numberOfLines={2}>
                {selectedPkg.label} — {selectedPkg.desc}
              </Text>
            </View>
          </View>

          {/* ── RIGHT: Options ── */}
          <ScrollView
            style={styles.optsCard}
            contentContainerStyle={styles.optsContent}
            showsVerticalScrollIndicator={false}
          >

            {/* Package list */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>CHOOSE PACKAGE</Text>
              {PACKAGES.map(pkg => (
                <TouchableOpacity
                  key={pkg.id}
                  style={[styles.pkgRow, pkg.id === selectedId && styles.pkgRowActive]}
                  onPress={() => setSelectedId(pkg.id)}
                  activeOpacity={0.8}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.pkgLabel, pkg.id === selectedId && styles.pkgLabelActive]}>
                      {pkg.label}
                    </Text>
                    <Text style={[styles.pkgDesc, pkg.id === selectedId && styles.pkgDescActive]}>
                      {pkg.desc}
                    </Text>
                  </View>
                  <Text style={[styles.pkgPrice, pkg.id === selectedId && styles.pkgPriceActive]}>
                    ₱{pkg.price}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Color mode */}
            <View style={styles.section}>
              <Text style={styles.secLbl}>COLOR MODE</Text>
              <View style={styles.togRow}>
                <TouchableOpacity
                  style={[styles.togBtn, !isColor && styles.togBtnActive]}
                  onPress={() => setIsColor(false)}
                >
                  <Text style={[styles.togBtnText, !isColor && styles.togBtnTextActive]}>B &amp; W</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.togBtn, isColor && styles.togBtnActive]}
                  onPress={() => setIsColor(true)}
                >
                  <Text style={[styles.togBtnText, isColor && styles.togBtnTextActive]}>Color</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Price */}
            <View style={styles.priceBox}>
              <Text style={styles.priceLbl}>Total Amount</Text>
              <Text style={styles.priceVal}>₱{selectedPkg.price}</Text>
            </View>

            {/* Actions */}
            <View style={styles.actions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => navigation.goBack()}>
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.contBtn} onPress={handleProceed} activeOpacity={0.85}>
                <Text style={styles.contBtnText}>Continue to Payment →</Text>
              </TouchableOpacity>
            </View>

          </ScrollView>
        </View>
      </View>
    </SafeAreaView>
  );
}

const NAVY  = T.navy;
const MUTED = T.muted;
const GOLD  = T.gold;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },
  main:   { flex: 1, paddingHorizontal: 20, paddingTop: 52, paddingBottom: 4, gap: 12 },
  title:  { fontSize: 26, fontWeight: '800', color: NAVY },

  backBtn: {
    position: 'absolute', top: 12, left: 16, zIndex: 10,
    paddingVertical: 8, paddingHorizontal: 14, borderRadius: 10,
    borderWidth: 1.5, borderColor: 'rgba(26,42,108,0.2)',
    backgroundColor: 'rgba(255,255,255,0.8)',
  },
  backBtnText: { color: NAVY, fontSize: 13, fontWeight: '700' },

  body: { flex: 1, flexDirection: 'row', gap: 14, minHeight: 0 },

  // ── Left: Preview card ──
  previewCard: {
    flex: 1,
    backgroundColor: '#fff',
    borderRadius: 24,
    padding: 16,
    gap: 10,
    alignItems: 'center',
    ...shadow,
  },
  previewHeader: {
    flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', width: '100%',
  },
  previewLabel: { fontSize: 11, fontWeight: '700', color: MUTED, textTransform: 'uppercase', letterSpacing: 1 },
  colorBadge:   { borderRadius: 20, paddingVertical: 4, paddingHorizontal: 10 },
  colorBadgeOn: { backgroundColor: 'rgba(240,180,41,0.15)' },
  colorBadgeOff:{ backgroundColor: 'rgba(0,0,0,0.08)' },
  colorBadgeText: { fontSize: 11, fontWeight: '700', color: NAVY },

  previewArea:        { flex: 1, width: '100%', backgroundColor: '#e8eaf6', borderRadius: 12, overflow: 'hidden' },
  previewAreaContent: { padding: 10, alignItems: 'center' },

  pkgBadge: {
    backgroundColor: 'rgba(26,42,108,0.06)',
    borderRadius: 10, paddingVertical: 8, paddingHorizontal: 12, width: '100%',
  },
  pkgBadgeText: { fontSize: 11, fontWeight: '700', color: NAVY, textAlign: 'center' },

  // ── Right: Options ──
  optsCard:    { flex: 1.1, backgroundColor: '#fff', borderRadius: 24, ...shadow },
  optsContent: { padding: 20, gap: 16 },
  section:     { gap: 8 },
  secLbl:      { fontSize: 10, fontWeight: '700', color: MUTED, letterSpacing: 1, textTransform: 'uppercase' },

  // Package rows
  pkgRow: {
    flexDirection: 'row', alignItems: 'center',
    paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10,
    borderWidth: 1.5, borderColor: T.border, gap: 8,
  },
  pkgRowActive: { backgroundColor: NAVY, borderColor: NAVY },
  pkgLabel:     { fontSize: 13, fontWeight: '900', color: NAVY },
  pkgLabelActive: { color: GOLD },
  pkgDesc:      { fontSize: 10, color: MUTED, fontWeight: '600', marginTop: 1 },
  pkgDescActive:{ color: 'rgba(255,255,255,0.7)' },
  pkgPrice:     { fontSize: 16, fontWeight: '900', color: NAVY, minWidth: 40, textAlign: 'right' },
  pkgPriceActive: { color: GOLD },

  // Color toggle
  togRow:          { flexDirection: 'row', gap: 8 },
  togBtn:          { flex: 1, paddingVertical: 10, borderRadius: 8, borderWidth: 1.5, borderColor: T.border, alignItems: 'center' },
  togBtnActive:    { backgroundColor: NAVY, borderColor: NAVY },
  togBtnText:      { fontSize: 13, fontWeight: '700', color: MUTED },
  togBtnTextActive:{ color: '#fff' },

  // Price
  priceBox: {
    backgroundColor: 'rgba(240,180,41,0.08)',
    borderRadius: 12, borderWidth: 1, borderColor: 'rgba(240,180,41,0.25)',
    paddingVertical: 14, paddingHorizontal: 18,
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  priceLbl: { fontSize: 13, color: MUTED, fontWeight: '600' },
  priceVal: { fontSize: 26, fontWeight: '900', color: GOLD },

  // Actions
  actions:       { flexDirection: 'row', gap: 10 },
  cancelBtn:     { flex: 1, paddingVertical: 13, borderRadius: 12, borderWidth: 2, borderColor: T.border, alignItems: 'center' },
  cancelBtnText: { fontSize: 14, fontWeight: '700', color: MUTED },
  contBtn:       { flex: 2, backgroundColor: NAVY, borderRadius: 12, paddingVertical: 13, alignItems: 'center', ...shadow },
  contBtnText:   { color: GOLD, fontSize: 14, fontWeight: '900' },
});
