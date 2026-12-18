export interface ProductBarcodeMetadata {
  found: boolean;
  code: string;
  source?: 'openlibrary' | 'openproductsfacts' | 'openfoodfacts';
  title?: string;
  brand?: string;
  description?: string;
  categories?: string[];
}

export async function lookupCommercialBarcode(
  rawCode: string
): Promise<ProductBarcodeMetadata> {
  const code = rawCode.trim();
  if (!/^\d{8,14}$/.test(code) && !/^(978|979)\d{10}$/.test(code.replace(/-/g, ''))) {
    return { found: false, code };
  }

  const cleanDigits = code.replace(/-/g, '');

  // 1. Check Open Library first if ISBN-13 (978 / 979) or ISBN-10
  if (
    cleanDigits.length === 10 ||
    cleanDigits.startsWith('978') ||
    cleanDigits.startsWith('979')
  ) {
    try {
      const key = `ISBN:${cleanDigits}`;
      const res = await fetch(
        `https://openlibrary.org/api/books?bibkeys=${encodeURIComponent(
          key
        )}&format=json&jscmd=data`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (res.ok) {
        const data = (await res.json()) as Record<
          string,
          {
            title?: string;
            subtitle?: string;
            authors?: Array<{ name?: string }>;
            publishers?: Array<{ name?: string }>;
            subjects?: Array<{ name?: string }>;
          }
        >;
        const book = data[key];
        if (book?.title) {
          const authors = (book.authors || [])
            .map((a) => a.name)
            .filter(Boolean)
            .join(', ');
          const fullTitle = book.subtitle
            ? `${book.title}: ${book.subtitle}`
            : book.title;
          return {
            found: true,
            code: cleanDigits,
            source: 'openlibrary',
            title: authors ? `${fullTitle} — ${authors}` : fullTitle,
            brand: book.publishers?.[0]?.name,
            description: authors ? `Book by ${authors}` : 'Book',
            categories: [
              'book',
              'libro',
              ...(book.subjects || [])
                .slice(0, 6)
                .map((s) => String(s.name || '').toLowerCase())
                .filter(Boolean),
            ],
          };
        }
      }
    } catch {
      // network offline or timeout -> fall through
    }
  }

  // 2. Check Open Products Facts & Open Food Facts for EAN/UPC
  const endpoints: Array<{
    url: string;
    source: 'openproductsfacts' | 'openfoodfacts';
  }> = [
    {
      url: `https://world.openproductsfacts.org/api/v2/product/${encodeURIComponent(cleanDigits)}.json`,
      source: 'openproductsfacts',
    },
    {
      url: `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(cleanDigits)}.json`,
      source: 'openfoodfacts',
    },
  ];

  for (const ep of endpoints) {
    try {
      const res = await fetch(ep.url, { signal: AbortSignal.timeout(3500) });
      if (!res.ok) continue;
      const json = (await res.json()) as {
        status?: number;
        product?: {
          product_name?: string;
          brands?: string;
          generic_name?: string;
          categories?: string;
          quantity?: string;
        };
      };
      if (json.status === 1 && json.product?.product_name) {
        const p = json.product;
        const prodName = p.product_name || '';
        const brand = p.brands?.split(',')[0]?.trim();
        const title =
          brand && !prodName.toLowerCase().includes(brand.toLowerCase())
            ? `${brand} ${prodName}`
            : prodName;
        const cats = (p.categories || '')
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 8);
        return {
          found: true,
          code: cleanDigits,
          source: ep.source,
          title: p.quantity ? `${title} (${p.quantity})` : title,
          brand,
          description: p.generic_name || '',
          categories: cats,
        };
      }
    } catch {
      // ignore offline/timeout
    }
  }

  return { found: false, code: cleanDigits };
}
