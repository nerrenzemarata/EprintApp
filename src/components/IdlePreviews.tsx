/*
 * Static, non-interactive recreations of the real customer-flow screens,
 * used by HomeScreen's idle "how to use" loop. Every section of the real
 * screen is included, at the SAME scale (font sizes, padding, layout) as the
 * real screen's own StyleSheet — this is not a shrunk-down thumbnail, it's
 * meant to fill the screen exactly like the real thing does, just populated
 * with sample data since nothing here is wired to real state.
 *
 * Deliberately has no touchable elements: HomeScreen's idle overlay dismisses
 * on any tap via its own responder-capture handler, so nothing here should
 * intercept that.
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Rect, Path, Circle, Line } from 'react-native-svg';
import { T, shadow } from '../theme';

const NAVY = T.navy;
const GOLD = T.gold;
const MUTED = T.muted;

function QrIcon() {
  return (
    <Svg width={60} height={60} viewBox="0 0 60 60" fill="none">
      <Rect x="8" y="8" width="18" height="18" rx="2" fill="none" stroke={NAVY} strokeWidth="3"/>
      <Rect x="13" y="13" width="8" height="8" rx="1" fill={NAVY}/>
      <Rect x="34" y="8" width="18" height="18" rx="2" fill="none" stroke={NAVY} strokeWidth="3"/>
      <Rect x="39" y="13" width="8" height="8" rx="1" fill={NAVY}/>
      <Rect x="8" y="34" width="18" height="18" rx="2" fill="none" stroke={NAVY} strokeWidth="3"/>
      <Rect x="13" y="39" width="8" height="8" rx="1" fill={NAVY}/>
      <Rect x="34" y="34" width="5" height="5" rx="1" fill={NAVY}/>
      <Rect x="42" y="34" width="5" height="5" rx="1" fill={NAVY}/>
      <Rect x="34" y="42" width="5" height="5" rx="1" fill={NAVY}/>
      <Rect x="42" y="42" width="10" height="10" rx="1" fill={NAVY}/>
    </Svg>
  );
}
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
      <Path d="M30 8L30 52 M30 8L44 22L30 36L44 50 M30 52L16 38L30 24L16 10"
        stroke={NAVY} strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round"/>
    </Svg>
  );
}

// ── Slide 0: Home (same scale as HomeScreen's own StyleSheet) ────────────
export function HomeSlide() {
  return (
    <View style={hm.main}>
      <View style={hm.logoWrap}>
        <Text style={hm.logoText}>
          <Text style={hm.logoE}>E</Text>
          <Text style={hm.logoDash}>-</Text>
          <Text style={hm.logoPrint}>PRINT</Text>
        </Text>
        <Text style={hm.logoSub}>VENDO PRINTING</Text>
      </View>

      {/* Yellow border = this session's "tap here" demo highlight, matching
          the QR Code option highlighted below in the Choose File slide. */}
      <View style={[hm.homeBtn, hm.homeBtnActive]}>
        <View style={hm.hbIcon}>
          <Svg width={40} height={40} viewBox="0 0 46 46" fill="none">
            <Rect x="9" y="5" width="28" height="16" rx="2" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Path d="M9 25H7a4 4 0 0 0-4 4v8a2 2 0 0 0 2 2h36a2 2 0 0 0 2-2v-8a4 4 0 0 0-4-4H37" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Rect x="9" y="29" width="28" height="12" rx="2" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Circle cx="36" cy="27" r="1.5" fill={NAVY}/>
          </Svg>
        </View>
        <View style={hm.hbContent}>
          <Text style={hm.hbTitle}>START PRINT</Text>
          <Text style={hm.hbSub}>Browse files from your device</Text>
        </View>
      </View>

      <View style={hm.homeBtn}>
        <View style={hm.hbIcon}>
          <Svg width={40} height={40} viewBox="0 0 46 46" fill="none">
            <Rect x="3" y="16" width="40" height="14" rx="4" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Path d="M10 16v-5a2 2 0 0 1 2-2h22a2 2 0 0 1 2 2v5" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Path d="M10 30v5a2 2 0 0 0 2 2h22a2 2 0 0 0 2-2v-5" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Line x1="11" y1="23" x2="35" y2="23" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round"/>
            <Circle cx="38" cy="23" r="2" fill={NAVY}/>
          </Svg>
        </View>
        <View style={hm.hbContent}>
          <Text style={[hm.hbTitle, hm.hbTitlePhoto]}>Photocopy</Text>
          <Text style={hm.hbSub}>Scan and Print documents</Text>
        </View>
      </View>

      <View style={[hm.homeBtn, hm.homeBtnDisabled]}>
        <View style={hm.hbIcon}>
          <Svg width={40} height={40} viewBox="0 0 46 46" fill="none">
            <Rect x="4" y="14" width="38" height="26" rx="4" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Circle cx="23" cy="27" r="8" stroke={NAVY} strokeWidth="2.5"/>
            <Circle cx="23" cy="27" r="4" stroke={NAVY} strokeWidth="2"/>
            <Path d="M16 14v-3a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3" stroke={NAVY} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
            <Circle cx="36" cy="21" r="2" fill={NAVY}/>
          </Svg>
        </View>
        <View style={hm.hbContent}>
          <View style={hm.hbTitleRow}>
            <Text style={hm.hbTitle}>2×2 PHOTO</Text>
            <View style={hm.comingSoonBadge}>
              <Text style={hm.comingSoonBadgeText}>COMING SOON</Text>
            </View>
          </View>
          <Text style={hm.hbSub}>Passport &amp; ID photos</Text>
        </View>
      </View>

      <View style={[hm.tmplBtn, hm.homeBtnDisabled]}>
        <Text style={hm.tmplBtnIcon}>📋</Text>
        <Text style={hm.tmplBtnText}>My Templates — Coming Soon</Text>
      </View>

      <View style={hm.infoRow}>
        <View style={hm.infoCard}>
          <Text style={hm.infoIcon}>💵</Text>
          <View>
            <Text style={hm.infoTitle}>Affordable Pricing</Text>
            <Text style={hm.infoSub}>₱4 per Page</Text>
          </View>
        </View>
        <View style={hm.infoCard}>
          <Text style={hm.infoIcon}>⚡</Text>
          <View>
            <Text style={hm.infoTitle}>Quick Service</Text>
            <Text style={hm.infoSub}>Print in minutes</Text>
          </View>
        </View>
        <View style={hm.infoCard}>
          <Text style={hm.infoIcon}>🔒</Text>
          <View>
            <Text style={hm.infoTitle}>Secure</Text>
            <Text style={hm.infoSub}>Files auto-deleted</Text>
          </View>
        </View>
      </View>

      <View style={hm.acceptWrap}>
        <Text style={hm.acceptLbl}>We Accept:</Text>
        <View style={hm.acceptPills}>
          <View style={hm.pill}><Text style={hm.pillText}>💵 Cash</Text></View>
          <View style={[hm.pill, { opacity: 0.5 }]}><Text style={[hm.pillText, { color: '#1572E8' }]}>📱 GCash (Offline)</Text></View>
          <View style={hm.pill}><Text style={hm.pillText}>🪙 Coin</Text></View>
        </View>
      </View>
    </View>
  );
}

