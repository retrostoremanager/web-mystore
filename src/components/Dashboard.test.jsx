import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { BrowserRouter } from 'react-router-dom';
import Dashboard from './Dashboard';
import { inventoryApi } from '../store/inventoryApi';

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => vi.fn(),
    useLocation: () => ({ pathname: '/dashboard' }),
  };
});

vi.mock('../contexts/AuthContext', () => {
  // Stable reference across renders -- a fresh arrow function returned from
  // inline object literal every useAuth() call would change on every render
  // (same as the real context does *not* do, since it's memoized there),
  // causing every effect that depends on it to re-fire and race itself.
  const getAuthHeaders = () => ({ Authorization: 'Bearer tok', 'X-Company-Id': '1' });
  return {
    useAuth: () => ({
      auth: { token: 'tok', companyId: 1, slug: 'test' },
      isAuthenticated: true,
      loading: false,
      logout: vi.fn(),
      getAuthHeaders,
    }),
  };
});

vi.mock('../contexts/PermissionsContext', () => {
  // Same stable-reference concern as the AuthContext mock above.
  const hasPermission = (p) => ['inventory.view', 'customers.view', 'users.view', 'sales.view', 'sales.create', 'inventory.create', 'settings.manage', 'billing.view'].includes(p);
  return {
    usePermissions: () => ({
      hasPermission,
      loading: false,
      permissions: new Set(['inventory.view', 'customers.view', 'users.view', 'sales.view']),
    }),
  };
});

vi.mock('../contexts/FormattingContext', () => ({
  useFormatting: () => ({
    formatNumber: (n) => String(n),
    locale: 'en-US',
    timezone: 'America/New_York',
  }),
}));

vi.mock('../services/profileApi', () => ({
  getCompanyProfile: vi.fn().mockResolvedValue({ data: { profile: { companyName: 'Test Store' } } }),
}));

vi.mock('../services/billingApi', () => ({
  getTrialStatus: vi.fn().mockResolvedValue({ data: null }),
}));

vi.mock('../services/usersApi', () => ({
  getUsers: vi.fn().mockResolvedValue({ data: [{ status: 'active' }, { status: 'active' }] }),
}));

