// Отправка в Telegram: одиночные карточки и подборки красных машин.
// Токен/чат берутся из config.json / secrets.json или из env: TG_TOKEN, TG_CHAT_ID.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tgCall, tgUpload, tgMediaGroup } from './tg.mjs';
import { ROOT } from './config.mjs';

// Журнал отправок: чтобы всегда можно было показать, что и когда ушло в Telegram
function logSend(kind, messageIds, note = '', chat = '') {
  try {
    const dir = join(ROOT, 'data');
    mkdirSync(dir, { recursive: true });
    const line = `${new Date().toISOString()}\t${kind}\t${chat}\t${[].concat(messageIds).join(',')}\t${note}\n`;
    appendFileSync(join(dir, 'telegram.log'), line);
  } catch {}
}

const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const money = (n) => (n == null ? '—' : `${n.toLocaleString('ru-RU')} ₽`);
const km = (n) => (n == null ? '—' : `${n.toLocaleString('ru-RU')} км`);

/** Короткая строка характеристик: 1.6 л · АКПП · 92 747 км · Нижний Новгород */
export function briefSpec(l) {
  return [
    l.engine ? `${l.engine} л${l.power ? ` (${l.power} л.с.)` : ''}` : null,
    l.transmission,
    l.mileage ? km(l.mileage) : null,
    l.city,
  ].filter(Boolean).join(' · ');
}

export function formatListing(l) {
  const tech = [briefSpec(l), l.drive].filter(Boolean).join(' · ');
  const src = l.source === 'autoru' ? 'Авто.ру' : 'Дром';
  const place = `${l.isDealer ? 'дилер' : 'частник'} · ${src}` + (l.seller ? ` · ${l.seller}` : '');
  return [
    `${l.isRed ? '🔴 ' : ''}<b>${esc(l.title)}</b> — ${money(l.price)}`,
    tech ? esc(tech) : null,
    place ? esc(place) : null,
    `<a href="${esc(l.url)}">Открыть на Дроме</a>`,
  ].filter(Boolean).join('\n');
}

/** Подборка: один пост со списком машин и ссылками. */
export function formatDigest(items, price) {
  const range = price ? `${money(price.min)} – ${money(price.max)}` : '';
  const head = `🔴 <b>Красные машины</b>${range ? ` · ${range}` : ''}`;
  const rows = items.map((l, i) => {
    const spec = [
      l.engine ? `${l.engine} л${l.power ? ` (${l.power} л.с.)` : ''}` : null,
      l.transmission,
      l.mileage ? km(l.mileage) : null,
      l.city,
    ].filter(Boolean).join(' · ');
    return `${i + 1}. <a href="${esc(l.url)}">${esc(l.title)}</a> — <b>${money(l.price)}</b>\n   ${esc(spec)}`;
  });
  return [head, '', ...rows].join('\n');
}

/** Подпись под фото внутри альбома (лимит Telegram — 1024 символа). */
export function formatCardCaption(l) {
  const spec = briefSpec(l);
  const seller = `${l.is_dealer ? 'дилер' : 'частник'} · ${l.source === 'autoru' ? 'Авто.ру' : 'Дром'}`;
  return [
    `🔴 <b>${esc(l.title)}</b> — ${money(l.price)}`,
    esc(spec),
    esc(seller),
    `<a href="${esc(l.url)}">Открыть на Дроме</a>`,
  ].join('\n');
}

// Дром не отдаёт картинки серверам Telegram по прямой ссылке,
// поэтому скачиваем фото сами и грузим файлом.
async function downloadImage(url) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
        Referer: 'https://auto.drom.ru/',
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 2000 || buffer.length > 4.5 * 1024 * 1024) return null;
    return { buffer, mime: res.headers.get('content-type') || 'image/jpeg', name: 'car.jpg' };
  } catch {
    return null;
  }
}

export function makeNotifier(cfg, overrideChats) {
  const token = process.env.TG_TOKEN || cfg?.telegram?.token || '';
  // Получателей может быть несколько: личка Олеси, твоя личка, группа.
  const chatIds = Array.isArray(overrideChats) && overrideChats.length
    ? overrideChats.map(String)
    : [
        ...new Set(
          [
            cfg?.telegram?.chatId,
            process.env.TG_CHAT_ID,
            ...(cfg?.telegram?.chatIds || []),
          ]
            .filter(Boolean)
            .map(String),
        ),
      ];
  let broken = false;

  const fail = (e) => {
    console.error(`  ! Telegram: ${e.message}`);
    if (/fetch failed|ETIMEDOUT|ENOTFOUND|timeout|недоступен/i.test(e.message)) {
      broken = true;
      console.error('  ! Telegram недоступен с этой машины. Проверь сеть или запусти на VPS.');
    }
    return false;
  };

  const sendText = async (text, note = '', chat = '') => {
    const msg = await tgCall(token, 'sendMessage', {
      chat_id: chat,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
    logSend('text', msg.message_id, note, chat);
    return true;
  };

  const sendWithPhoto = async (text, imageUrl, note = '', chat = '') => {
    if (imageUrl) {
      const img = await downloadImage(imageUrl);
      if (img) {
        try {
          const msg = await tgUpload(token, 'sendPhoto', { chat_id: chat, caption: text, parse_mode: 'HTML' }, img);
          logSend('photo', msg.message_id, note, chat);
          return true;
        } catch {
          // фото не прошло — отправим текстом
        }
      }
    }
    return sendText(text, note, chat);
  };

  const eachChat = async (fn, note = '') => {
    let okCount = 0;
    for (const chat of chatIds) {
      try {
        if (await fn(chat)) okCount++;
      } catch (e) {
        fail(e);
      }
    }
    return okCount > 0;
  };

  return {
    enabled: Boolean(token && chatIds.length),
    chats: chatIds,

    /** Одна карточка (используется для --notify-first и ручных тестов). */
    async send(l) {
      if (!token || !chatIds.length || broken) return false;
      return eachChat((chat) => sendWithPhoto(formatListing(l), l.image, l.title, chat));
    },

    /** Подборка: альбом с фото + текстом те, у кого фото не нашлось. */
    async sendDigest(items, price) {
      if (!token || !chatIds.length || broken || !items.length) return false;

      const photos = [];
      const noPhoto = [];
      for (const l of items) {
        const img = l.image ? await downloadImage(l.image) : null;
        if (img) photos.push({ ...img, caption: formatCardCaption(l) });
        else noPhoto.push(l);
      }

      const line = (l) => {
        const spec = [l.engine ? `${l.engine} л` : null, l.transmission, l.mileage ? km(l.mileage) : null, l.city]
          .filter(Boolean).join(' · ');
        return `• <a href="${esc(l.url)}">${esc(l.title)}</a> — <b>${money(l.price)}</b>\n   ${esc(spec)}`;
      };

      if (photos.length >= 2) {
        const ok = await eachChat(async (chat) => {
          const msgs = await tgMediaGroup(token, chat, photos);
          logSend('album', msgs.map((m) => m.message_id).join(','), `group ${msgs[0]?.media_group_id}`, chat);
          console.log(`  → альбом (${photos.length} фото) в чат ${chat}`);
          if (noPhoto.length) {
            await sendText('🔴 Ещё из подборки:\n\n' + noPhoto.map(line).join('\n'), '', chat);
          }
          return true;
        });
        return ok;
      }

      console.log('  → фото не собрались, отправляю текстом');
      return eachChat((chat) => sendText(formatDigest(items, price), '', chat));
    },
  };
}