// Scaled down from the real HomeScreen's own values — the real screen never
// has to share space with the idle footer (dots + "tap to begin" hint)
// pinned below it, so using the exact same sizes here overflowed/crowded it.
const hm = StyleSheet.create({
  main: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 30, paddingVertical: 10, paddingBottom: 68, gap: 12 },
  logoWrap: { alignItems: 'center', marginBottom: 2 },
  logoText: { fontSize: 46, fontWeight: '900', lineHeight: 52 },
  logoE:     { color: '#4a5fa8' },
  logoDash:  { color: GOLD },
  logoPrint: { color: GOLD },
  logoSub: { fontSize: 12, fontWeight: '700', color: '#8a9bc8', letterSpacing: 5, textTransform: 'uppercase' },
  homeBtn: {
    width: '82%', maxWidth: 460, backgroundColor: T.card, borderRadius: 20,
    paddingVertical: 15, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', gap: 15,
    borderWidth: 2, borderColor: 'transparent', ...shadow,
  },
  homeBtnActive: { borderColor: GOLD },
  hbIcon: { width: 44, height: 44, borderRadius: 11, backgroundColor: T.bg, alignItems: 'center', justifyContent: 'center' },
  hbContent: { flex: 1 },
  hbTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  hbTitle: { fontSize: 20, fontWeight: '900', color: NAVY, lineHeight: 22 },
  hbTitlePhoto: { fontSize: 21 },
  hbSub: { fontSize: 11, color: MUTED, marginTop: 2, fontWeight: '600' },
  homeBtnDisabled: { opacity: 0.5 },
  comingSoonBadge: { backgroundColor: GOLD, borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2 },
  comingSoonBadgeText: { fontSize: 9, fontWeight: '800', color: '#fff', letterSpacing: 0.4 },
  tmplBtn: {
    width: '82%', maxWidth: 460, paddingVertical: 10, paddingHorizontal: 20, borderRadius: 13,
    borderWidth: 2, borderStyle: 'dashed', borderColor: 'rgba(26,42,108,0.25)',
    backgroundColor: 'rgba(255,255,255,0.6)', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  tmplBtnIcon: { fontSize: 14 },
  tmplBtnText: { fontSize: 12, fontWeight: '700', color: NAVY },
  infoRow: { flexDirection: 'row', gap: 10, width: '82%', maxWidth: 460 },
  infoCard: {
    flex: 1, backgroundColor: T.card, borderRadius: 13, borderWidth: 1.5, borderColor: T.border,
    paddingVertical: 10, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 6,
    elevation: 2, shadowColor: NAVY, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.07, shadowRadius: 6,
  },
  infoIcon: { fontSize: 19 },
  infoTitle: { fontSize: 11, fontWeight: '800', color: NAVY },
  infoSub:   { fontSize: 9.5, color: MUTED, fontWeight: '600', marginTop: 1 },
  acceptWrap: { alignItems: 'center', gap: 5 },
  acceptLbl: { fontSize: 13, fontWeight: '800', color: NAVY },
  acceptPills: { flexDirection: 'row', gap: 14 },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(26,42,108,0.06)', borderRadius: 18, paddingVertical: 6, paddingHorizontal: 14,
  },
  pillText: { fontSize: 12, fontWeight: '700', color: NAVY },
});

