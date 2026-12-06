// Клиент Telegram Bot API поверх node:https.
//
// Зачем не fetch: у некоторых провайдеров api.telegram.org резолвится в IP,
// который просто чёрная дыра (TCP-таймаут), при этом другие IP Telegram
// отвечают нормально. Поэтому умеем принудительно ходить на конкретный IP,
// сохраняя правильный SNI/сертификат.
import https from 'node:https';

const FALLBACK_IPS = ['149.154.167.220', '149.154.167.221', '149.154.166.110', '149.154.166.111'];

let preferred = undefined; // undefined — ещё не знаем, null — обычный DNS, строка — IP

function once(ip, token, method, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const opts = {
      host: 'api.telegram.org',
      port: 443,
      path: `/bot${token}/${method}`,
      method: 'POST',
      servername: 'api.telegram.org',
      headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      timeout: timeoutMs,
    };
    if (ip) {
      opts.lookup = (_hostname, options, cb) => {
        // Node 20+ при options.all ждёт массив адресов
        if (options && options.all) cb(null, [{ address: ip, family: 4 }]);
        else cb(null, ip, 4);
      };
    }
    const req = https.request(opts, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function run(token, method, makeBody, headers) {
  const candidates = preferred
    ? [preferred, ...FALLBACK_IPS.filter((ip) => ip !== preferred)]
    : [null, ...FALLBACK_IPS];
  let lastErr;
  for (const ip of candidates) {
    try {
      const { status, data } = await once(ip, token, method, makeBody(), headers, ip ? 15000 : 7000);
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        throw new Error(`Не JSON от Telegram (HTTP ${status})`);
      }
      if (!json.ok) throw new Error(json.description || `Telegram HTTP ${status}`);
      preferred = ip;
      return json.result;
    } catch (e) {
      lastErr = e;
      // 400/401/403 — это не сеть, повторять по другим IP бессмысленно
      if (/unauthorized|not found|bad request|forbidden|too large|chat not found/i.test(e.message)) {
        throw e;
      }
    }
  }
  throw new Error(lastErr?.message || 'Telegram недоступен');
}

export function tgCall(token, method, payload = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  return run(token, method, () => body, { 'Content-Type': 'application/json' });
}

/** Загрузка файла (фото) через multipart/form-data. */
export async function tgUpload(token, method, fields, file) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  fd.append(file.field || 'photo', new Blob([file.buffer], { type: file.mime }), file.name || 'photo.jpg');
  // Сериализуем FormData локально: сеть не нужна, нужен только готовый body и boundary
  const req = new Request('https://api.telegram.org/', { method: 'POST', body: fd });
  const contentType = req.headers.get('content-type');
  const body = Buffer.from(await req.arrayBuffer());
  return run(token, method, () => body, { 'Content-Type': contentType });
}

/**
 * Альбом: несколько фото одним сообщением, у каждого своя подпись.
 * items: [{ buffer, mime, name, caption }]
 */
export async function tgMediaGroup(token, chatId, items) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  const media = [];
  items.forEach((it, i) => {
    const key = `p${i}`;
    fd.append(key, new Blob([it.buffer], { type: it.mime }), it.name || `${key}.jpg`);
    media.push({
      type: 'photo',
      media: `attach://${key}`,
      caption: it.caption,
      parse_mode: 'HTML',
    });
  });
  fd.append('media', JSON.stringify(media));

  const req = new Request('https://api.telegram.org/', { method: 'POST', body: fd });
  const contentType = req.headers.get('content-type');
  const body = Buffer.from(await req.arrayBuffer());
  return run(token, 'sendMediaGroup', () => body, { 'Content-Type': contentType });
}

export const tg = { call: tgCall, upload: tgUpload, mediaGroup: tgMediaGroup };
