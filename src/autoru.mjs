// Источник auto.ru.
//
// Особенность: сайт закрыт антиботом Яндекса. Ни curl, ни fetch с украденными
// куками не проходят — проверяется отпечаток TLS/JS. Поэтому ходим настоящим
// Chrome через DevTools Protocol: он проходит челлендж сам, а мы забираем
// готовые карточки из DOM (страница отрендерена на сервере).
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/131.0.0.0 Safari/537.36';

const FLAGS = [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-blink-features=AutomationControlled',
  '--lang=ru-RU',
  '--window-size=1400,1000',
  `--user-agent=${UA}`,
  '--disable-dev-shm-usage',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function buildUrl({ regionSlug, mark, model, price, page = 1 }) {
  const qs = new URLSearchParams({
    mark,
    model,
    price_from: String(price.min),
    price_to: String(price.max),
  });
  if (page > 1) qs.set('page', String(page));
  return `https://auto.ru/${regionSlug}/cars/used/?${qs}`;
}

export async function openBrowser({ timeoutMs = 25000 } = {}) {
  const port = 9300 + Math.floor(Math.random() * 300);
  const profile = mkdtempSync('/tmp/carwatch-au-');
  const chrome = spawn(
    'google-chrome',
    [...FLAGS, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: 'ignore' },
  );

  let wsUrl;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {
      /* Chrome ещё поднимается */
    }
    await sleep(250);
  }
  if (!wsUrl) {
    chrome.kill('SIGKILL');
    throw new Error('Chrome для Авто.ру не запустился');
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP: не удалось подключиться'));
  });

  let seq = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Page.enable');
  await send('Runtime.enable');

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    return r?.result?.value;
  };

  const EXTRACT = `JSON.stringify([...document.querySelectorAll('[data-seo="listing-item"]')].map((el) => {
    const a = el.querySelector('a[href*="/cars/used/sale/"]');
    const img = el.querySelector('img');
    const t = el.querySelector('.ListingItemTitle__link') || el.querySelector('[class*="ListingItemTitle"] a');
    return {
      url: a ? a.href : null,
      image: img
        ? (img.getAttribute('src') || (img.getAttribute('srcset') || '').split(' ')[0] || null)
        : null,
      alt: img ? (img.alt || null) : null,
      titleText: t ? t.innerText : null,
      text: el.innerText,
    };
  }))`;

  return {
    async get(url, { settleMs = 4500 } = {}) {
      await send('Page.navigate', { url });
      const started = Date.now();
      let count = 0;
      while (Date.now() - started < 20000) {
        await sleep(700);
        count = (await evaluate(`document.querySelectorAll('[data-seo="listing-item"]').length`)) || 0;
        if (count > 0) break;
        const done = await evaluate('document.readyState === "complete"');
        if (done && Date.now() - started > settleMs) break;
      }
      // Карточки догружаются по мере прокрутки (и картинка появляется только
      // в зоне видимости), поэтому собираем данные на каждом шаге и мержим по URL.
      const merged = new Map();
      const collect = async () => {
        const part = JSON.parse((await evaluate(EXTRACT)) || '[]');
        for (const it of part) {
          if (!it?.url) continue;
          const prev = merged.get(it.url);
          merged.set(it.url, {
            ...prev,
            ...it,
            image: it.image || prev?.image || null,
            titleText: it.titleText || prev?.titleText || null,
            alt: it.alt || prev?.alt || null,
            text: it.text && it.text.length > (prev?.text?.length || 0) ? it.text : prev?.text,
          });
        }
      };

      await collect();
      if (merged.size === 0) {
        // возможно, не успел пройти челлендж — подождём и попробуем ещё раз
        await sleep(4000);
        await collect();
      }
      for (let step = 0; step < 40; step++) {
        const atBottom = await evaluate(
          'window.scrollY + window.innerHeight >= document.body.scrollHeight - 50',
        );
        if (atBottom) {
          await sleep(800);
          await collect();
          break;
        }
        await evaluate('window.scrollBy(0, 420)');
        await sleep(750);
        await collect();
      }
      await evaluate('window.scrollTo(0, 0)');
      return [...merged.values()];
    },
    /** Скачать страницу объявления изнутри браузера (антибот её уже пропустил). */
    async fetchText(url) {
      const expr = `fetch(${JSON.stringify(url)}, { credentials: 'include' })
        .then((r) => (r.ok ? r.text() : '')).catch(() => '')`;
      return evaluate(expr);
    },

    async close() {
      try {
        ws.close();
      } catch {}
      chrome.kill('SIGKILL');
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {}
    },
  };
}

