import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { T } from '../theme';

const STEPS = [
  { num: 1, label: 'File Transfer' },
  { num: 2, label: 'Print Options' },
  { num: 3, label: 'Payment' },
  { num: 4, label: 'Print' },
  { num: 5, label: 'Done' },
];

interface Props {
  active: number; // 1–5
}

export default function StepBar({ active }: Props) {
  return (
    <View style={styles.container}>
      {STEPS.map((step, i) => (
        <React.Fragment key={step.num}>
          <View style={styles.stepWrap}>
            <View style={[styles.circle, step.num === active && styles.circleActive]}>
              <Text style={[styles.circleText, step.num === active && styles.circleTextActive]}>
                {step.num}
              </Text>
            </View>
            <Text style={[styles.label, step.num === active && styles.labelActive]}>
              {step.label}
            </Text>
          </View>
          {i < STEPS.length - 1 && (
            <View style={styles.line} />
          )}
        </React.Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    backgroundColor: T.bg,
    borderTopWidth: 1,
    borderTopColor: T.border,
  },
  stepWrap: {
    alignItems: 'center',
    gap: 3,
  },
  circle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: T.navy,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleActive: {
    backgroundColor: T.gold,
    transform: [{ scale: 1.15 }],
  },
  circleText: {
    fontSize: 14,
    fontWeight: '800',
    color: '#fff',
  },
  circleTextActive: {
    color: T.navyDark,
  },
  label: {
    fontSize: 9,
    fontWeight: '700',
    color: T.muted,
    letterSpacing: 0.4,
  },
  labelActive: {
    color: T.navy,
  },
  line: {
    width: 56,
    height: 2,
    backgroundColor: 'rgba(26,42,108,0.15)',
    borderRadius: 1,
    marginBottom: 16,
    marginHorizontal: 4,
  },
});