// ── Slide 1: Choose How to Send Files (same scale as FileSendOptionsScreen) ─
export function ChooseFileSlide() {
  return (
    <View style={fs.main}>
      <Text style={fs.title}>Choose How to Send Files</Text>
      <Text style={fs.sub}>Select your preferred method to transfer files for printing</Text>
      <View style={fs.optsRow}>
        <View style={fs.optBtn}>
          <View style={fs.optIcon}><UsbIcon /></View>
          <Text style={fs.optLbl}>USB Drive</Text>
          <Text style={fs.optDesc}>Insert your USB flash drive</Text>
        </View>
        <View style={fs.optBtn}>
          <View style={fs.optIcon}><BtIcon /></View>
          <Text style={fs.optLbl}>Bluetooth</Text>
          <Text style={fs.optDesc}>Send files from your phone</Text>
        </View>
        <View style={[fs.optBtn, fs.optBtnActive]}>
          <View style={fs.optIcon}><QrIcon /></View>
          <Text style={fs.optLbl}>QR Code</Text>
          <Text style={fs.optDesc}>Scan to upload files</Text>
        </View>
      </View>
    </View>
  );
}

const fs = StyleSheet.create({
  main: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 60, paddingBottom: 70, paddingTop: 24, gap: 20 },
  title: { fontSize: 26, fontWeight: '800', color: NAVY },
  sub: { fontSize: 13, color: MUTED, marginTop: -8 },
  optsRow: { flexDirection: 'row', gap: 24, marginTop: 8 },
  optBtn: {
    width: 200, paddingVertical: 28, paddingHorizontal: 18,
    backgroundColor: T.card, borderRadius: 24, borderWidth: 2, borderColor: 'transparent',
    alignItems: 'center', gap: 12, ...shadow,
  },
  optBtnActive: { borderColor: GOLD },
  optIcon: { width: 100, height: 100, backgroundColor: T.bg, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  optLbl: { fontSize: 18, fontWeight: '800', color: NAVY },
  optDesc: { fontSize: 12, color: MUTED, textAlign: 'center' },
});

