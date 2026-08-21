import React, { useState, useRef, useEffect } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, SafeAreaView,
  ActivityIndicator, Alert, Animated, Image, PanResponder, Easing,
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import { RootStackParamList, AppState } from '../types';
import { UsbScanner } from '../../modules/usb-scanner';
import { UsbPrinter } from '../../modules/usb-printer';
import { T, shadow, common } from '../theme';
import HexBackground from '../components/HexBackground';
import { getPrinterConfig } from '../services/printerConfig';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'Photocopy'>;
  appState: AppState;
  updateAppState: (updates: Partial<AppState>) => void;
};

type Mode = 'choose' | 'plain' | 'id';
type ScanState = 'idle' | 'scanning' | 'done' | 'adjust' | 'error';
type IdStep = 'front' | 'back' | 'layout';
type IdLayout = 'stacked' | 'sidebyside';
/** Fraction (0-1) of the full raw scan where the document's center sits. */
type CropFrac = { x: number; y: number };
const DEFAULT_CROP_FRAC: CropFrac = { x: 0.5, y: 0.28 };

type IdSizeKey = 'card' | 'passport';
const ID_SIZES: Record<IdSizeKey, { w: number; h: number; label: string; desc: string }> = {
  card:     { w: 85.6, h: 53.98, label: 'Standard ID', desc: 'CR80 card size' },
  passport: { w: 125,  h: 88,    label: 'Passport',    desc: 'Bio-data page size' },
};

const HOW_STEPS = [
  { n: '1', gold: false, title: 'Place your document',  desc: 'Face-down on the scanner glass, close the lid.' },
  { n: '2', gold: false, title: 'Tap Start Scan',       desc: 'The scanner will digitize your document.' },
  { n: '3', gold: true,  title: 'Set Print Options',    desc: 'Choose copies, orientation and paper size.' },
  { n: '4', gold: true,  title: 'Pay & Print',          desc: 'Insert payment and collect your photocopy.' },
];

// ── Real-size ID windowing ──────────────────────────────────────────────────
// The scanner always captures the full A4 platen (see usb-scanner native
// module) at a known, fixed physical size (210 x 297mm), so a raw scan is
// mostly blank glass with the card somewhere on it. Printing that whole page
// shrunk into half a sheet is what made the card print smaller than actual
// size — and auto-guessing where on the glass the card landed (even with a
// generous tolerance window) still cut cards off, because real placement
// error can be much bigger than any fixed guess. So the crop center is now
// whatever the user drags into place on the CropAdjuster screen (frontCenter
// / backCenter below), not a hardcoded assumption — the window size still
// adds a comfortable safety margin around that chosen point.
//
// Rather than pixel-cropping the source image natively (fragile — EXIF
// orientation / decoder quirks can silently produce a blank render, which
// is what caused the earlier all-white output), we keep the untouched raw
// scan (already proven to render correctly) and render it in the print HTML
// at its true 210x297mm physical size, positioned inside a smaller
// `overflow: hidden` window. Pure CSS, same source image, no native image
// manipulation — nothing to go blank.
const A4_W_MM        = 210;
const A4_H_MM        = 297;
const PAGE_MARGIN_MM = 6;
const GAP_MM         = 8;