const COLORS = [
  'Белый', 'Чёрный', 'Черный', 'Серебристый', 'Серый', 'Красный', 'Синий', 'Голубой',
  'Зелёный', 'Жёлтый', 'Бежевый', 'Коричневый', 'Бордовый', 'Вишнёвый', 'Оранжевый',
  'Фиолетовый', 'Золотистый', 'Розовый',
];

const RED_COLORS = new Set(['Красный', 'Бордовый', 'Вишнёвый']);

const TRANSMISSION = {
  Автомат: 'АКПП',
  Механика: 'МКПП',
  Вариатор: 'вариатор',
  Робот: 'робот',
};

const digits = (s) => Number(String(s).replace(/\D/g, '')) || null;

/** Разбор одной карточки из DOM Авто.ру в общий формат. */
export function parseCard(raw, regionName) {
  if (!raw?.url || !raw.text) return null;
  const id = (raw.url.match(/\/cars\/used\/sale\/[^/]+\/[^/]+\/(\d+)/) || [])[1];
  if (!id) return null;

  const clean = (s) => s.replace(/[\u00A0\u2007\u202F]/g, ' ').replace(/\s+/g, ' ').trim();
  const lines = raw.text.split('\n').map(clean).filter(Boolean);
  const find = (re) => lines.find((l) => re.test(l)) || '';

  const year = digits(find(/^(19|20)\d{2}$/));

  // Заголовок: сначала отдельный DOM-узел, потом alt картинки, потом эвристики
  let title = (raw.titleText || '').trim().split('\n')[0] || '';
  const altTitle = (raw.alt || '').split(',')[0].trim();
  const altMatch = altTitle.match(/^((?:19|20)\d{2})\s+(.+)$/);
  if (!title && altMatch) title = altMatch[2];
  if (!title) {
    // В карточке много служебных строк (бейджи, «Комплектация», «Ещё N фото») —
    // берём первую, которая похожа на название машины.
    const UI_NOISE =
      /^(Ещё \d+ фото|Только на Авто\.ру|История авто|Комплектация|Смотреть|Показать|Все предложения|Сохранить|Сравнить|В избранное|Поднять|Проверено|Гарантия)/i;
    const DRIVE = /^(Передний|Задний|Полный)\s+привод/i;
    title =
      lines.find(
        (l) =>
          l.length > 3 &&
          !UI_NOISE.test(l) &&
          !DRIVE.test(l) &&
          !/^\d[\d\s]*₽$/.test(l) &&
          !/^[\d\s]+км$/i.test(l) &&
          !/^(19|20)\d{2}$/.test(l) &&
          !COLORS.includes(l) &&
          !TRANSMISSION[l],
      ) || '';
  }
  if (!title) {
    // последний шанс — собрать из пути URL: /cars/used/sale/opel/astra/…
    const parts = (raw.url.match(/\/sale\/([^/]+)\/([^/]+)\//) || []).slice(1);
    title = parts.length === 2
      ? parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ')
      : 'Авто.ру';
  }
  const price = digits(find(/^\d[\d\s]*₽$/) || '');
  const mileage = digits(find(/^[\d\s]+км$/i));
  const engineLine = find(/л\.с\./);
  const engine = engineLine ? Number((engineLine.match(/([\d.,]+)\s*л,/) || [])[1]?.replace(',', '.')) : null;
  const power = engineLine ? digits((engineLine.match(/(\d+)\s*л\.с\./) || [])[1]) : null;
  const fuelLine = find(/^(бензин|дизель|гибрид|электро)/i);
  const transmissionLine = lines.find((l) => TRANSMISSION[l]);
  const driveLine = find(/(Передний|Задний|Полный)\s+привод/i);
  const colorLine = lines.find((l) => COLORS.includes(l));
  const isDealer = /Дилер/i.test(raw.text);

  const image = raw.image
    ? raw.image.startsWith('//')
      ? 'https:' + raw.image
      : raw.image
    : null;

  return {
    key: `autoru:${id}`,
    source: 'autoru',
    externalId: id,
    url: raw.url,
    title: year && !title.endsWith(String(year)) ? `${title}, ${year}` : title,
    year,
    price,
    subtitle: null,
    engine,
    power,
    fuel: fuelLine ? fuelLine.toLowerCase() : null,
    transmission: transmissionLine ? TRANSMISSION[transmissionLine] : null,
    drive: driveLine ? driveLine.replace(/\s+привод/i, '').toLowerCase() : null,
    mileage,
    city: regionName,
    seller: null,
    isDealer,
    sold: false,
    publishedHint: null,
    image,
    colorName: colorLine || null,
    isRed: RED_COLORS.has(colorLine),
  };
}

/** Все объявления со страницы выдачи. */
export function parsePage(rawItems, regionName) {
  return rawItems.map((r) => parseCard(r, regionName)).filter(Boolean);
}