// ── Slide 2: Print Options (same scale as PrintOptionsScreen) ────────────
export function PrintOptionsSlide() {
  return (
    <View style={po.main}>
      <Text style={po.title}>Print Options</Text>
      <View style={po.body}>
        <View style={po.previewCard}>
          <View style={po.pageNav}>
            <Text style={po.previewLabel} numberOfLines={1}>sample-document.pdf</Text>
            <Text style={po.pageNavLabel}>3 pages</Text>
          </View>
          <View style={po.previewArea}>
            <Text style={{ fontSize: 48 }}>📄</Text>
          </View>
          <Text style={po.pageCounter}>Page 1 of 3</Text>
        </View>

        <View style={po.optsCard}>
          <View style={po.section}>
            <Text style={po.secLbl}>PAPER SIZE</Text>
            <View style={po.togRow}><View style={[po.togBtn, po.togBtnActive]}><Text style={po.togBtnTextActive}>A4</Text></View></View>
          </View>

          <View style={po.section}>
            <Text style={po.secLbl}>COLOR MODE</Text>
            <View style={po.togRow}>
              <View style={[po.togBtn, po.togBtnActive]}>
                <Text style={po.togBtnTextActive}>B &amp; W</Text>
                <Text style={po.togBtnPriceActive}>₱2/pg</Text>
              </View>
              <View style={po.togBtn}>
                <Text style={po.togBtnText}>Color</Text>
                <Text style={po.togBtnPrice}>₱8/pg</Text>
              </View>
            </View>
          </View>

          <View style={po.section}>
            <Text style={po.secLbl}>ORIENTATION</Text>
            <View style={po.togRow}>
              <View style={[po.togBtn, po.togBtnActive]}><Text style={po.togBtnTextActive}>Portrait</Text></View>
              <View style={po.togBtn}><Text style={po.togBtnText}>Landscape</Text></View>
            </View>
          </View>

          <View style={po.section}>
            <Text style={po.secLbl}>FIT TO PAGE</Text>
            <View style={po.togRow}>
              <View style={[po.togBtn, po.togBtnActive]}><Text style={po.togBtnTextActive}>Fit to Page</Text></View>
              <View style={po.togBtn}><Text style={po.togBtnText}>Actual Size</Text></View>
            </View>
          </View>

          <View style={po.section}>
            <Text style={po.secLbl}>PAGES TO PRINT</Text>
            <View style={po.togRow}>
              <View style={[po.togBtn, po.togBtnActive]}><Text style={po.togBtnTextActive}>All (3)</Text></View>
              <View style={po.togBtn}><Text style={po.togBtnText}>Custom</Text></View>
            </View>
          </View>

          <View style={po.section}>
            <Text style={po.secLbl}>COPIES</Text>
            <View style={po.copiesRow}>
              <View style={po.copiesBtn}><Text style={po.copiesBtnText}>−</Text></View>
              <Text style={po.copiesVal}>2</Text>
              <View style={po.copiesBtn}><Text style={po.copiesBtnText}>+</Text></View>
              <Text style={po.copiesCalc}>× 3 pg × ₱2</Text>
            </View>
          </View>

          <View style={po.priceBox}>
            <Text style={po.priceLbl}>Total Amount</Text>
            <Text style={po.priceVal}>₱12.00</Text>
          </View>

          <View style={po.actions}>
            <View style={po.cancelBtn}><Text style={po.cancelBtnText}>Cancel</Text></View>
            <View style={po.contBtn}><Text style={po.contBtnText}>Continue to Payment →</Text></View>
          </View>
        </View>
      </View>
    </View>
  );
}