// ── ID composite PDF builder ────────────────────────────────────────────────
function buildIdPrintHtml(
  frontDataUri: string, backDataUri: string, layout: IdLayout,
  frontCenter: CropFrac, backCenter: CropFrac,
  cardW: number, cardH: number,
): string {
  const isRow = layout === 'sidebyside';
  const usableW = A4_W_MM - PAGE_MARGIN_MM * 2;
  const usableH = A4_H_MM - PAGE_MARGIN_MM * 2;

  // Side-by-side is width-constrained — two document-widths barely fit
  // across one sheet at all (a Passport-size document doesn't fit this way
  // at all — the caller keeps that layout unavailable in that case) — so
  // its window stays close to the document's own width, while height (a
  // single row) has plenty of room. Top & Bottom is the opposite: width is
  // basically free (one column), height is what's split into two rows.
  // Each layout gets its generous safety margin in whichever axis it can
  // actually afford, tight in the one it can't.
  const maxW = isRow ? Math.floor((usableW - GAP_MM) / 2) : usableW - 10;
  const maxH = isRow ? usableH - 10 : Math.floor((usableH - GAP_MM) / 2);
  const windowW = Math.min(isRow ? cardW + 10 : cardW + 60, maxW);
  const windowH = Math.min(isRow ? cardH + 60 : cardH + 10, maxH);

  const offsetFor = (c: CropFrac) => ({
    left: -(c.x * A4_W_MM - windowW / 2),
    top:  -(c.y * A4_H_MM - windowH / 2),
  });
  const f = offsetFor(frontCenter);
  const b = offsetFor(backCenter);

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  @page { size: A4 portrait; margin: ${PAGE_MARGIN_MM}mm; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: sans-serif; }
  .sheet {
    display: flex;
    flex-direction: ${isRow ? 'row' : 'column'};
    align-items: center;
    justify-content: center;
    gap: ${GAP_MM}mm;
    width: 100%;
    height: 100%;
  }
  .half {
    width: ${windowW}mm;
    height: ${windowH}mm;
    overflow: hidden;
    position: relative;
  }
  .half img {
    position: absolute;
    width: ${A4_W_MM}mm;
    height: ${A4_H_MM}mm;
  }
</style>
</head>
<body>
<div class="sheet">
  <div class="half"><img src="${frontDataUri}" style="left:${f.left}mm; top:${f.top}mm;"></div>
  <div class="half"><img src="${backDataUri}" style="left:${b.left}mm; top:${b.top}mm;"></div>
</div>
</body>
</html>`;
}

// ── Crop adjuster — drag the box onto the card, touch-based ────────────────
const ADJ_PREVIEW_W = 260;
const ADJ_PREVIEW_H = Math.round(ADJ_PREVIEW_W * A4_H_MM / A4_W_MM);
// The box is drawn bigger than the document's exact size — easier to see,
// easier to grab with a finger, and more forgiving to line up (it doesn't
// need to hug the edges exactly, just get the document inside it).
const ADJ_BOX_BUFFER_MM = 40;

function clamp(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

function CropAdjuster({
  dataUri, initial, sideLabel, cardW, cardH, onConfirm, onRescan,
}: {
  dataUri: string;
  initial: CropFrac;
  sideLabel: string;
  cardW: number;
  cardH: number;
  onConfirm: (frac: CropFrac) => void;
  onRescan: () => void;
}) {
  const boxW = ADJ_PREVIEW_W * ((cardW + ADJ_BOX_BUFFER_MM) / A4_W_MM);
  const boxH = ADJ_PREVIEW_H * ((cardH + ADJ_BOX_BUFFER_MM) / A4_H_MM);
  const baseLeft = initial.x * ADJ_PREVIEW_W - boxW / 2;
  const baseTop  = initial.y * ADJ_PREVIEW_H - boxH / 2;

  // Standard RN drag pattern: an Animated.ValueXY tracks the *delta* from
  // the box's base position via translateX/Y, offset-reset on each new
  // gesture. A listener mirrors the live value into a plain ref so we can
  // read/clamp it synchronously (Animated values aren't readable directly).
  const pan = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const posRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const id = pan.addListener(v => { posRef.current = v; });
    return () => pan.removeListener(id);
  }, [pan]);

  // "Ghost hand" demo — a looping hint showing a drag gesture until the
  // user actually touches the box themselves, so it's obvious it's
  // draggable instead of looking like a static label.
  const [hasTouched, setHasTouched] = useState(false);
  const demoAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (hasTouched) return;
    let cancelled = false;
    const loop = () => {
      demoAnim.setValue(0);
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(demoAnim, { toValue: 1, duration: 550, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.delay(300),
        Animated.timing(demoAnim, { toValue: 0, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
        Animated.delay(700),
      ]).start(({ finished }) => { if (finished && !cancelled) loop(); });
    };
    loop();
    return () => { cancelled = true; };
  }, [hasTouched]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        setHasTouched(true);
        demoAnim.stopAnimation();
        demoAnim.setValue(0);
        pan.setOffset({ x: posRef.current.x, y: posRef.current.y });
        pan.setValue({ x: 0, y: 0 });
      },
      onPanResponderMove: Animated.event([null, { dx: pan.x, dy: pan.y }], { useNativeDriver: false }),
      onPanResponderRelease: () => {
        pan.flattenOffset();
        const clampedX = clamp(baseLeft + posRef.current.x, 0, ADJ_PREVIEW_W - boxW) - baseLeft;
        const clampedY = clamp(baseTop + posRef.current.y, 0, ADJ_PREVIEW_H - boxH) - baseTop;
        pan.setValue({ x: clampedX, y: clampedY });
      },
    })
  ).current;

  const demoTranslateX = demoAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 12] });
  const demoTranslateY = demoAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 8] });
  const handTranslateX = demoAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 30] });
  const handTranslateY = demoAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 20] });
  const handOpacity     = demoAnim.interpolate({ inputRange: [0, 0.15, 0.85, 1], outputRange: [0, 1, 1, 0] });

  const handleConfirm = () => {
    const left = clamp(baseLeft + posRef.current.x, 0, ADJ_PREVIEW_W - boxW);
    const top  = clamp(baseTop  + posRef.current.y, 0, ADJ_PREVIEW_H - boxH);
    onConfirm({ x: (left + boxW / 2) / ADJ_PREVIEW_W, y: (top + boxH / 2) / ADJ_PREVIEW_H });
  };

  return (
    <View style={adjStyles.wrap}>
      <Text style={styles.pcInstr}>Line up the box with your {sideLabel}</Text>
      <View style={[adjStyles.preview, { width: ADJ_PREVIEW_W, height: ADJ_PREVIEW_H }]}>
        <Image
          source={{ uri: dataUri }}
          style={{ width: ADJ_PREVIEW_W, height: ADJ_PREVIEW_H }}
          resizeMode="contain"
        />
        <Animated.View
          {...panResponder.panHandlers}
          style={[
            adjStyles.box,
            {
              width: boxW, height: boxH, left: baseLeft, top: baseTop,
              transform: [
                ...pan.getTranslateTransform(),
                { translateX: hasTouched ? 0 : demoTranslateX },
                { translateY: hasTouched ? 0 : demoTranslateY },
              ],
            },
          ]}
        >
          <Text style={adjStyles.boxHandle}>✥</Text>
        </Animated.View>
        {!hasTouched && (
          <Animated.Text
            style={[
              adjStyles.demoHand,
              {
                left: baseLeft + boxW / 2 - 14,
                top: baseTop + boxH / 2 - 14,
                opacity: handOpacity,
                transform: [{ translateX: handTranslateX }, { translateY: handTranslateY }],
              },
            ]}
          >
            👆
          </Animated.Text>
        )}
      </View>
      <Text style={styles.pcSub}>Drag the gold box so it sits exactly over your document</Text>
      <TouchableOpacity style={styles.scanBtn} activeOpacity={0.85} onPress={handleConfirm}>
        <Text style={styles.scanBtnText}>✓ Looks Good →</Text>
      </TouchableOpacity>
      <TouchableOpacity style={adjStyles.rescanBtn} onPress={onRescan}>
        <Text style={adjStyles.rescanBtnText}>↺ Rescan this side</Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Scanner placement guide — live illustration + reminder animation ───────
// Shows a miniature scanner bed with the ID card repeatedly dropping into
// place at the TOP, centered — a good starting point that keeps the card
// well within the CropAdjuster's preview, which is what actually decides
// the crop now — plus a pulsing highlight on that zone as a standing
// reminder, and a front/back flip on the card icon so the same illustration
// also tells you which side goes down.
function ScannerPlacementGuide({ step }: { step: 'front' | 'back' }) {
  const dropAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(0)).current;
  const flipAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    let cancelled = false;
    const runDrop = () => {
      dropAnim.setValue(0);
      Animated.sequence([
        Animated.delay(350),
        Animated.timing(dropAnim, { toValue: 1, duration: 550, useNativeDriver: true }),
        Animated.delay(1300),
        Animated.timing(dropAnim, { toValue: 0, duration: 300, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished && !cancelled) runDrop();
      });
    };
    runDrop();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0, duration: 700, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  useEffect(() => {
    Animated.spring(flipAnim, {
      toValue: step === 'back' ? 1 : 0,
      friction: 8,
      tension: 10,
      useNativeDriver: true,
    }).start();
  }, [step]);

  const dropTranslateY = dropAnim.interpolate({ inputRange: [0, 1], outputRange: [-64, 0] });
  const dropOpacity    = dropAnim.interpolate({ inputRange: [0, 0.12, 1], outputRange: [0, 1, 1] });
  const flipRotate     = flipAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  const zoneOpacity    = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const zoneScale      = pulseAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.05] });

  return (
    <View style={guideStyles.wrap}>
      <Text style={guideStyles.topArrow}>▼ TOP OF SCANNER ▼</Text>
      <View style={guideStyles.bed}>
        <Animated.View
          style={[guideStyles.zone, { opacity: zoneOpacity, transform: [{ scale: zoneScale }] }]}
        />
        <Animated.View
          style={[
            guideStyles.cardIcon,
            { opacity: dropOpacity, transform: [{ translateY: dropTranslateY }, { perspective: 600 }, { rotateY: flipRotate }] },
          ]}
        >
          <Text style={guideStyles.cardEmoji}>🪪</Text>
        </Animated.View>
      </View>
      <Text style={guideStyles.caption}>
        Place the <Text style={guideStyles.captionSide}>{step === 'front' ? 'FRONT' : 'BACK'}</Text> at the{' '}
        <Text style={guideStyles.captionEm}>very TOP</Text>, centered left-to-right
      </Text>
    </View>
  );
}

export default function PhotocopyScreen({ navigation, appState, updateAppState }: Props) {
  const [mode, setMode] = useState<Mode>('choose');

  // ── Plain document scan state ──
  const [scanState, setScanState] = useState<ScanState>('idle');
  const [stage, setStage]         = useState('');
  const [progress, setProgress]   = useState(0);

  // ── ID scan state ──
  const [idStep, setIdStep]           = useState<IdStep>('front');
  const [idScanState, setIdScanState] = useState<ScanState>('idle');
  const [idStage, setIdStage]         = useState('');
  const [idProgress, setIdProgress]   = useState(0);
  // Cropped, actual-size-ready image data — captured as base64 immediately
  // after each scan finishes (before the next scan can overwrite the
  // scanner's shared output file), which is also what stops the front/back
  // "both come out the same side" bug.
  const [frontBase64, setFrontBase64] = useState<string | null>(null);
  const [backBase64, setBackBase64]   = useState<string | null>(null);
  // Where the user dragged the crop box to, per side — set once they confirm
  // on the CropAdjuster screen. This is what actually decides the print
  // crop now, instead of a guessed offset.
  const [frontCropFrac, setFrontCropFrac] = useState<CropFrac | null>(null);
  const [backCropFrac, setBackCropFrac]   = useState<CropFrac | null>(null);
  const [idSize, setIdSize]           = useState<IdSizeKey>('card');
  const [idLayout, setIdLayout]       = useState<IdLayout>('stacked');
  const [building, setBuilding]       = useState(false);

  // Live PDF preview for the layout picker — the exact file that will be
  // printed, rendered to an image the same way PrintOptions previews PDFs.
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewImgUri, setPreviewImgUri]   = useState<string | null>(null);
  const [builtPdfUri, setBuiltPdfUri]       = useState<string | null>(null);

  // Floating scanner icon animation
  const floatAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, { toValue: -8, duration: 1500, useNativeDriver: true }),
        Animated.timing(floatAnim, { toValue: 0,  duration: 1500, useNativeDriver: true }),
      ])
    ).start();
  }, []);

  const resetAll = () => {
    setMode('choose');
    setScanState('idle');
    setIdStep('front');
    setIdScanState('idle');
    setFrontBase64(null);
    setBackBase64(null);
    setFrontCropFrac(null);
    setBackCropFrac(null);
    setIdSize('card');
    setIdLayout('stacked');
    setPreviewImgUri(null);
    if (builtPdfUri) FileSystem.deleteAsync(builtPdfUri, { idempotent: true }).catch(() => {});
    setBuiltPdfUri(null);
  };

  // ── Plain document scan ──
  const startScan = async () => {
    setScanState('scanning');
    setProgress(0);
    try {
      const printerConfig = await getPrinterConfig();
      if (!printerConfig) {
        setScanState('error');
        Alert.alert('No Scanner Configured', 'Ask an admin to set up the printer/scanner in Admin → Printer.');
        return;
      }

      setStage('Connecting to scanner...');
      setProgress(10);

      const progressTimer = setInterval(() => {
        setProgress(p => {
          if (p >= 90) { clearInterval(progressTimer); return 90; }
          return p + 2;
        });
      }, 1500);

      setStage('Scanning document...');
      const filePath = await UsbScanner.scanViaNetwork(printerConfig.host, 'color');

      clearInterval(progressTimer);
      setStage('Scan complete!');
      setProgress(100);
      setScanState('done');

      updateAppState({
        selectedFiles: [{
          name: `Scan_${Date.now()}.jpg`,
          uri:  filePath,
          size: 0,
          type: 'image/jpeg',
        }],
      });

      await new Promise(r => setTimeout(r, 600));
      navigation.navigate('PrintOptions');
    } catch (err: any) {
      setScanState('error');
      Alert.alert('Scan Failed', err?.message ?? 'Unknown error.', [
        { text: 'Try Again', onPress: () => setScanState('idle') },
        { text: 'Go Back',   onPress: () => navigation.goBack() },
      ]);
    }
  };

  // ── ID front/back scan ──
  const startIdScan = async () => {
    setIdScanState('scanning');
    setIdProgress(0);
    try {
      const printerConfig = await getPrinterConfig();
      if (!printerConfig) {
        setIdScanState('error');
        Alert.alert('No Scanner Configured', 'Ask an admin to set up the printer/scanner in Admin → Printer.');
        return;
      }

      setIdStage(idStep === 'front' ? 'Scanning front side...' : 'Scanning back side...');
      setIdProgress(10);

      const progressTimer = setInterval(() => {
        setIdProgress(p => {
          if (p >= 85) { clearInterval(progressTimer); return 85; }
          return p + 2;
        });
      }, 1500);

      const filePath = await UsbScanner.scanViaNetwork(printerConfig.host, 'color');

      clearInterval(progressTimer);
      setIdProgress(92);
      setIdStage('Processing scan...');

      // Read into base64 right now, before the scanner's next call (which
      // reuses the same output file) can overwrite this one — this is what
      // keeps front and back from ever colliding.
      const base64 = await FileSystem.readAsStringAsync(filePath, { encoding: FileSystem.EncodingType.Base64 });
      FileSystem.deleteAsync(filePath, { idempotent: true }).catch(() => {});

      setIdProgress(100);
      setIdScanState('done');

      if (idStep === 'front') {
        setFrontBase64(base64);
      } else {
        setBackBase64(base64);
      }

      await new Promise(r => setTimeout(r, 500));
      // Hand off to the crop adjuster instead of guessing where the card
      // landed — idStep only advances once the user confirms its position.
      setIdScanState('adjust');
    } catch (err: any) {
      setIdScanState('error');
      Alert.alert('Scan Failed', err?.message ?? 'Unknown error.', [
        { text: 'Try Again', onPress: () => setIdScanState('idle') },
        { text: 'Go Back',   onPress: () => navigation.goBack() },
      ]);
    }
  };

  const confirmCrop = (frac: CropFrac) => {
    if (idStep === 'front') {
      setFrontCropFrac(frac);
      setIdStep('back');
      setIdScanState('idle');
    } else if (idStep === 'back') {
      setBackCropFrac(frac);
      setIdStep('layout');
    }
  };

  const rescanSide = () => {
    if (idStep === 'front') setFrontBase64(null);
    else setBackBase64(null);
    setIdScanState('idle');
  };

  // ── Build (and rebuild on layout change) the real print PDF + preview ──
  useEffect(() => {
    if (mode !== 'id' || idStep !== 'layout' || !frontBase64 || !backBase64) return;
    let cancelled = false;

    (async () => {
      setPreviewLoading(true);
      try {
        const html = buildIdPrintHtml(
          `data:image/jpeg;base64,${frontBase64}`,
          `data:image/jpeg;base64,${backBase64}`,
          idLayout,
          frontCropFrac ?? DEFAULT_CROP_FRAC,
          backCropFrac ?? DEFAULT_CROP_FRAC,
          ID_SIZES[idSize].w,
          ID_SIZES[idSize].h,
        );
        const { uri } = await Print.printToFileAsync({ html });
        const imgUri = await UsbPrinter.renderPageToImage(uri, 0);
        if (cancelled) {
          FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
          return;
        }
        setBuiltPdfUri(prev => {
          if (prev && prev !== uri) FileSystem.deleteAsync(prev, { idempotent: true }).catch(() => {});
          return uri;
        });
        setPreviewImgUri(imgUri);
      } catch (e: any) {
        if (!cancelled) Alert.alert('Preview Error', e?.message ?? 'Could not build print preview.');
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [mode, idStep, idLayout, idSize, frontBase64, backBase64, frontCropFrac, backCropFrac]);

  // ── Hand the already-built PDF off to Print Options ──
  const proceedWithLayout = async () => {
    if (!builtPdfUri || previewLoading) return;
    setBuilding(true);
    try {
      const info = await FileSystem.getInfoAsync(builtPdfUri);
      updateAppState({
        selectedFiles: [{
          name: `ID_Scan_${Date.now()}.pdf`,
          uri: builtPdfUri,
          size: info.exists ? info.size : 0,
          type: 'application/pdf',
        }],
      });
      navigation.navigate('PrintOptions');
    } catch (err: any) {
      Alert.alert('Could Not Prepare ID Copy', err?.message ?? 'Unknown error.');
    } finally {
      setBuilding(false);
    }
  };

  const isScanning   = scanState === 'scanning';
  const isIdScanning = idScanState === 'scanning';

  return (
    <SafeAreaView style={styles.screen}>
      <HexBackground />

      <TouchableOpacity
        style={common.backBtn}
        onPress={() => (mode === 'choose' ? navigation.goBack() : resetAll())}
        disabled={isScanning || isIdScanning || building}
      >
        <Text style={common.backBtnText}>← Back</Text>
      </TouchableOpacity>

      <View style={styles.main}>
        <Text style={styles.title}>Photocopy</Text>

        {/* ── Document type chooser ── */}
        {mode === 'choose' && (
          <View style={styles.chooseWrap}>
            <Text style={styles.chooseSub}>What would you like to scan?</Text>
            <View style={styles.chooseRow}>
              <TouchableOpacity style={styles.chooseCard} activeOpacity={0.85} onPress={() => setMode('plain')}>
                <Text style={styles.chooseIcon}>📄</Text>
                <Text style={styles.chooseTitle}>Plain Document</Text>
                <Text style={styles.chooseDesc}>One scan — letters, forms, reports, and other single-page or multi-page documents.</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.chooseCard}
                activeOpacity={0.85}
                onPress={() => { resetAll(); setMode('id'); }}
              >
                <Text style={styles.chooseIcon}>🪪</Text>
                <Text style={styles.chooseTitle}>ID Card (Front &amp; Back)</Text>
                <Text style={styles.chooseDesc}>Two scans — we'll guide you through the front, then the back, and arrange them on one sheet.</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        {/* ── Plain document flow (original UI) ── */}
        {mode === 'plain' && (
          <View style={styles.body}>
            <View style={styles.pcCard}>
              {scanState === 'idle' && (
                <>
                  <Animated.Text style={[styles.scannerIcon, { transform: [{ translateY: floatAnim }] }]}>
                    🖨️
                  </Animated.Text>
                  <Text style={styles.pcInstr}>Place document on scanner glass</Text>
                  <Text style={styles.pcSub}>
                    Position your document face-down and close the lid
                  </Text>
                  <TouchableOpacity style={styles.scanBtn} onPress={startScan} activeOpacity={0.85}>
                    <Text style={styles.scanBtnText}>Start Scan → Continue</Text>
                  </TouchableOpacity>
                </>
              )}

              {isScanning && (
                <>
                  <ActivityIndicator size="large" color={T.navy} style={{ marginBottom: 12 }} />
                  <Text style={styles.progressStage}>{stage}</Text>
                  <View style={styles.progressBg}>
                    <View style={[styles.progressFill, { width: `${progress}%` as any }]} />
                  </View>
                  <Text style={styles.progressPct}>{progress}%</Text>
                  <Text style={styles.progressHint}>Do not lift the document or move the printer.</Text>
                </>
              )}

              {scanState === 'done' && (
                <>
                  <Text style={styles.doneIcon}>✅</Text>
                  <Text style={styles.doneTxt}>Scan Complete!</Text>
                  <Text style={styles.doneHint}>Opening print options…</Text>
                  <ActivityIndicator color={T.success} style={{ marginTop: 12 }} />
                </>
              )}
            </View>

            <View style={[styles.pcCard, styles.howCard]}>
              <Text style={styles.howTitle}>How It Works</Text>
              {HOW_STEPS.map(step => (
                <View key={step.n} style={styles.howStep}>
                  <View style={[styles.hsNum, step.gold && styles.hsNumGold]}>
                    <Text style={[styles.hsNumTxt, step.gold && styles.hsNumTxtGold]}>{step.n}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.hsTitle}>{step.title}</Text>
                    <Text style={styles.hsDesc}>{step.desc}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* ── ID card front/back flow ── */}
        {mode === 'id' && idStep !== 'layout' && (
          <View style={styles.body}>
            <View style={styles.pcCard}>
              {idScanState === 'idle' && (
                <>
                  {idStep === 'front' && (
                    <View style={styles.sizeRow}>
                      {(Object.keys(ID_SIZES) as IdSizeKey[]).map(key => (
                        <TouchableOpacity
                          key={key}
                          style={[styles.sizeBtn, idSize === key && styles.sizeBtnActive]}
                          onPress={() => {
                            setIdSize(key);
                            // Side by side can't physically fit two Passport-width
                            // pages on one A4 sheet — fall back to Top & Bottom.
                            if (key === 'passport') setIdLayout('stacked');
                          }}
                        >
                          <Text style={[styles.sizeBtnText, idSize === key && styles.sizeBtnTextActive]}>
                            {ID_SIZES[key].label}
                          </Text>
                          <Text style={[styles.sizeBtnDesc, idSize === key && styles.sizeBtnDescActive]}>
                            {ID_SIZES[key].desc}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                  <ScannerPlacementGuide step={idStep} />
                  <Text style={styles.pcInstr}>
                    {idStep === 'front' ? 'Place the FRONT of your ID face-down' : 'Flip the ID over — place the BACK face-down'}
                  </Text>
                  <Text style={styles.pcSub}>
                    Align the top edge of the card with the top edge of the glass, then close the lid
                  </Text>
                  <TouchableOpacity style={styles.scanBtn} onPress={startIdScan} activeOpacity={0.85}>
                    <Text style={styles.scanBtnText}>
                      {idStep === 'front' ? 'Scan Front →' : 'Scan Back →'}
                    </Text>
                  </TouchableOpacity>
                </>
              )}

              {isIdScanning && (
                <>
                  <ActivityIndicator size="large" color={T.navy} style={{ marginBottom: 12 }} />
                  <Text style={styles.progressStage}>{idStage}</Text>
                  <View style={styles.progressBg}>
                    <View style={[styles.progressFill, { width: `${idProgress}%` as any }]} />
                  </View>
                  <Text style={styles.progressPct}>{idProgress}%</Text>
                  <Text style={styles.progressHint}>Do not lift the ID or move the printer.</Text>
                </>
              )}

              {idScanState === 'done' && (
                <>
                  <Text style={styles.doneIcon}>✅</Text>
                  <Text style={styles.doneTxt}>
                    {idStep === 'front' ? 'Front Captured!' : 'Back Captured!'}
                  </Text>
                  <Text style={styles.doneHint}>Now let's fine-tune its position…</Text>
                  <ActivityIndicator color={T.success} style={{ marginTop: 12 }} />
                </>
              )}

              {idScanState === 'adjust' && (idStep === 'front' ? frontBase64 : backBase64) && (
                <CropAdjuster
                  dataUri={`data:image/jpeg;base64,${idStep === 'front' ? frontBase64 : backBase64}`}
                  initial={DEFAULT_CROP_FRAC}
                  sideLabel={idStep === 'front' ? 'FRONT' : 'BACK'}
                  cardW={ID_SIZES[idSize].w}
                  cardH={ID_SIZES[idSize].h}
                  onConfirm={confirmCrop}
                  onRescan={rescanSide}
                />
              )}
            </View>

            <View style={[styles.pcCard, styles.howCard]}>
              <Text style={styles.howTitle}>Scanning Your ID</Text>
              <View style={styles.idStepRow}>
                <View style={styles.idStepItem}>
                  <View style={[styles.idDot, (idStep === 'front' || idStep === 'back' || idStep === 'layout') && styles.idDotDone]}>
                    <Text style={styles.idDotTxt}>{frontBase64 ? '✓' : '1'}</Text>
                  </View>
                  <Text style={[styles.idDotLabel, idStep === 'front' && styles.idDotLabelActive]}>Front</Text>
                </View>
                <View style={styles.idStepLine} />
                <View style={styles.idStepItem}>
                  <View style={[styles.idDot, backBase64 && styles.idDotDone]}>
                    <Text style={styles.idDotTxt}>{backBase64 ? '✓' : '2'}</Text>
                  </View>
                  <Text style={[styles.idDotLabel, idStep === 'back' && styles.idDotLabelActive]}>Back</Text>
                </View>
                <View style={styles.idStepLine} />
                <View style={styles.idStepItem}>
                  <View style={styles.idDot}>
                    <Text style={styles.idDotTxt}>3</Text>
                  </View>
                  <Text style={styles.idDotLabel}>Arrange</Text>
                </View>
              </View>

              {HOW_STEPS.slice(2).map(step => (
                <View key={step.n} style={styles.howStep}>
                  <View style={[styles.hsNum, step.gold && styles.hsNumGold]}>
                    <Text style={[styles.hsNumTxt, step.gold && styles.hsNumTxtGold]}>{step.n}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.hsTitle}>{step.title}</Text>
                    <Text style={styles.hsDesc}>{step.desc}</Text>
                  </View>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* ── ID layout picker ── */}
        {mode === 'id' && idStep === 'layout' && frontBase64 && backBase64 && (
          <View style={styles.body}>
            <View style={[styles.pcCard, { justifyContent: 'flex-start' }]}>
              <Text style={styles.pcInstr}>Both sides captured!</Text>
              <Text style={styles.pcSub}>Choose how to arrange them on the printed sheet</Text>

              <View style={styles.layoutRow}>
                <TouchableOpacity
                  style={[styles.layoutCard, idLayout === 'stacked' && styles.layoutCardActive]}
                  activeOpacity={0.85}
                  onPress={() => setIdLayout('stacked')}
                >
                  <View style={styles.layoutPreviewStack}>
                    <Image source={{ uri: `data:image/jpeg;base64,${frontBase64}` }} style={styles.layoutThumbWide} resizeMode="contain" />
                    <Image source={{ uri: `data:image/jpeg;base64,${backBase64}` }}  style={styles.layoutThumbWide} resizeMode="contain" />
                  </View>
                  <Text style={[styles.layoutLabel, idLayout === 'stacked' && styles.layoutLabelActive]}>Top &amp; Bottom</Text>
                </TouchableOpacity>

                {idSize === 'card' && (
                  <TouchableOpacity
                    style={[styles.layoutCard, idLayout === 'sidebyside' && styles.layoutCardActive]}
                    activeOpacity={0.85}
                    onPress={() => setIdLayout('sidebyside')}
                  >
                    <View style={styles.layoutPreviewRow}>
                      <Image source={{ uri: `data:image/jpeg;base64,${frontBase64}` }} style={styles.layoutThumbNarrow} resizeMode="contain" />
                      <Image source={{ uri: `data:image/jpeg;base64,${backBase64}` }}  style={styles.layoutThumbNarrow} resizeMode="contain" />
                    </View>
                    <Text style={[styles.layoutLabel, idLayout === 'sidebyside' && styles.layoutLabelActive]}>Side by Side</Text>
                  </TouchableOpacity>
                )}
              </View>
              {idSize === 'passport' && (
                <Text style={[styles.hsDesc, { textAlign: 'center' }]}>
                  Side by Side isn't available for Passport size — two wouldn't fit across one A4 sheet.
                </Text>
              )}

              <TouchableOpacity
                style={[styles.scanBtn, (building || previewLoading || !builtPdfUri) && { opacity: 0.6 }]}
                onPress={proceedWithLayout}
                activeOpacity={0.85}
                disabled={building || previewLoading || !builtPdfUri}
              >
                {building ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.scanBtnText}>Continue to Print Options →</Text>
                )}
              </TouchableOpacity>
            </View>

            <View style={[styles.pcCard, styles.howCard, { alignItems: 'center' }]}>
              <Text style={styles.howTitle}>Print Preview</Text>
              <View style={styles.pdfPreviewBox}>
                {previewLoading || !previewImgUri ? (
                  <View style={styles.pdfPreviewLoading}>
                    <ActivityIndicator color={T.navy} />
                    <Text style={styles.hsDesc}>Building preview…</Text>
                  </View>
                ) : (
                  <Image source={{ uri: previewImgUri }} style={styles.pdfPreviewImg} resizeMode="contain" />
                )}
              </View>
              <Text style={[styles.hsDesc, { textAlign: 'center' }]}>
                This is exactly what will print — both sides at true scan scale.
              </Text>
            </View>
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: T.bg },

  main: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 80,
    paddingBottom: 80,
    paddingTop: 52,
    gap: 18,
  },

  title: { fontSize: 26, fontWeight: '800', color: T.navy, alignSelf: 'flex-start' },

  // ── Chooser ──
  chooseWrap: { width: '100%', maxWidth: 960, alignItems: 'center', gap: 20 },
  chooseSub: { fontSize: 14, color: T.muted, fontWeight: '600' },
  chooseRow: { flexDirection: 'row', gap: 18, width: '100%' },
  chooseCard: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 28,
    alignItems: 'center',
    gap: 10,
    ...shadow,
  },
  chooseIcon: { fontSize: 48 },
  chooseTitle: { fontSize: 17, fontWeight: '800', color: T.navy, textAlign: 'center' },
  chooseDesc: { fontSize: 12, color: T.muted, textAlign: 'center', lineHeight: 18 },

  body: {
    flexDirection: 'row',
    gap: 16,
    width: '100%',
    maxWidth: 960,
  },

  // ── Shared card ──
  pcCard: {
    flex: 1,
    backgroundColor: T.card,
    borderRadius: 24,
    padding: 28,
    paddingHorizontal: 32,
    alignItems: 'center',
    gap: 14,
    ...shadow,
  },

  // ── Left: scanner ──
  scannerIcon: {
    fontSize: 58,
  },
  pcInstr: {
    fontSize: 17,
    fontWeight: '700',
    color: T.navy,
    textAlign: 'center',
  },
  pcSub: {
    fontSize: 12,
    color: T.muted,
    textAlign: 'center',
  },
  scanBtn: {
    width: '100%',
    backgroundColor: T.navy,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  scanBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },

  // ── ID document size picker ──
  sizeRow: { flexDirection: 'row', gap: 8, width: '100%' },
  sizeBtn: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: T.border,
    paddingVertical: 8,
    alignItems: 'center',
  },
  sizeBtnActive: { backgroundColor: T.navy, borderColor: T.navy },
  sizeBtnText: { fontSize: 12, fontWeight: '700', color: T.navy },
  sizeBtnTextActive: { color: '#fff' },
  sizeBtnDesc: { fontSize: 9, color: T.muted, marginTop: 1 },
  sizeBtnDescActive: { color: 'rgba(255,255,255,0.75)' },

  // Scanning progress
  progressStage: { fontSize: 15, color: T.navy, fontWeight: '600' },
  progressBg: {
    width: '100%',
    height: 8,
    backgroundColor: 'rgba(26,42,108,0.1)',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 4, backgroundColor: T.navy },
  progressPct:  { fontSize: 13, color: T.muted },
  progressHint: { fontSize: 12, color: T.muted, textAlign: 'center' },

  // Done state
  doneIcon: { fontSize: 52 },
  doneTxt:  { fontSize: 20, fontWeight: '800', color: '#16a34a' },
  doneHint: { fontSize: 13, color: T.muted },

  // ── Right: How It Works ──
  howCard: { alignItems: 'flex-start', gap: 18 },
  howTitle: { fontSize: 16, fontWeight: '800', color: T.navy },

  howStep: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, width: '100%' },

  hsNum: {
    width: 32, height: 32, borderRadius: 16,
    backgroundColor: T.navy,
    alignItems: 'center', justifyContent: 'center',
    flexShrink: 0,
  },
  hsNumGold:    { backgroundColor: T.gold },
  hsNumTxt:     { fontSize: 14, fontWeight: '800', color: '#fff' },
  hsNumTxtGold: { color: '#1a2040' },
  hsTitle: { fontSize: 14, fontWeight: '700', color: T.navy },
  hsDesc:  { fontSize: 12, color: T.muted, marginTop: 2, lineHeight: 18 },

  // ── ID step tracker ──
  idStepRow: { flexDirection: 'row', alignItems: 'center', width: '100%', marginBottom: 4 },
  idStepItem: { alignItems: 'center', gap: 4 },
  idStepLine: { flex: 1, height: 2, backgroundColor: 'rgba(26,42,108,0.15)', marginHorizontal: 4 },
  idDot: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: 'rgba(26,42,108,0.15)',
    alignItems: 'center', justifyContent: 'center',
  },
  idDotDone: { backgroundColor: T.navy },
  idDotTxt: { fontSize: 12, fontWeight: '800', color: T.navy },
  idDotLabel: { fontSize: 10, color: T.muted, fontWeight: '700' },
  idDotLabelActive: { color: T.navy },

  // ── Layout picker ──
  layoutRow: { flexDirection: 'row', gap: 12, width: '100%' },
  layoutCard: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: T.border,
    padding: 10,
    alignItems: 'center',
    gap: 8,
  },
  layoutCardActive: { borderColor: T.navy, backgroundColor: 'rgba(26,42,108,0.05)' },
  layoutLabel: { fontSize: 12, fontWeight: '700', color: T.muted },
  layoutLabelActive: { color: T.navy },

  layoutPreviewStack: {
    width: '100%', height: 90, gap: 3,
    backgroundColor: '#f0f1f7', borderRadius: 8, padding: 4,
  },
  layoutThumbWide: { width: '100%', height: '48%', borderRadius: 3 },

  layoutPreviewRow: {
    width: '100%', height: 90, flexDirection: 'row', gap: 3,
    backgroundColor: '#f0f1f7', borderRadius: 8, padding: 4,
  },
  layoutThumbNarrow: { width: '48%', height: '100%', borderRadius: 3 },

  // ── Live PDF preview ──
  pdfPreviewBox: {
    width: '100%',
    aspectRatio: 0.707, // A4 portrait
    backgroundColor: '#fff',
    borderRadius: 8,
    overflow: 'hidden',
    elevation: 2,
    borderWidth: 1,
    borderColor: T.border,
  },
  pdfPreviewLoading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  pdfPreviewImg: { width: '100%', height: '100%' },
});

const guideStyles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 6 },
  topArrow: {
    fontSize: 11,
    fontWeight: '800',
    color: T.gold,
    letterSpacing: 1,
  },
  bed: {
    width: 132,
    height: 178,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: 'rgba(26,42,108,0.25)',
    backgroundColor: 'rgba(26,42,108,0.04)',
  },
  zone: {
    position: 'absolute',
    top: 10,
    left: 21,
    width: 90,
    height: 34,
    borderRadius: 5,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: T.gold,
    backgroundColor: 'rgba(240,180,41,0.12)',
  },
  cardIcon: {
    position: 'absolute',
    top: 10,
    left: 21,
    width: 90,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardEmoji: { fontSize: 24 },
  caption: {
    fontSize: 12,
    color: T.muted,
    textAlign: 'center',
    lineHeight: 17,
    maxWidth: 200,
  },
  captionSide: { fontWeight: '800', color: T.navy },
  captionEm: { fontWeight: '800', color: T.gold },
});

const adjStyles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 10, width: '100%' },
  preview: {
    position: 'relative',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: T.border,
    backgroundColor: '#000',
  },
  box: {
    position: 'absolute',
    borderWidth: 2.5,
    borderColor: T.gold,
    borderRadius: 4,
    backgroundColor: 'rgba(240,180,41,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxHandle: { fontSize: 16, color: '#fff', fontWeight: '800' },
  demoHand: { position: 'absolute', fontSize: 28 },
  rescanBtn: { paddingVertical: 4 },
  rescanBtnText: { fontSize: 12, color: T.muted, textDecorationLine: 'underline', textAlign: 'center' },
});