vi.mock('../services/customersApi', () => ({
  getCustomers: vi.fn().mockResolvedValue({ data: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
}));

vi.mock('../services/salesApi', () => ({
  getSalesByDateRange: vi.fn(),
}));

vi.mock('../services/tradeInApi', () => ({
  getTradeIns: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

vi.mock('../services/loyaltyApi', () => ({
  getCustomerLoyalty: vi.fn().mockResolvedValue({ success: true, data: { balance: 0, transactions: [] } }),
}));

import { getCustomers } from '../services/customersApi';
import { getSalesByDateRange } from '../services/salesApi';
import { getTradeIns } from '../services/tradeInApi';

const makeSale = (id, daysAgo, customerName, total) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return { id, saleDate: d.toISOString(), customerName, total, customerId: id };
};

const makeStore = () =>
  configureStore({
    reducer: { [inventoryApi.reducerPath]: inventoryApi.reducer },
    middleware: (gDM) => gDM().concat(inventoryApi.middleware),
  });

const renderDashboard = (store) =>
  render(
    <Provider store={store ?? makeStore()}>
      <BrowserRouter>
        <Dashboard />
      </BrowserRouter>
    </Provider>
  );

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCustomers.mockResolvedValue({ data: [{ id: 1 }, { id: 2 }, { id: 3 }] });
    getSalesByDateRange.mockResolvedValue({
      success: true,
      data: [
        makeSale(1, 0, 'Alice Smith', 49.99),
        makeSale(2, 0, 'Bob Jones', 19.99),
        makeSale(3, 1, 'Carol White', 99.00),
        makeSale(4, 1, 'Dave Brown', 14.99),
        makeSale(5, 2, 'Eve Davis', 29.99),
        makeSale(6, 2, 'Frank Miller', 9.99),
      ],
    });
    global.fetch = vi.fn().mockImplementation(() => {
      const response = {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ success: true, data: [] }),
      };
      // RTK Query's fetchBaseQuery calls Response.clone() internally; a plain
      // mock without it throws "response.clone is not a function" as an
      // unhandled rejection on every getInventory call.
      response.clone = () => response;
      return Promise.resolve(response);
    });
  });

  describe('Skeleton loading states', () => {
    it('shows Skeleton for stat cards while data is loading', async () => {
      let resolveCustomers;
      getCustomers.mockReturnValue(new Promise((res) => { resolveCustomers = res; }));

      getSalesByDateRange.mockReturnValue(new Promise(() => {}));

      renderDashboard();

      const skeletons = document.querySelectorAll('.MuiSkeleton-root');
      expect(skeletons.length).toBeGreaterThan(0);

      resolveCustomers({ data: [] });
    });

    it('shows Skeletons in the insights sections while sales are loading', async () => {
      getSalesByDateRange.mockReturnValue(new Promise(() => {}));
      getCustomers.mockResolvedValue({ data: [] });

      renderDashboard();

      await waitFor(() => {
        const skeletons = document.querySelectorAll('.MuiSkeleton-root');
        expect(skeletons.length).toBeGreaterThan(0);
      });
    });
  });

  describe('Stat cards with real data', () => {
    it('displays customer count after API resolves', async () => {
      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText('3')).toBeInTheDocument();
        expect(screen.getByText('Customers')).toBeInTheDocument();
      });
    });

    it("displays today's sales total after API resolves", async () => {
      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText(/\$69\.98/)).toBeInTheDocument();
      });
    });

    it('renders stat cards using MUI Card components', async () => {
      renderDashboard();

      await waitFor(() => {
        const cards = document.querySelectorAll('.MuiCard-root');
        expect(cards.length).toBeGreaterThan(0);
      });
    });
  });

  describe('Recent activity feed', () => {
    it('renders the Recent activity section heading', async () => {
      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText('Recent activity')).toBeInTheDocument();
      });
    });

    it('displays customer names in the activity feed', async () => {
      renderDashboard();

      await waitFor(() => {
        expect(screen.getAllByText('Alice Smith').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Bob Jones').length).toBeGreaterThan(0);
      });
    });

    it('shows at most 8 feed rows at first, with a Show more button', async () => {
      getSalesByDateRange.mockResolvedValue({
        success: true,
        data: Array.from({ length: 12 }, (_, i) => makeSale(i + 1, 0, `Customer ${i + 1}`, 10 + i)),
      });

      renderDashboard();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /show more/i })).toBeInTheDocument();
      });
      expect(document.querySelectorAll('.MuiListItemButton-root').length).toBe(8);
    });

    it('shows empty state message when there is no activity', async () => {
      getSalesByDateRange.mockResolvedValue({ success: true, data: [] });

      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText(/no recent activity found/i)).toBeInTheDocument();
      });
    });

    it('includes completed trade-ins in the feed', async () => {
      getTradeIns.mockResolvedValue({
        success: true,
        data: [
          {
            id: 7,
            customerId: 99,
            status: 'completed',
            paymentType: 'cash',
            totalAcceptedValue: 42,
            createdAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            items: [{ id: 1 }, { id: 2 }],
          },
        ],
      });

      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText(/trade-in: 2 items/i)).toBeInTheDocument();
      });
    });
  });

  describe('Error states', () => {
    it('shows MUI Alert when customer API fails', async () => {
      getCustomers.mockRejectedValue(new Error('Failed to load customers'));

      renderDashboard();

      await waitFor(() => {
        expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
        expect(screen.getByText(/failed to load customers/i)).toBeInTheDocument();
      });
    });

    it('shows MUI Alert when sales API fails', async () => {
      getSalesByDateRange.mockRejectedValue(new Error('Failed to load sales'));

      renderDashboard();

      await waitFor(() => {
        expect(screen.getAllByRole('alert').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/failed to load sales/i).length).toBeGreaterThan(0);
      });
    });
  });

  describe('Revenue chart sizing', () => {
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

    afterEach(() => {
      if (originalClientWidth) {
        Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
      } else {
        delete HTMLElement.prototype.clientWidth;
      }
    });

    it('draws at the real width on a phone so axis text is not shrunk', async () => {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 340 });
      renderDashboard();

      const svg = await screen.findByRole('img', { name: /daily revenue for the last 30 days/i }, { timeout: 5000 });
      // 1 SVG unit = 1 CSS pixel, so the 11px labels stay 11px.
      await waitFor(() => expect(svg.getAttribute('viewBox')).toBe('0 0 340 210'));
      // Narrow charts label 3 y ticks and 3 dates instead of 5 and 5.
      expect(svg.querySelectorAll('text').length).toBe(6);
    });

    it('uses the wide layout with more axis labels on desktop', async () => {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 900 });
      renderDashboard();

      const svg = await screen.findByRole('img', { name: /daily revenue for the last 30 days/i }, { timeout: 5000 });
      await waitFor(() => expect(svg.getAttribute('viewBox')).toBe('0 0 900 300'));
      expect(svg.querySelectorAll('text').length).toBe(10);
    });
  });

  describe('Theme and MUI consistency', () => {
    it('renders the sales and inventory insight sections', async () => {
      renderDashboard();

      await waitFor(() => {
        expect(screen.getByText('Sales performance')).toBeInTheDocument();
        expect(screen.getByText('Inventory health')).toBeInTheDocument();
      });
      // The chart only renders once sales have loaded (a Skeleton shows until then), so wait for it.
      expect(await screen.findByText(/revenue, last 30 days/i, {}, { timeout: 5000 })).toBeInTheDocument();
      expect(
        await screen.findByRole('img', { name: /daily revenue for the last 30 days/i }, { timeout: 5000 })
      ).toBeInTheDocument();
    });

    it('can switch the revenue chart to its table view', async () => {
      renderDashboard();

      const toggle = await screen.findByRole('button', { name: /table view/i }, { timeout: 5000 });
      toggle.click();

      await waitFor(() => {
        expect(document.querySelector('.MuiTable-root')).toBeInTheDocument();
      });
    });

    it('renders AppBar navigation', () => {
      renderDashboard();

      expect(document.querySelector('.MuiAppBar-root')).toBeInTheDocument();
      expect(screen.getByText(/dashboard/i)).toBeInTheDocument();
    });
  });
});
