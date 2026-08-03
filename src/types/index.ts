export interface SelectedFile {
  name: string;
  uri: string;
  size: number;
  type: string;
}

export interface PrintOptions {
  paperSize: 'A4';
  color: boolean;
  copies: number;
  orientation: 'portrait' | 'landscape';
  selectedPages: number[];
  totalPages: number;
  fitToPage: boolean;
}

export interface AppState {
  selectedFiles: SelectedFile[];
  printOptions: PrintOptions;
  estimatedPrice: number;
  transactionId?: string;
  voucherCode?: string;
  voucherAmount?: number;
  /** True while a Bluetooth transfer is still in progress after navigating to PrintOptions */
  btReceiving?: boolean;
  /** Set when a subscriber is logged in and printing via their account */
  subscriberAccountId?: string;
  /** HTML for 2x2 photo print job */
  photo2x2Html?: string;
  /** Temporary: photo received via QR/BT upload for 2x2 flow */
  photo2x2Upload?: { base64: string; mimeType: string };
}

export interface Transaction {
  id?: number;
  timestamp: string;
  fileCount: number;
  totalPages: number;
  colorPages: number;
  bwPages: number;
  paperSize: string;
  copies: number;
  totalAmount: number;
  paymentMethod: 'cash' | 'gcash' | 'voucher';
  paymentStatus: 'completed' | 'pending' | 'failed';
  files: string;
}

export interface Voucher {
  id?: number;
  code: string;
  amount: number;
  status: 'active' | 'used' | 'expired';
  createdAt: string;
  expiresAt?: string;
}

export interface Pricing {
  paperSize: string;
  colorMode: 'bw' | 'color';
  pricePerPage: number;
}

export interface Template {
  id: number;
  name: string;
  uri: string;
  size: number;
  type: string;
  createdAt: string;
  expiresAt: string | null;
  isPermanent: number; // 0 or 1
  accountId: string | null;
  isPublic: number; // 0 = private, 1 = public
}

export interface Subscription {
  id: number;
  accountId: string;
  password: string;
  createdAt: string;
  status: string;
  plan: string;
  remainingBw: number;
  remainingColor: number;
}

export type RootStackParamList = {
  Home: undefined;
  Photocopy: undefined;
  FileSendOptions: undefined;
  UsbInsert: undefined;
  FileSelection: { source: 'local' | 'qr'; templateMode?: boolean };
  Bluetooth: { templateMode?: boolean; photo2x2Mode?: boolean };
  QrUpload: { templateMode?: boolean; photo2x2Mode?: boolean };
  PrintOptions: undefined;
  Payment: undefined;
  Printing: undefined;
  Completed: undefined;
  AdminLogin: undefined;
  AdminDashboard: undefined;
  Templates: { loggedInAs?: string } | undefined;
  TemplateLogin: undefined;
  Subscription: undefined;
  Photo2x2: undefined;
  Photo2x2Packages: { photoBase64: string; mimeType: string };
  Photo2x2Print: undefined;
};