const po = StyleSheet.create({
  main: { flex: 1, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 64, gap: 12 },
  title: { fontSize: 26, fontWeight: '800', color: NAVY },
  body: { flex: 1, flexDirection: 'row', gap: 14, minHeight: 0 },

  previewCard: { flex: 1, backgroundColor: '#fff', borderRadius: 24, padding: 16, gap: 10, alignItems: 'center', ...shadow },
  pageNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', width: '100%' },
  pageNavLabel: { fontSize: 13, fontWeight: '700', color: NAVY },
  previewLabel: { fontSize: 11, fontWeight: '600', color: MUTED, flex: 1, marginRight: 8 },
  previewArea: { flex: 1, width: '100%', backgroundColor: '#e8eaf6', borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  pageCounter: { fontSize: 11, fontWeight: '700', color: MUTED },

  optsCard: { flex: 1.2, backgroundColor: '#fff', borderRadius: 24, padding: 14, gap: 8, ...shadow },
  section: { gap: 3 },
  secLbl: { fontSize: 9, fontWeight: '700', color: MUTED, letterSpacing: 1, textTransform: 'uppercase' },

  togRow: { flexDirection: 'row', gap: 6 },
  togBtn: { flex: 1, paddingVertical: 7, borderRadius: 8, borderWidth: 1.5, borderColor: T.border, alignItems: 'center', gap: 1 },
  togBtnActive: { backgroundColor: NAVY, borderColor: NAVY },
  togBtnText: { fontSize: 12, fontWeight: '700', color: MUTED },
  togBtnTextActive: { fontSize: 12, fontWeight: '700', color: '#fff' },
  togBtnPrice: { fontSize: 9, color: MUTED, fontWeight: '600' },
  togBtnPriceActive: { fontSize: 9, color: '#fff', fontWeight: '600' },

  copiesRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  copiesBtn: { width: 30, height: 30, borderRadius: 8, borderWidth: 1.5, borderColor: T.border, alignItems: 'center', justifyContent: 'center' },
  copiesBtnText: { fontSize: 17, fontWeight: '700', color: NAVY },
  copiesVal: { fontSize: 18, fontWeight: '800', color: NAVY, minWidth: 28, textAlign: 'center' },
  copiesCalc: { fontSize: 10, color: MUTED, fontWeight: '600', flex: 1 },

  priceBox: {
    backgroundColor: 'rgba(240,180,41,0.08)', borderRadius: 12, borderWidth: 1, borderColor: 'rgba(240,180,41,0.25)',
    paddingVertical: 9, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
  },
  priceLbl: { fontSize: 12, color: MUTED, fontWeight: '600' },
  priceVal: { fontSize: 19, fontWeight: '800', color: GOLD },

  actions: { flexDirection: 'row', gap: 10, marginTop: 2 },
  cancelBtn: { flex: 1, paddingVertical: 10, borderRadius: 12, borderWidth: 2, borderColor: T.border, alignItems: 'center' },
  cancelBtnText: { fontSize: 13, fontWeight: '700', color: MUTED },
  // Yellow border = demo highlight, same as the active option in the Choose
  // File slide and the Start Print button in the Home slide.
  contBtn: { flex: 2, backgroundColor: NAVY, borderRadius: 12, paddingVertical: 10, alignItems: 'center', borderWidth: 2, borderColor: GOLD },
  contBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
});

// ── Slide 3: Payment (same scale as PaymentScreen) ────────────────────────
export function PaymentSlide() {
  return (
    <View style={pay.main}>
      <Text style={pay.title}>Payment</Text>
      <View style={pay.body}>
        <View style={pay.leftCard}>
          <Text style={pay.cardTitle}>Payment Method</Text>

          <View style={pay.tabs}>
            <View style={[pay.tab, pay.tabActive]}><Text style={pay.tabTextActive}>💵 Bills / Coins</Text></View>
            <View style={[pay.tab, pay.tabDisabled]}><Text style={pay.tabTextDisabled}>📱 GCash (Offline)</Text></View>
          </View>

          <View style={pay.voucherSection}>
            <Text style={pay.secLabel}>VOUCHER CODE</Text>
            <View style={pay.voucherRow}>
              <View style={pay.voucherInput}><Text style={pay.voucherPlaceholder}>PRINT-ABC123</Text></View>
              <View style={pay.applyBtn}><Text style={pay.applyBtnText}>Apply</Text></View>
            </View>
          </View>

          <View style={pay.cashSection}>
            <Text style={pay.remainingTxt}>Still needed: <Text style={pay.remainingAmt}>₱12.00</Text></Text>
            <Text style={pay.insertedTxt}>Inserted: ₱0.00</Text>
            <View style={pay.progressBg}><View style={pay.progressFill} /></View>
            <Text style={pay.hintTxt}>Insert bills or coins into the acceptor…</Text>
          </View>
        </View>

        <View style={pay.rightCard}>
          <Text style={pay.cardTitle}>Order Summary</Text>
          <View style={pay.sumRow}><Text style={pay.sumLbl}>Files</Text><Text style={pay.sumVal}>1</Text></View>
          <View style={pay.sumRow}><Text style={pay.sumLbl}>Color Mode</Text><Text style={pay.sumVal}>B &amp; W</Text></View>
          <View style={pay.sumRow}><Text style={pay.sumLbl}>Copies</Text><Text style={pay.sumVal}>2</Text></View>
          <View style={pay.sumDivider} />
          <View style={pay.sumRow}><Text style={pay.sumTotalLbl}>Total</Text><Text style={pay.sumTotalVal}>₱12.00</Text></View>
          <View style={pay.sumDivider} />
          <Text style={pay.secLabel}>FILES</Text>
          <View style={pay.sumFileRow}>
            <Text style={pay.sumFileIcon}>📄</Text>
            <Text style={pay.sumFileName} numberOfLines={2}>sample-document.pdf</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const pay = StyleSheet.create({
  main: { flex: 1, padding: 20, paddingBottom: 66, gap: 12 },
  title: { fontSize: 26, fontWeight: '800', color: NAVY },
  body: { flex: 1, flexDirection: 'row', gap: 14 },
  cardTitle: { fontSize: 16, fontWeight: '800', color: NAVY, marginBottom: 4 },
  secLabel: { fontSize: 11, fontWeight: '700', color: MUTED, textTransform: 'uppercase', letterSpacing: 1 },

  leftCard: { flex: 1, backgroundColor: T.card, borderRadius: 24, padding: 24, gap: 14, ...shadow },
  rightCard: { flex: 0.8, backgroundColor: T.card, borderRadius: 24, padding: 24, gap: 6, ...shadow },

  tabs: { flexDirection: 'row', gap: 8 },
  tab: { flex: 1, paddingVertical: 12, borderRadius: 10, borderWidth: 1.5, borderColor: T.border, alignItems: 'center' },
  tabActive: { backgroundColor: NAVY, borderColor: NAVY },
  tabDisabled: { opacity: 0.5 },
  tabText: { fontSize: 13, fontWeight: '700', color: MUTED },
  tabTextActive: { fontSize: 13, fontWeight: '700', color: '#fff' },
  tabTextDisabled: { fontSize: 13, fontWeight: '700', color: MUTED },

  voucherSection: { gap: 6 },
  voucherRow: { flexDirection: 'row', gap: 8 },
  voucherInput: { flex: 1, backgroundColor: T.bg, borderRadius: 10, borderWidth: 1.5, borderColor: T.border, paddingVertical: 12, paddingHorizontal: 14, justifyContent: 'center' },
  voucherPlaceholder: { fontSize: 13, color: MUTED, fontWeight: '600' },
  applyBtn: { backgroundColor: NAVY, borderRadius: 10, paddingVertical: 12, paddingHorizontal: 20, justifyContent: 'center' },
  applyBtnText: { fontSize: 13, fontWeight: '700', color: '#fff' },

  cashSection: { gap: 8, marginTop: 4 },
  remainingTxt: { fontSize: 14, color: MUTED, fontWeight: '600' },
  remainingAmt: { color: NAVY, fontWeight: '800' },
  insertedTxt: { fontSize: 12, color: MUTED },
  progressBg: { height: 10, backgroundColor: 'rgba(26,42,108,0.1)', borderRadius: 5, overflow: 'hidden' },
  progressFill: { width: '0%', height: '100%', backgroundColor: NAVY, borderRadius: 5 },
  hintTxt: { fontSize: 12, color: MUTED },

  sumRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4 },
  sumLbl: { fontSize: 13, color: MUTED, fontWeight: '600' },
  sumVal: { fontSize: 13, fontWeight: '700', color: NAVY },
  sumDivider: { height: 1, backgroundColor: T.border, marginVertical: 6 },
  sumTotalLbl: { fontSize: 15, fontWeight: '800', color: NAVY },
  sumTotalVal: { fontSize: 22, fontWeight: '800', color: GOLD },
  sumFileRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  sumFileIcon: { fontSize: 14 },
  sumFileName: { fontSize: 13, color: NAVY, fontWeight: '600', flex: 1 },
});

// ── Slide 4: Printing (same scale as PrintingScreen) ──────────────────────
export function PrintingSlide() {
  return (
    <View style={pr.center}>
      <View style={pr.prCard}>
        <Text style={{ fontSize: 60 }}>🖨️</Text>
        <View style={pr.dotsRow}>
          <View style={pr.dot} /><View style={pr.dot} /><View style={pr.dot} />
        </View>
        <Text style={pr.prTitle}>Printing</Text>
        <Text style={pr.prStatus}>Processing document…</Text>
        <View style={pr.prProgBg}><View style={pr.prProgFill} /></View>
        <Text style={pr.prPct}>72%</Text>
        <View style={pr.prFileInfo}>
          <Text style={{ fontSize: 16 }}>📄</Text>
          <Text style={pr.prFname} numberOfLines={1}>sample-document.pdf</Text>
          <Text style={pr.prFileCount}>2 Copies</Text>
        </View>
        <Text style={pr.prHint}>Please wait while we print your documents · Do not remove your USB drive</Text>
      </View>
    </View>
  );
}

const pr = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 80, paddingBottom: 80, paddingTop: 60 },
  prCard: {
    backgroundColor: T.card, borderRadius: 24, paddingVertical: 48, paddingHorizontal: 60,
    alignItems: 'center', gap: 20, width: '100%', maxWidth: 700, ...shadow,
  },
  dotsRow: { flexDirection: 'row', gap: 5 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: NAVY },
  prTitle: { fontSize: 28, fontWeight: '800', color: NAVY },
  prStatus: { fontSize: 14, color: MUTED },
  prProgBg: { width: '100%', height: 10, borderRadius: 5, backgroundColor: 'rgba(26,42,108,0.1)', overflow: 'hidden' },
  prProgFill: { width: '72%', height: '100%', backgroundColor: NAVY, borderRadius: 5 },
  prPct: { fontSize: 14, fontWeight: '700', color: NAVY },
  prFileInfo: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: 'rgba(26,42,108,0.05)', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 18, width: '100%',
  },
  prFname: { fontSize: 14, fontWeight: '700', color: NAVY, flex: 1 },
  prFileCount: { fontSize: 12, color: MUTED },
  prHint: { fontSize: 12, color: MUTED, textAlign: 'center' },
});

