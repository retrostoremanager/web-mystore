import { describe, it, expect } from 'vitest';
import {
  buildActivityFeed,
  computeInventoryMetrics,
  computeSalesMetrics,
  computeTradeInMetrics,
  dayKey,
  keyRange,
  paymentGroup,
  pctChange,
  shiftKey,
  weekdayOfKey,
} from './dashboardMetrics';

const TZ = 'UTC';
// Tuesday 2026-12-01, midday UTC
const NOW = new Date('2026-12-01T12:00:00Z');

const sale = (id, key, total, extra = {}) => ({
  id,
  saleDate: `${key}T15:00:00Z`,
  total,
  customerId: extra.customerId ?? 1,
  paymentMethod: 'Cash',
  items: [],
  ...extra,
});

describe('day key helpers', () => {
  it('formats a day key in the requested time zone', () => {
    // 02:00 UTC on Dec 1 is still Nov 30 in New York
    expect(dayKey('2026-12-01T02:00:00Z', 'America/New_York')).toBe('2026-11-30');
    expect(dayKey('2026-12-01T02:00:00Z', 'UTC')).toBe('2026-12-01');
    expect(dayKey(null, 'UTC')).toBeNull();
    expect(dayKey('not a date', 'UTC')).toBeNull();
  });

  it('shifts keys across month and year boundaries', () => {
    expect(shiftKey('2026-12-01', -1)).toBe('2026-11-30');
    expect(shiftKey('2026-01-01', -1)).toBe('2025-12-31');
    expect(shiftKey('2026-02-27', 3)).toBe('2026-03-02');
  });

  it('builds an oldest-first range ending at the given key', () => {
    expect(keyRange('2026-12-01', 3)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    expect(weekdayOfKey('2026-12-01')).toBe(2); // Tuesday
  });

  it('does not repeat or skip a day across a DST change', () => {
    const keys = keyRange('2026-11-02', 10); // US clocks fall back on 2026-11-01
    expect(new Set(keys).size).toBe(10);
  });
});

describe('pctChange and paymentGroup', () => {
  it('returns null with no previous value', () => {
    expect(pctChange(50, 0)).toBeNull();
    expect(pctChange(150, 100)).toBeCloseTo(0.5);
    expect(pctChange(50, 100)).toBeCloseTo(-0.5);
  });

  it('groups payment methods the way checkout names them', () => {
    expect(paymentGroup('Credit/debit card')).toBe('Card');
    expect(paymentGroup('Card')).toBe('Card');
    expect(paymentGroup('Cash')).toBe('Cash');
    expect(paymentGroup('Other')).toBe('Other');
    expect(paymentGroup(undefined)).toBe('Other');
  });
});

describe('computeSalesMetrics', () => {
  const inventoryById = { 10: { name: 'Chrono Trigger', buyPrice: 40 }, 11: { name: 'SNES Controller', buyPrice: 10 } };
  const sales = [
    // today
    sale(1, '2026-12-01', 100, {
      userId: 5,
      user: { firstName: 'Sam', lastName: 'Rivera' },
      customer: { firstName: 'Alex', lastName: 'Morgan' },
      paymentMethod: 'Credit/debit card',
      items: [{ inventoryItemId: 10, quantity: 1, unitPrice: 100, totalPrice: 100 }],
    }),
    // yesterday and same weekday last week
    sale(2, '2026-11-30', 50, { customerId: 2, items: [{ inventoryItemId: 11, quantity: 2, unitPrice: 25, totalPrice: 50 }] }),
    sale(3, '2026-11-24', 20, { customerId: 2 }),
    // previous 30-day window (31..60 days ago)
    sale(4, '2026-10-10', 80),
    // outside both windows: ignored
    sale(5, '2026-08-01', 9999),
  ];
  const m = computeSalesMetrics(sales, { now: NOW, timeZone: TZ, inventoryById });

  it('buckets today, yesterday and the same weekday last week', () => {
    expect(m.todayKey).toBe('2026-12-01');
    expect(m.today).toMatchObject({ revenue: 100, count: 1 });
    expect(m.yesterday).toMatchObject({ revenue: 50, count: 1 });
    expect(m.sameDayLastWeek).toMatchObject({ revenue: 20, count: 1 });
  });

  it('sums the last 30 days against the 30 before, ignoring older sales', () => {
    expect(m.daily).toHaveLength(30);
    expect(m.revenue30).toBe(170);
    expect(m.count30).toBe(3);
    expect(m.revenuePrev30).toBe(80);
    expect(m.revenueChange).toBeCloseTo((170 - 80) / 80);
    expect(m.avgTicket30).toBeCloseTo(170 / 3);
  });

  it('estimates gross profit only on items with a known cost', () => {
    // (100 - 40) + (50 - 2 * 10) = 90, on 150 of costed revenue
    expect(m.grossProfit30).toBe(90);
    expect(m.grossMargin30).toBeCloseTo(90 / 150);
  });

  it('ranks top sellers, customers and team members', () => {
    // ranked by units sold, so the 2 controllers outrank the single (pricier) game
    expect(m.topSellers[0]).toMatchObject({ label: 'SNES Controller', units: 2 });
    expect(m.topSellers[1]).toMatchObject({ label: 'Chrono Trigger', units: 1 });
    expect(m.topCustomers[0]).toMatchObject({ label: 'Alex Morgan', revenue: 100, count: 1 });
    expect(m.employees[0]).toMatchObject({ label: 'Sam Rivera', revenue: 100 });
    expect(m.employees.some((e) => e.label === 'Unassigned')).toBe(true);
  });

  it('splits revenue by payment method', () => {
    const card = m.paymentMix.find((p) => p.label === 'Card');
    const cash = m.paymentMix.find((p) => p.label === 'Cash');
    expect(card.revenue).toBe(100);
    expect(cash.revenue).toBe(70);
    expect(card.share + cash.share).toBeCloseTo(1);
  });

  it('is safe on no sales', () => {
    const empty = computeSalesMetrics([], { now: NOW, timeZone: TZ });
    expect(empty.revenue30).toBe(0);
    expect(empty.avgTicket30).toBe(0);
    expect(empty.revenueChange).toBeNull();
    expect(empty.grossMargin30).toBeNull();
    expect(empty.paymentMix).toEqual([]);
    expect(empty.topSellers).toEqual([]);
  });
});

describe('computeInventoryMetrics', () => {
  const inventory = [
    { id: 1, name: 'Plenty', quantity: 10, buyPrice: 5, sellPrice: 10 },
    { id: 2, name: 'Nearly gone, popular', quantity: 1, buyPrice: 20, sellPrice: 40 },
    { id: 3, name: 'Nearly gone, quiet', quantity: 2, buyPrice: 20, sellPrice: 40 },
    { id: 4, name: 'Sold out', quantity: 0, buyPrice: 5, sellPrice: 9 },
    { id: 5, name: 'Dust collector', quantity: 3, buyPrice: 50, sellPrice: 100 },
  ];
  const itemSales = { 1: { units: 4 }, 2: { units: 6 } };
  const m = computeInventoryMetrics(inventory, itemSales);

  it('totals units and stock value', () => {
    expect(m.itemCount).toBe(5);
    expect(m.units).toBe(16);
    expect(m.costValue).toBe(10 * 5 + 20 + 40 + 0 + 150);
    expect(m.retailValue).toBe(100 + 40 + 80 + 0 + 300);
    expect(m.potentialProfit).toBe(m.retailValue - m.costValue);
  });

  it('separates out-of-stock from low and puts sellers first', () => {
    expect(m.outOfStock.map((i) => i.name)).toEqual(['Sold out']);
    expect(m.lowStock.map((i) => i.name)).toEqual(['Nearly gone, popular', 'Nearly gone, quiet']);
  });

  it('finds slow movers by cash tied up', () => {
    expect(m.slowMovers.map((i) => i.name)).toEqual(['Dust collector', 'Nearly gone, quiet']);
    expect(m.slowMovers[0].tiedUp).toBe(300);
  });

  it('is safe on missing inventory', () => {
    expect(computeInventoryMetrics(undefined).units).toBe(0);
  });
});

describe('computeTradeInMetrics', () => {
  const tradeIns = [
    { id: 1, status: 'completed', paymentType: 'cash', totalAcceptedValue: 30, createdAt: '2026-11-20T10:00:00Z', items: [{}, {}] },
    { id: 2, status: 'completed', paymentType: 'store_credit', totalAcceptedValue: 45, createdAt: '2026-11-25T10:00:00Z', items: [{}] },
    { id: 3, status: 'rejected', totalAcceptedValue: 0, createdAt: '2026-11-26T10:00:00Z', items: [{}] },
    { id: 4, status: 'draft', createdAt: '2026-11-27T10:00:00Z', items: [] },
    { id: 5, status: 'completed', paymentType: 'cash', totalAcceptedValue: 500, createdAt: '2026-08-01T10:00:00Z', items: [{}] },
  ];
  it('summarizes the last 30 days and counts open drafts', () => {
    const m = computeTradeInMetrics(tradeIns, { now: NOW, timeZone: TZ });
    expect(m).toMatchObject({
      completed: 2,
      rejected: 1,
      drafts: 1,
      accepted: 75,
      cash: 30,
      storeCredit: 45,
      itemsAcquired: 3,
    });
  });
});

describe('buildActivityFeed', () => {
  it('merges sales and trade-ins newest first and skips drafts', () => {
    const feed = buildActivityFeed({
      sales: [
        {
          id: 1,
          saleDate: '2026-12-01T10:00:00Z',
          total: 25,
          customer: { firstName: 'Alex', lastName: 'Morgan' },
          paymentMethod: 'Cash',
          items: [{ inventoryItemId: 9, inventoryItem: { name: 'Tetris' } }, { inventoryItemId: 8 }],
        },
      ],
      tradeIns: [
        { id: 2, status: 'completed', customerId: 3, totalAcceptedValue: 12, createdAt: '2026-12-01T11:00:00Z', paymentType: 'store_credit', items: [{}] },
        { id: 3, status: 'draft', customerId: 3, createdAt: '2026-12-01T12:00:00Z', items: [] },
      ],
      customerNames: { 3: 'Riley Chen' },
    });
    expect(feed.map((f) => f.id)).toEqual(['tradein-2', 'sale-1']);
    expect(feed[0]).toMatchObject({ title: 'Riley Chen', detail: 'Trade-in: 1 item', meta: 'Store credit', amount: 12 });
    expect(feed[1]).toMatchObject({ title: 'Alex Morgan', detail: 'Tetris +1 more', amount: 25 });
  });
});
