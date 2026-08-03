import SmsListener from 'react-native-android-sms-listener';

let subscription: any = null;
let onPaymentCallback: ((amount: number, ref: string) => void) | null = null;

/*
 * GCash SMS formats:
 * "You have received PHP 50.00 from Juan Dela Cruz. Your GCash balance is PHP 150.00. Ref No. 1234567890"
 * "You have received PHP 50.00 from 09XX-XXX-XXXX. Your new balance is PHP 150.00 as of..."
 */
const parseGCashSMS = (body: string): { amount: number; ref: string } | null => {
  // Must come from GCash sender
  const isGCash =
    body.toLowerCase().includes('gcash') ||
    body.toLowerCase().includes('you have received php') ||
    body.toLowerCase().includes('you received php');

  if (!isGCash) return null;

  // Extract amount — matches "PHP 50.00" or "PHP50.00"
  const amountMatch = body.match(/PHP\s*([\d,]+\.?\d*)/i);
  if (!amountMatch) return null;

  const amount = parseFloat(amountMatch[1].replace(',', ''));
  if (isNaN(amount) || amount <= 0) return null;

  // Extract Ref No.
  const refMatch = body.match(/Ref(?:\s*No\.?)?\s*[:\.]?\s*(\w+)/i);
  const ref = refMatch ? refMatch[1] : `REF-${Date.now()}`;

  return { amount, ref };
};

// ── Start listening for GCash SMS ────────────────────────────────
export const startGCashListener = (callback: (amount: number, ref: string) => void) => {
  onPaymentCallback = callback;

  subscription = SmsListener.addListener((message: { originatingAddress: string; body: string }) => {
    console.log('SMS received from:', message.originatingAddress);
    console.log('SMS body:', message.body);

    const result = parseGCashSMS(message.body);
    if (result && onPaymentCallback) {
      console.log(`GCash payment detected: ₱${result.amount} Ref: ${result.ref}`);
      onPaymentCallback(result.amount, result.ref);
    }
  });
};

// ── Stop listening ───────────────────────────────────────────────
export const stopGCashListener = () => {
  if (subscription) {
    subscription.remove();
    subscription = null;
  }
  onPaymentCallback = null;
};
