import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'eprint.printerConfig';

export interface PrinterConfig {
  name: string;
  host: string;
  port: number;
}

export async function getPrinterConfig(): Promise<PrinterConfig | null> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PrinterConfig;
  } catch {
    return null;
  }
}

export async function setPrinterConfig(config: PrinterConfig): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(config));
}

export async function clearPrinterConfig(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_KEY);
}
