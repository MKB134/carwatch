// Логика панели: фильтры, карточки, звёздочки, запуск скана.
const $ = (id) => document.getElementById(id);

const state = { items: [], total: 0, limit: 60, scanTimer: null };

const money = (n) => (n == null ? '—' : n.toLocaleString('ru-RU') + ' ₽');
const km = (n) => (n == null ? '—' : n.toLocaleString('ru-RU') + ' км');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
};

/* ── загрузка данных ─────────────────────────────────── */

async function loadMeta() {
  const m = await fetch('/api/meta').then((r) => r.json());
  const fill = (sel, values, allLabel) => {
    sel.innerHTML = `<option value="">${allLabel}</option>` +
      values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  };
  fill($('f-model'), m.models, 'Все модели');
  fill($('f-region'), m.regions, 'Все регионы');
}

async function loadStats() {
  const s = await fetch('/api/stats').then((r) => r.json());
  const last = s.lastRun
    ? new Date(s.lastRun).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : 'ещё не было';
  $('stats').innerHTML = `
    <div class="stat"><b>${s.total}</b><span>в продаже</span></div>
    <div class="stat hot"><b>${s.red}</b><span>красных</span></div>
    <div class="stat"><b>${s.private}</b><span>частников</span></div>
    <div class="stat"><b>${s.fresh}</b><span>новых за сутки</span></div>
    <div class="stat"><b>${s.starred}</b><span>в избранном</span></div>
    <div class="stat"><b style="font-size:14px">${last}</b><span>последний скан</span></div>`;
}

function readFilters() {
  const f = {
    model: $('f-model').value,
    region: $('f-region').value,
    min: $('f-min').value,
    max: $('f-max').value,
    mileageMax: $('f-mileage').value,
    yearFrom: $('f-year').value,
    red: $('f-red').checked,
    private: $('f-private').checked,
    starred: $('f-starred').checked,
    q: $('f-q').value.trim(),
    sort: $('f-sort').value,
  };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) {
    if (v === true) qs.set(k, '1');
    else if (v) qs.set(k, v);
  }
  return qs;
}

async function loadListings({ append = false } = {}) {
  const qs = readFilters();
  qs.set('limit', state.limit);
  qs.set('offset', append ? state.items.length : 0);

  const data = await fetch(`/api/listings?${qs}`).then((r) => r.json());
  state.total = data.total;
  state.items = append ? state.items.concat(data.items) : data.items;

  render();
}

/* ── отрисовка ───────────────────────────────────────── */

function specs(l) {
  return [
    l.engine ? `${l.engine} л${l.power ? ` (${l.power} л.с.)` : ''}` : null,
    l.transmission,
    l.mileage ? km(l.mileage) : null,
    l.drive,
    l.year,
  ].filter(Boolean).join(' · ');
}

function card(l) {
  const dropped = l.last_price && l.price && l.last_price > l.price;
  const media = l.image
    ? `<img src="${esc(l.image)}" alt="" loading="lazy" onerror="this.remove()" />`
    : '';
  return `
    <article class="card" data-key="${esc(l.key)}">
      <div class="card-media">
        ${media}
        <div class="noimg">🚗</div>
        ${l.is_red ? '<span class="badge red">🔴 красный</span>' : ''}
        ${l.sold ? '<span class="badge deal">снят с продажи</span>' : ''}
        <div class="card-tools">
          <button class="icon-btn ${l.starred ? 'on' : ''}" data-act="star" title="В избранное">★</button>
          <button class="icon-btn" data-act="send" title="Отправить в бота">📨</button>
          <button class="icon-btn" data-act="hide" title="Скрыть из выдачи">✕</button>
        </div>
      </div>
      <div class="card-body">
        <div class="card-top">
          <div class="card-title">
            <a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>
          </div>
          <div class="price">${money(l.price)}${dropped ? `<s>${money(l.last_price)}</s>` : ''}</div>
        </div>
        <div class="specs">${esc(specs(l))}</div>
        <div class="meta">
          <span>${esc(l.city || '—')}</span>
          <span class="meta-right">
            <span class="src">${l.source === 'autoru' ? 'Авто.ру' : 'Дром'}</span>
            <span class="seller ${l.is_dealer ? 'dealer' : ''}">${l.is_dealer ? 'дилер' : 'частник'}</span>
          </span>
        </div>
      </div>
    </article>`;
}

