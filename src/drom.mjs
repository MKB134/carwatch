// Загрузка и разбор выдачи auto.drom.ru.
//
// Drom отдаёт страницу в windows-1251, но внутри неё лежит готовый JSON:
//   <script type="application/json" data-drom-module="bulls-list-auto">…</script>
// В нём bullList.bullsData — группы объявлений. Первая группа (title === null)
// это и есть основная выдача, остальные — «в ближайших городах», архив и т.п.
// Парсить HTML-вёрстку не нужно, поэтому ломается реже.

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/131.0.0.0 Safari/537.36';

export function buildUrl({ regionId, brand, model, red = false, page = 1, price }) {
  const path =
    `/region${regionId}/${brand}/${model}/` +
    (red ? 'color-red/' : '') +
    (page > 1 ? `page${page}/` : '');
  const qs = new URLSearchParams({
    minprice: String(price.min),
    maxprice: String(price.max),
  });
  return `https://auto.drom.ru${path}?${qs}`;
}

async function fetchOnce(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'ru-RU,ru;q=0.9',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(30000),
    redirect: 'follow',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') || '';
  const encoding = /windows-1251/i.test(ct) ? 'windows-1251' : 'utf-8';
  const html = new TextDecoder(encoding).decode(buf);
  return { status: res.status, url: res.url, html };
}

export async function fetchPage(url, { retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const r = await fetchOnce(url);
      if (r.status === 200) return r;
      lastErr = new Error(`HTTP ${r.status}`);
      // 403/429 — притормозить, остальное быстро
      if (r.status === 403 || r.status === 429) {
        await sleep(5000 * attempt);
      }
    } catch (e) {
      lastErr = e;
      await sleep(2000 * attempt);
    }
  }
  throw new Error(`Не удалось получить ${url}: ${lastErr?.message}`);
}

export function extractState(html) {
  const m = html.match(
    /<script type="application\/json" data-drom-module="bulls-list-auto">([\s\S]*?)<\/script>/,
  );
  if (!m) {
    if (/подтвердите, что вы не робот|captcha|Доступ ограничен/i.test(html)) {
      throw new Error('Drom показал капчу — сбавь темп (delayMs) или подожди');
    }
    throw new Error('Не нашёл JSON на странице: вероятно, Drom поменял вёрстку');
  }
  return JSON.parse(m[1]);
}

const num = (s) => Number(String(s).replace(/[^\d]/g, '')) || null;

function parseAttributes(attrs = []) {
  const out = { engine: null, power: null, fuel: null, transmission: null, drive: null, mileage: null };
  for (const a of attrs) {
    const p = typeof a === 'string' ? a : a?.payload;
    if (!p) continue;
    let m;
    if ((m = p.match(/^([\d.,]+)\s*л\s*\((\d+)\s*л\.с\.\)/))) {
      out.engine = Number(m[1].replace(',', '.'));
      out.power = Number(m[2]);
    } else if ((m = p.match(/^([\d\s]+)\s*км/))) {
      out.mileage = num(m[1]);
    } else if (/^(бензин|дизель|гибрид|электро|газ)/i.test(p)) {
      out.fuel = p;
    } else if (/^(АКПП|МКПП|вариатор|робот|автомат|механика)/i.test(p)) {
      out.transmission = p;
    } else if (/^(передний|задний|полный)$/i.test(p)) {
      out.drive = p;
    }
  }
  return out;
}

export function normalize(bull) {
  const title = (bull.title || '').trim(); // "Opel Astra, 2012"
  const year = Number((title.match(/,?\s*(\d{4})\s*$/) || [])[1]) || null;
  const attrs = parseAttributes(bull.attributes);
  return {
    key: `drom:${bull.bullId}`,
    source: 'drom',
    externalId: String(bull.bullId),
    url: bull.url,
    title,
    year,
    price: bull.price ?? null,
    subtitle: bull.subtitle || null,
    ...attrs,
    city: bull.location || null,
    seller: bull.dealerName || null,
    isDealer: Boolean(bull.hasDealerName),
    sold: Boolean(bull.sold),
    publishedHint: bull.date || null,
    image: bull.images?.items?.[0]?.src || null,
  };
}

/** Объявления из основной выдачи (без «в ближайших городах» и архива). */
export function parseMainList(state) {
  const groups = state?.bullList?.bullsData;
  if (!Array.isArray(groups)) return [];
  const main = groups.find((g) => g.title === null) ?? groups[0];
  return (main?.bulls || []).map(normalize);
}

export async function fetchListings(opts, { delayMs = 1300, pages = 2 } = {}) {
  const out = [];
  let total = 0;
  for (let page = 1; page <= pages; page++) {
    const url = buildUrl({ ...opts, page, red: opts.red });
    const { html } = await fetchPage(url);
    const state = extractState(html);
    total = state.bullList?.mainListTotalCount ?? 0;
    const items = parseMainList(state);
    out.push(...items);
    if (items.length === 0 || out.length >= total) break;
    await sleep(delayMs + Math.random() * 400);
  }
  return { items: out, total };
}

/** id объявлений, которые Drom сам относит к красным. */
export async function fetchRedIds(opts, { delayMs = 1300 } = {}) {
  const url = buildUrl({ ...opts, red: true, page: 1 });
  const { html } = await fetchPage(url);
  const state = extractState(html);
  return new Set(parseMainList(state).map((x) => x.externalId));
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
