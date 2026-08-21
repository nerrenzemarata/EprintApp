// Shared 2x2/1x1/Passport photo package definitions — used by the customer-facing
// Photo2x2PackagesScreen and by Admin's per-format pricing editor, so the two
// can never drift apart on labels/layouts.

export interface Photo2x2Package {
  id: string;
  label: string;
  /** Human-readable layout description shown to both customers and admin */
  desc: string;
  defaultPriceBw: number;
  defaultPriceColor: number;
  /** sm=1×1 inch, md=2×2 inch, lg=passport (35×45mm) */
  groups: Array<{ size: 'sm' | 'md' | 'lg'; count: number }>;
}

export const PHOTO2X2_PACKAGES: Photo2x2Package[] = [
  { id: 'A', label: 'SET A', desc: '1×1 (8pcs) + 2×2 (2pcs)', defaultPriceBw: 40, defaultPriceColor: 40,
    groups: [{ size: 'sm', count: 8 }, { size: 'md', count: 2 }] },
  { id: 'B', label: 'SET B', desc: '1×1 (4pcs) + 2×2 (3pcs)', defaultPriceBw: 30, defaultPriceColor: 30,
    groups: [{ size: 'sm', count: 4 }, { size: 'md', count: 3 }] },
  { id: 'C', label: 'SET C', desc: '1×1 (8pcs) + 2×2 (6pcs)', defaultPriceBw: 55, defaultPriceColor: 55,
    groups: [{ size: 'sm', count: 8 }, { size: 'md', count: 6 }] },
  { id: 'D', label: 'SET D', desc: '2×2 (8pcs)', defaultPriceBw: 40, defaultPriceColor: 40,
    groups: [{ size: 'md', count: 8 }] },
  { id: 'E', label: 'SET E', desc: 'Passport (5pcs)', defaultPriceBw: 30, defaultPriceColor: 30,
    groups: [{ size: 'lg', count: 5 }] },
  { id: 'F', label: 'SET F', desc: '1×1 (4pcs) + 2×2 (3pcs) + Passport (5pcs)', defaultPriceBw: 70, defaultPriceColor: 70,
    groups: [{ size: 'sm', count: 4 }, { size: 'md', count: 3 }, { size: 'lg', count: 5 }] },
];

export const photo2x2PriceKey = (id: string, mode: 'bw' | 'color') => `photo2x2_price_${id}_${mode}`;