function render() {
  $('grid').innerHTML = state.items.map(card).join('');
  $('empty').hidden = state.items.length > 0;
  $('count').textContent =
    state.total > 0
      ? `${state.items.length} из ${state.total} ${plural(state.total, 'объявления', 'объявлений', 'объявлений')}`
      : '';
  $('more').hidden = state.items.length >= state.total;
}

/* ── действия с карточкой ────────────────────────────── */

async function flag(key, name, value) {
  await fetch('/api/flag', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, flag: name, value }),
  });
}

$('grid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const cardEl = btn.closest('.card');
  const key = cardEl.dataset.key;
  const item = state.items.find((l) => l.key === key);
  if (!item) return;

  if (btn.dataset.act === 'star') {
    item.starred = item.starred ? 0 : 1;
    btn.classList.toggle('on', Boolean(item.starred));
    await flag(key, 'starred', item.starred);
    loadStats();
    toast(item.starred ? 'В избранном' : 'Убрано из избранного');
  } else if (btn.dataset.act === 'send') {
    btn.disabled = true;
    try {
      const res = await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key }),
      });
      const data = await res.json();
      toast(data.ok ? `📨 Отправлено: ${item.title}` : `Не отправлено: ${data.error || 'ошибка'}`);
    } catch {
      toast('Не отправлено: сервер недоступен');
    }
    btn.disabled = false;
  } else {
    await flag(key, 'hidden', 1);
    cardEl.style.transition = 'opacity .18s, transform .18s';
    cardEl.style.opacity = '0';
    cardEl.style.transform = 'scale(.97)';
    setTimeout(() => {
      state.items = state.items.filter((l) => l.key !== key);
      state.total = Math.max(0, state.total - 1);
      render();
      loadStats();
    }, 180);
    toast('Скрыто');
  }
});

/* ── скан ────────────────────────────────────────────── */

async function pollScan() {
  const st = await fetch('/api/scan/status').then((r) => r.json());
  const el = $('scan-status');
  if (st.running) {
    const last = (st.log.join('').trim().split('\n').pop() || '').trim();
    el.textContent = 'Сканирую… ' + last.slice(0, 60);
    el.classList.add('busy');
    return;
  }
  clearInterval(state.scanTimer);
  state.scanTimer = null;
  el.classList.remove('busy');
  $('scan-btn').disabled = false;
  el.textContent = st.error ? 'Ошибка: ' + st.error : 'Готово';
  if (st.error) console.error(st.log.join(''));
  await Promise.all([loadStats(), loadListings()]);
  setTimeout(() => { if (!state.scanTimer) el.textContent = ''; }, 6000);
}

$('scan-btn').addEventListener('click', async () => {
  $('scan-btn').disabled = true;
  $('scan-status').textContent = 'Запускаю…';
  $('scan-status').classList.add('busy');
  const res = await fetch('/api/scan', { method: 'POST' });
  if (res.status === 409) toast('Скан уже идёт');
  state.scanTimer = setInterval(pollScan, 2000);
  setTimeout(pollScan, 500);
});

/* ── фильтры ─────────────────────────────────────────── */

let timer = null;
const debounced = () => {
  clearTimeout(timer);
  timer = setTimeout(() => loadListings(), 220);
};

for (const id of ['f-model', 'f-region', 'f-min', 'f-max', 'f-mileage', 'f-year', 'f-sort']) {
  $(id).addEventListener('input', debounced);
  $(id).addEventListener('change', debounced);
}
for (const id of ['f-red', 'f-private', 'f-starred']) {
  $(id).addEventListener('change', () => loadListings());
}
$('f-q').addEventListener('input', debounced);

$('toggle-filters').addEventListener('click', () => {
  const body = $('filter-body');
  const closed = body.classList.toggle('collapsed');
  $('toggle-filters').textContent = closed ? 'фильтры' : 'свернуть';
});

$('reset').addEventListener('click', () => {
  $('f-model').value = '';
  $('f-region').value = '';
  $('f-min').value = '500000';
  $('f-max').value = '700000';
  $('f-mileage').value = '';
  $('f-year').value = '';
  $('f-red').checked = false;
  $('f-private').checked = false;
  $('f-starred').checked = false;
  $('f-q').value = '';
  $('f-sort').value = 'new';
  loadListings();
});

$('more').addEventListener('click', () => loadListings({ append: true }));

/* ── тост ────────────────────────────────────────────── */

function toast(text) {
  let el = document.querySelector('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 1800);
}

await loadMeta();
await Promise.all([loadStats(), loadListings()]);
