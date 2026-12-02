// Pure helpers that turn raw sales / inventory / trade-in records into the numbers the
// dashboard shows. No React, no network: everything takes plain data (and an optional
// `now` / `timeZone`) so it can be unit-tested.

export const LOW_STOCK_THRESHOLD = 2;
export const SALES_WINDOW_DAYS = 30;

const pad = (n) => String(n).padStart(2, '0');

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const saleTotal = (s) => num(s?.total ?? s?.totalAmount);

const personName = (p, fallback) => {
  const name = `${p?.firstName || ''} ${p?.lastName || ''}`.trim();
  return name || fallback;
};

/** 'YYYY-MM-DD' for an instant, as seen in `timeZone` (browser zone when undefined). */
export function dayKey(value, timeZone) {
  const d = value instanceof Date ? value : new Date(value);
  if (value == null || Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/** Calendar arithmetic on day keys (done in UTC so DST never skips or repeats a day). */
export function shiftKey(key, deltaDays) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function weekdayOfKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
}

/** `n` consecutive day keys ending at `endKey`, oldest first. */
export function keyRange(endKey, n) {
  return Array.from({ length: n }, (_, i) => shiftKey(endKey, i - (n - 1)));
}

/** Fractional change vs a previous value; null when there is nothing to compare to. */
export function pctChange(current, previous) {
  if (!previous) return null;
  return (current - previous) / previous;
}

export function paymentGroup(method) {
  const m = String(method || '').toLowerCase();
  if (m.includes('card')) return 'Card';
  if (m === 'cash') return 'Cash';
  return 'Other';
}

const sortedBy = (rows, key) => [...rows].sort((a, b) => b[key] - a[key]);

/**
 * Sales-derived metrics. `sales` should cover at least the last 2 x 30 days; anything older
 * is ignored. `inventoryById` ({ [id]: { name, buyPrice } }) is optional and is used for
 * item names and the estimated gross profit.
 */
export function computeSalesMetrics(sales, { now = new Date(), timeZone, inventoryById = {} } = {}) {
  const todayKey = dayKey(now, timeZone);
  const keys60 = keyRange(todayKey, SALES_WINDOW_DAYS * 2);
  const keys30 = keys60.slice(SALES_WINDOW_DAYS);
  const prevKeys = keys60.slice(0, SALES_WINDOW_DAYS);
  const in30 = new Set(keys30);

  const byDay = new Map(keys60.map((k) => [k, { key: k, revenue: 0, count: 0 }]));
  const methods = new Map();
  const employees = new Map();
  const customers = new Map();
  const items = new Map();
  let grossProfit30 = 0;
  let costedRevenue30 = 0;

  for (const s of sales || []) {
    const k = dayKey(s.saleDate, timeZone);
    if (!k || !byDay.has(k)) continue;
    const total = saleTotal(s);
    const bucket = byDay.get(k);
    bucket.revenue += total;
    bucket.count += 1;
    if (!in30.has(k)) continue;

    const group = paymentGroup(s.paymentMethod);
    const m = methods.get(group) || { label: group, revenue: 0, count: 0 };
    m.revenue += total;
    m.count += 1;
    methods.set(group, m);

    const empKey = s.userId ?? 'unknown';
    const e = employees.get(empKey) || {
      id: empKey,
      label: s.user ? personName(s.user, `Staff #${empKey}`) : 'Unassigned',
      revenue: 0,
      count: 0,
    };
    e.revenue += total;
    e.count += 1;
    employees.set(empKey, e);

    const c = customers.get(s.customerId) || {
      id: s.customerId,
      label: s.customerName || personName(s.customer, `Customer #${s.customerId}`),
      revenue: 0,
      count: 0,
    };
    c.revenue += total;
    c.count += 1;
    customers.set(s.customerId, c);

    for (const it of s.items || []) {
      const qty = num(it.quantity);
      const lineTotal = num(it.totalPrice ?? qty * num(it.unitPrice));
      const inv = inventoryById[it.inventoryItemId];
      const row = items.get(it.inventoryItemId) || {
        id: it.inventoryItemId,
        label: it.inventoryItem?.name || inv?.name || `Item #${it.inventoryItemId}`,
        units: 0,
        revenue: 0,
      };
      row.units += qty;
      row.revenue += lineTotal;
      items.set(it.inventoryItemId, row);
      // Profit is only counted on lines whose cost we actually know (no guessing).
      if (inv && inv.buyPrice != null) {
        grossProfit30 += lineTotal - qty * num(inv.buyPrice);
        costedRevenue30 += lineTotal;
      }
    }
  }

  const sum = (keys, field) => keys.reduce((acc, k) => acc + byDay.get(k)[field], 0);
  const revenue30 = sum(keys30, 'revenue');
  const count30 = sum(keys30, 'count');
  const revenuePrev30 = sum(prevKeys, 'revenue');
  const countPrev30 = sum(prevKeys, 'count');
  const avgTicket30 = count30 ? revenue30 / count30 : 0;
  const avgTicketPrev30 = countPrev30 ? revenuePrev30 / countPrev30 : 0;

  const today = byDay.get(todayKey);
  const yesterday = byDay.get(shiftKey(todayKey, -1));
  const sameDayLastWeek = byDay.get(shiftKey(todayKey, -7));

  // Average revenue per weekday over the whole 60-day window (so Mondays aren't over-weighted).
  const dowTotals = Array(7).fill(0);
  const dowDays = Array(7).fill(0);
  for (const k of keys60) {
    const wd = weekdayOfKey(k);
    dowTotals[wd] += byDay.get(k).revenue;
    dowDays[wd] += 1;
  }
  const dowAverages = dowTotals.map((t, wd) => ({ weekday: wd, average: dowDays[wd] ? t / dowDays[wd] : 0 }));

  const totalMethodRevenue = [...methods.values()].reduce((a, m) => a + m.revenue, 0);
  const paymentMix = ['Card', 'Cash', 'Other']
    .filter((g) => methods.has(g))
    .map((g) => ({ ...methods.get(g), share: totalMethodRevenue ? methods.get(g).revenue / totalMethodRevenue : 0 }));

  const itemSales = {};
  for (const row of items.values()) itemSales[row.id] = row;

  return {
    todayKey,
    daily: keys30.map((k) => byDay.get(k)),
    today,
    yesterday,
    sameDayLastWeek,
    revenue30,
    revenuePrev30,
    revenueChange: pctChange(revenue30, revenuePrev30),
    count30,
    countPrev30,
    avgTicket30,
    avgTicketChange: pctChange(avgTicket30, avgTicketPrev30),
    grossProfit30,
    grossMargin30: costedRevenue30 ? grossProfit30 / costedRevenue30 : null,
    paymentMix,
    dowAverages,
    topSellers: sortedBy([...items.values()], 'units').slice(0, 5),
    topCustomers: sortedBy([...customers.values()], 'revenue').slice(0, 5),
    employees: sortedBy([...employees.values()], 'revenue').slice(0, 5),
    itemSales,
  };
}

/** Stock levels, stock value, and what is / isn't moving. `itemSales` comes from computeSalesMetrics. */
export function computeInventoryMetrics(inventory, itemSales = {}) {
  const list = Array.isArray(inventory) ? inventory : [];
  let units = 0;
  let costValue = 0;
  let retailValue = 0;
  const outOfStock = [];
  const lowStock = [];
  const slowMovers = [];

  for (const it of list) {
    const qty = Math.max(0, num(it.quantity));
    const name = it.name || `Item #${it.id}`;
    const sold = itemSales[it.id]?.units || 0;
    units += qty;
    costValue += qty * num(it.buyPrice);
    retailValue += qty * num(it.sellPrice);
    const row = { id: it.id, name, quantity: qty, sold30: sold, category: it.category };
    if (qty === 0) outOfStock.push(row);
    else if (qty <= LOW_STOCK_THRESHOLD) lowStock.push(row);
    if (qty > 0 && sold === 0) slowMovers.push({ ...row, tiedUp: qty * num(it.sellPrice) });
  }

  // Things that actually sell and are nearly gone come first.
  const urgency = (a, b) => b.sold30 - a.sold30 || a.quantity - b.quantity || a.name.localeCompare(b.name);
  return {
    itemCount: list.length,
    units,
    costValue,
    retailValue,
    potentialProfit: retailValue - costValue,
    outOfStock: [...outOfStock].sort(urgency),
    lowStock: [...lowStock].sort(urgency),
    slowMovers: sortedBy(slowMovers, 'tiedUp').slice(0, 5),
  };
}

/** Trade-in activity over the last 30 days, plus drafts still waiting. */
export function computeTradeInMetrics(tradeIns, { now = new Date(), timeZone } = {}) {
  const list = Array.isArray(tradeIns) ? tradeIns : [];
  const in30 = new Set(keyRange(dayKey(now, timeZone), SALES_WINDOW_DAYS));
  let completed = 0;
  let rejected = 0;
  let accepted = 0;
  let cash = 0;
  let storeCredit = 0;
  let itemsAcquired = 0;
  let drafts = 0;

  for (const t of list) {
    if (t.status === 'draft') drafts += 1;
    const k = dayKey(t.createdAt, timeZone);
    if (!k || !in30.has(k)) continue;
    if (t.status === 'rejected') rejected += 1;
    if (t.status !== 'completed') continue;
    completed += 1;
    const value = num(t.totalAcceptedValue);
    accepted += value;
    itemsAcquired += (t.items || []).length;
    if (t.paymentType === 'store_credit') storeCredit += value;
    else cash += value;
  }

  return { completed, rejected, drafts, accepted, cash, storeCredit, itemsAcquired };
}

/**
 * One newest-first feed of sales and completed/rejected trade-ins.
 * `customerNames` maps customerId -> display name (trade-ins only carry the id).
 */
export function buildActivityFeed({ sales = [], tradeIns = [], customerNames = {} } = {}) {
  const feed = [];

  for (const s of sales) {
    const at = new Date(s.saleDate);
    if (Number.isNaN(at.getTime())) continue;
    const lines = s.items || [];
    const first = lines[0]?.inventoryItem?.name || (lines[0] ? `Item #${lines[0].inventoryItemId}` : 'Sale');
    const more = lines.length > 1 ? ` +${lines.length - 1} more` : '';
    feed.push({
      type: 'sale',
      id: `sale-${s.id}`,
      at,
      title: s.customerName || personName(s.customer, customerNames[s.customerId] || `Customer #${s.customerId}`),
      detail: `${first}${more}`,
      meta: [paymentGroup(s.paymentMethod), s.user ? personName(s.user, '') : ''].filter(Boolean).join(' · '),
      amount: saleTotal(s),
    });
  }

  for (const t of tradeIns) {
    if (t.status === 'draft') continue;
    const at = new Date(t.completedAt || t.createdAt);
    if (Number.isNaN(at.getTime())) continue;
    const n = (t.items || []).length;
    feed.push({
      type: 'tradeIn',
      id: `tradein-${t.id}`,
      at,
      title: customerNames[t.customerId] || (t.customerId ? `Customer #${t.customerId}` : 'Trade-in'),
      detail: `Trade-in: ${n} item${n === 1 ? '' : 's'}${t.status === 'rejected' ? ' (rejected)' : ''}`,
      meta: t.paymentType === 'store_credit' ? 'Store credit' : t.paymentType === 'cash' ? 'Cash' : '',
      amount: t.status === 'rejected' ? 0 : num(t.totalAcceptedValue),
      rejected: t.status === 'rejected',
    });
  }

  return feed.sort((a, b) => b.at - a.at);
}