// ── Slide 5: Completed (same scale as CompletedScreen) ────────────────────
export function CompletedSlide() {
  return (
    <View style={dn.main}>
      <View style={dn.body}>
        <View style={dn.leftCard}>
          <View style={dn.doneCircle}><Text style={dn.doneCircleText}>✓</Text></View>
          <Text style={dn.doneTitle}>Print Job Complete!</Text>
          <Text style={dn.doneMsg}>Your documents have been printed successfully.</Text>

          <View style={dn.fileItem}>
            <Text style={{ fontSize: 18 }}>📄</Text>
            <Text style={dn.fileItemName} numberOfLines={1}>sample-document.pdf</Text>
            <View style={dn.fileBadge}><Text style={dn.fileBadgeTxt}>Printed</Text></View>
          </View>

          <View style={dn.instruction}>
            <Text style={{ fontSize: 18 }}>📤</Text>
            <Text style={dn.instructionText}>Please collect your printed documents from the output tray. You may now leave.</Text>
          </View>

          <View style={dn.newBtn}><Text style={dn.newBtnText}>Start New Print Job</Text></View>
          <Text style={dn.countdown}>Returning to home in 12 seconds...</Text>

          <View style={dn.thankYou}>
            <Text style={dn.thankYouText}>Thank you for using E-Print!</Text>
            <Text style={dn.thankYouTag}>Fast. Easy. Affordable.</Text>
          </View>
        </View>

        <View style={dn.rightCard}>
          <Text style={dn.receiptTitle}>Transaction Summary</Text>
          <View style={dn.receiptRow}><Text style={dn.receiptLbl}>Transaction ID</Text><Text style={dn.receiptVal}>TX-1234567890</Text></View>
          <View style={dn.receiptRow}><Text style={dn.receiptLbl}>Files Printed</Text><Text style={dn.receiptVal}>1</Text></View>
          <View style={dn.receiptRow}><Text style={dn.receiptLbl}>Copies</Text><Text style={dn.receiptVal}>2</Text></View>
          <View style={dn.receiptRow}><Text style={dn.receiptLbl}>Color Mode</Text><Text style={dn.receiptVal}>B &amp; W</Text></View>
          <View style={dn.receiptDivider} />
          <View style={dn.receiptRow}><Text style={dn.receiptTotalLbl}>Amount Paid</Text><Text style={dn.receiptTotalVal}>₱12.00</Text></View>
        </View>
      </View>
    </View>
  );
}

