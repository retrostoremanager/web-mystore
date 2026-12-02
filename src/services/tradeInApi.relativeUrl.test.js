import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getTradeIns } from './tradeInApi';

// Local dev uses a relative API URL ("/api") that Vite proxies to the Functions host.
vi.mock('../config', () => ({
  default: { apiUrl: '/api' },
}));

describe('getTradeIns with a relative API URL', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: () => Promise.resolve(JSON.stringify({ success: true, data: [] })),
    });
  });

  it('builds a valid URL instead of throwing "Invalid URL"', async () => {
    const result = await getTradeIns({ Authorization: 'Bearer token' });

    expect(result).toEqual({ success: true, data: [] });
    expect(fetch).toHaveBeenCalledWith(`${window.location.origin}/api/trade-ins`, expect.any(Object));
  });

  it('still passes the status filter through', async () => {
    await getTradeIns({ Authorization: 'Bearer token' }, 'completed');

    expect(fetch).toHaveBeenCalledWith(
      `${window.location.origin}/api/trade-ins?status=completed`,
      expect.any(Object)
    );
  });
});
