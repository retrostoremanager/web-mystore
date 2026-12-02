import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import InventoryItemDetail from './InventoryItemDetail';

const mockItem = {
  id: 188,
  name: 'Chrono Trigger',
  category: 'Game',
  condition: 'Good',
  quantity: 2,
  buyPrice: 40,
  sellPrice: 89.99,
  notes: '',
  game: { title: 'Chrono Trigger', platform: 'SNES' },
};

const queryState = { data: undefined, isLoading: true, isError: false, error: undefined };

vi.mock('../store/inventoryApi', () => ({
  useGetInventoryItemQuery: () => queryState,
  useGetInventoryItemLocationsQuery: () => ({ data: [] }),
  useUpdateInventoryItemMutation: () => [vi.fn(), { isLoading: false }],
}));

vi.mock('../contexts/FormattingContext', () => ({
  useFormatting: () => ({ formatDate: (d) => String(d) }),
}));

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard/inventory/188']}>
      <Routes>
        <Route path="/dashboard/inventory/:id" element={<InventoryItemDetail />} />
      </Routes>
    </MemoryRouter>
  );

describe('InventoryItemDetail', () => {
  beforeEach(() => {
    Object.assign(queryState, { data: undefined, isLoading: true, isError: false, error: undefined });
  });

  it('shows the loading screen while the item is being fetched', () => {
    renderPage();
    expect(screen.getByText(/loading item details/i)).toBeInTheDocument();
  });

  // Regression: the effect that fills the edit form was declared after the early return that
  // waits for the form, so it never ran and the page stayed on "Loading item details..." forever.
  it('leaves the loading screen once the item has loaded', async () => {
    Object.assign(queryState, { data: mockItem, isLoading: false });
    renderPage();

    expect(await screen.findByRole('button', { name: /edit/i }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getAllByText(/chrono trigger/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/loading item details/i)).not.toBeInTheDocument();
  });

  it('shows the not-found screen when the item does not exist', () => {
    Object.assign(queryState, { data: undefined, isLoading: false, isError: true });
    renderPage();
    expect(screen.getByText(/could not be found/i)).toBeInTheDocument();
  });
});