const dn = StyleSheet.create({
  main: { flex: 1, padding: 20, paddingBottom: 66 },
  body: { flex: 1, flexDirection: 'row', gap: 14 },
  leftCard: { flex: 1, backgroundColor: T.card, borderRadius: 24, padding: 28, alignItems: 'center', gap: 14, ...shadow },
  rightCard: { width: 240, backgroundColor: T.card, borderRadius: 24, padding: 24, gap: 8, ...shadow },

  doneCircle: { width: 76, height: 76, borderRadius: 38, backgroundColor: 'rgba(34,197,94,0.12)', borderWidth: 3, borderColor: T.success, alignItems: 'center', justifyContent: 'center' },
  doneCircleText: { fontSize: 34, color: T.success, fontWeight: '800' },
  doneTitle: { fontSize: 22, fontWeight: '800', color: NAVY, textAlign: 'center' },
  doneMsg: { fontSize: 13, color: MUTED, textAlign: 'center' },

  fileItem: {
    flexDirection: 'row', alignItems: 'center', gap: 8, width: '100%',
    backgroundColor: 'rgba(34,197,94,0.06)', borderRadius: 8, borderWidth: 1, borderColor: 'rgba(34,197,94,0.2)',
    paddingVertical: 8, paddingHorizontal: 12,
  },
  fileItemName: { flex: 1, fontSize: 13, fontWeight: '600', color: NAVY },
  fileBadge: { backgroundColor: 'rgba(34,197,94,0.12)', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 2 },
  fileBadgeTxt: { fontSize: 11, fontWeight: '700', color: T.success },

  instruction: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: 'rgba(26,42,108,0.05)', borderRadius: 10, padding: 12, width: '100%' },
  instructionText: { flex: 1, fontSize: 13, color: NAVY, fontWeight: '600', lineHeight: 20 },

  newBtn: { backgroundColor: NAVY, borderRadius: 12, paddingVertical: 14, paddingHorizontal: 32, alignItems: 'center', width: '100%', marginTop: 4 },
  newBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  countdown: { fontSize: 12, color: MUTED },

  thankYou: { alignItems: 'center', gap: 2 },
  thankYouText: { fontSize: 15, fontWeight: '800', color: NAVY },
  thankYouTag: { fontSize: 12, color: MUTED },

  receiptTitle: { fontSize: 15, fontWeight: '800', color: NAVY, marginBottom: 4 },
  receiptRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: T.border },
  receiptLbl: { fontSize: 12, color: MUTED, fontWeight: '600' },
  receiptVal: { fontSize: 12, fontWeight: '700', color: NAVY, maxWidth: 120, textAlign: 'right' },
  receiptDivider: { height: 2, backgroundColor: T.border, marginVertical: 4 },
  receiptTotalLbl: { fontSize: 14, fontWeight: '800', color: NAVY },
  receiptTotalVal: { fontSize: 20, fontWeight: '800', color: GOLD },
});
