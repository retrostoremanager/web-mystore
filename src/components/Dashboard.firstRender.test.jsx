import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { BrowserRouter } from 'react-router-dom';
import Dashboard from './Dashboard';
import { inventoryApi } from '../store/inventoryApi';

// Records the props Dashboard hands to DashboardInsights on every render, including the very
// first one. React Testing Library flushes effects before render() returns, so the first paint
// (where the "No recent activity found" flash happened) is not visible through the DOM.
const insightsProps = [];
vi.mock('./DashboardInsights', () => ({
  default: (props) => {
    insightsProps.push({ salesLoading: props.salesLoading });
    return null;
  },
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useLocation: () => ({ pathname: '/dashboard' }) };
});

vi.mock('../contexts/AuthContext', () => {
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

const permissionState = { loading: false, canViewSales: true };
vi.mock('../contexts/PermissionsContext', () => {
  const hasPermission = (p) => (p === 'sales.view' ? permissionState.canViewSales : true);
  return { usePermissions: () => ({ hasPermission, loading: permissionState.loading, permissions: new Set() }) };
});

vi.mock('../contexts/FormattingContext', () => ({
  useFormatting: () => ({ formatNumber: (n) => String(n), locale: 'en-US', timezone: 'America/New_York' }),
}));
vi.mock('../services/profileApi', () => ({
  getCompanyProfile: vi.fn().mockResolvedValue({ data: { profile: { companyName: 'Test Store' } } }),
}));
vi.mock('../services/billingApi', () => ({ getTrialStatus: vi.fn().mockResolvedValue({ data: null }) }));
vi.mock('../services/usersApi', () => ({ getUsers: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../services/customersApi', () => ({ getCustomers: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../services/salesApi', () => ({ getSalesByDateRange: vi.fn() }));

import { getSalesByDateRange } from '../services/salesApi';

const renderDashboard = () =>
  render(
    <Provider
      store={configureStore({
        reducer: { [inventoryApi.reducerPath]: inventoryApi.reducer },
        middleware: (gDM) => gDM().concat(inventoryApi.middleware),
      })}
    >
      <BrowserRouter>
        <Dashboard />
      </BrowserRouter>
    </Provider>
  );

describe('Dashboard first render', () => {
  beforeEach(() => {
    insightsProps.length = 0;
    permissionState.loading = false;
    permissionState.canViewSales = true;
    getSalesByDateRange.mockReset();
    global.fetch = vi.fn().mockImplementation(() => {
      const response = { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ success: true, data: [] }) };
      response.clone = () => response;
      return Promise.resolve(response);
    });
  });

  // Regression: salesLoading started false, so the first paint showed "No recent activity found"
  // for a moment before the request began and the skeletons appeared.
  it('reports sales as loading on the very first render when the user can view sales', () => {
    getSalesByDateRange.mockReturnValue(new Promise(() => {}));
    renderDashboard();

    expect(insightsProps[0].salesLoading).toBe(true);
  });

  it('reports sales as loading while permissions are still loading', () => {
    permissionState.loading = true;
    getSalesByDateRange.mockReturnValue(new Promise(() => {}));
    renderDashboard();

    expect(insightsProps[0].salesLoading).toBe(true);
  });

  it('does not wait on sales for users without sales.view', () => {
    permissionState.canViewSales = false;
    renderDashboard();

    expect(insightsProps.every((p) => p.salesLoading === false)).toBe(true);
    expect(getSalesByDateRange).not.toHaveBeenCalled();
  });

  it('stops reporting loading once the sales request fails', async () => {
    getSalesByDateRange.mockRejectedValue(new Error('boom'));
    renderDashboard();

    await vi.waitFor(() => expect(insightsProps.at(-1).salesLoading).toBe(false));
  });
});
