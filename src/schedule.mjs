// Расписание проходов: «каждые N минут, но только с 8 до 21».
// Проходы привязаны к сетке слотов от начала окна: 8:00, 11:00, 14:00, 17:00, 20:00.

export const inWindow = (d, fromHour, toHour) => {
  const h = d.getHours();
  return h >= fromHour && h < toHour;
};

const atHour = (d, hour) => {
  const t = new Date(d);
  t.setHours(hour, 0, 0, 0);
  return t;
};

export function nextRunAt(now, intervalMin, fromHour, toHour) {
  // Слоты отсчитываются от начала окна в текущие сутки
  const start = atHour(now, fromHour);
  const step = intervalMin * 60_000;
  const sinceStart = Math.floor((now.getTime() - start.getTime()) / step);
  let next = new Date(start.getTime() + (sinceStart + 1) * step);

  if (next.getHours() >= toHour || next.getHours() < fromHour) {
    // выпали за окно (бывает вечером и ночью) — переносим на утро
    next = atHour(next, fromHour);
    if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
    next.setHours(fromHour, 0, 0, 0);
  }
  return next;
}
