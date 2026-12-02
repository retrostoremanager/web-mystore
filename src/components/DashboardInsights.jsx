import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Grid,
  List,
  ListItem,
  ListItemAvatar,
  ListItemButton,
  ListItemText,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import {
  BarChart as BarChartIcon,
  PointOfSale,
  SwapHoriz,
  TableChart as TableChartIcon,
  TrendingDown,
  TrendingFlat,
  TrendingUp,
  WarningAmber,
} from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { usePermissions } from '../contexts/PermissionsContext';
import { useFormatting } from '../contexts/FormattingContext';
import { getTradeIns } from '../services/tradeInApi';
import { getCustomerLoyalty } from '../services/loyaltyApi';
import {
  buildActivityFeed,
  computeInventoryMetrics,
  computeSalesMetrics,
  computeTradeInMetrics,
  LOW_STOCK_THRESHOLD,
} from '../utils/dashboardMetrics';

// Categorical slots 1-3 of the validated reference palette (see the dataviz skill), stepped for
// each mode. The aqua slot is below 3:1 on the light surface, so every use here also has a
// visible text label (payment mix) or a table view (revenue chart).
const SERIES = {
  light: ['#2a78d6', '#eb6834', '#1baf7a'],
  dark: ['#3987e5', '#d95926', '#199e70'],
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function niceMax(v) {
  if (!(v > 0)) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
  return nice * p;
}

const compactMoney = (v) => (v >= 1000 ? `$${+(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`);

function relativeTime(at, now, locale, timeZone) {
  const mins = Math.round((now - at) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Intl.DateTimeFormat(locale, { timeZone, month: 'short', day: 'numeric' }).format(at);
}

// ---------------------------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------------------------

// `fill` makes the body stretch to the card's height (used by the chart, which then fills any
// extra height instead of leaving blank space when a neighbouring card is taller).
function Panel({ title, subtitle, action, children, sx, fill }) {
  return (
    <Card elevation={2} sx={{ height: '100%', ...sx }}>
      <CardContent sx={fill ? { height: '100%', display: 'flex', flexDirection: 'column', boxSizing: 'border-box' } : undefined}>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" sx={{ mb: 1.5 }}>
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.3 }}>
              {title}
            </Typography>
            {subtitle && (
              <Typography variant="caption" color="text.secondary">
                {subtitle}
              </Typography>
            )}
          </Box>
          {action}
        </Stack>
        {children}
      </CardContent>
    </Card>
  );
}

function EmptyNote({ children }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
      {children}
    </Typography>
  );
}

function DeltaChip({ change, suffix }) {
  if (change == null) {
    return (
      <Typography variant="caption" color="text.secondary">
        No prior period to compare
      </Typography>
    );
  }
  const up = change >= 0.005;
  const down = change <= -0.005;
  const Icon = up ? TrendingUp : down ? TrendingDown : TrendingFlat;
  return (
    <Chip
      size="small"
      variant="outlined"
      color={up ? 'success' : down ? 'error' : 'default'}
      icon={<Icon />}
      label={`${up ? '+' : down ? '-' : ''}${Math.abs(change * 100).toFixed(0)}% ${suffix}`}
    />
  );
}

function Kpi({ label, value, footer, loading }) {
  return (
    <Card elevation={2} sx={{ height: '100%' }}>
      <CardContent>
        <Typography variant="body2" color="text.secondary">
          {label}
        </Typography>
        {loading ? (
          <Skeleton variant="rectangular" height={36} width={110} sx={{ borderRadius: 1, my: 0.5 }} />
        ) : (
          <Typography variant="h4" sx={{ fontWeight: 700 }}>
            {value}
          </Typography>
        )}
        <Box sx={{ minHeight: 24, mt: 0.5 }}>{!loading && footer}</Box>
      </CardContent>
    </Card>
  );
}

/** Horizontal bars, one row per entry. Bars are anchored left with a rounded data end. */
function BarList({ rows, color, emptyText }) {
  if (!rows.length) return <EmptyNote>{emptyText}</EmptyNote>;
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  return (
    <Stack spacing={1.25}>
      {rows.map((r) => (
        <Box key={r.key ?? r.label}>
          <Stack direction="row" justifyContent="space-between" spacing={1}>
            <Typography variant="body2" noWrap title={r.label} sx={{ minWidth: 0 }}>
              {r.label}
            </Typography>
            <Typography variant="body2" sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
              {r.display}
            </Typography>
          </Stack>
          <Box sx={{ height: 8, mt: 0.5, borderRadius: '0 4px 4px 0', bgcolor: 'action.hover' }}>
            <Box
              sx={{
                height: '100%',
                width: `${Math.max(2, (r.value / max) * 100)}%`,
                bgcolor: color,
                borderRadius: '0 4px 4px 0',
              }}
            />
          </Box>
          {r.sub && (
            <Typography variant="caption" color="text.secondary">
              {r.sub}
            </Typography>
          )}
        </Box>
      ))}
    </Stack>
  );
}

// ---------------------------------------------------------------------------------------------
// Revenue chart: 30 daily bars, hover tooltip, and a table view for the same numbers
// ---------------------------------------------------------------------------------------------

// Size of an element, kept current with a ResizeObserver. The chart draws in real pixels at this
// size (instead of scaling a fixed 720px drawing), so axis text stays 11px on a phone and the
// chart fills its card. The fallback is used until the element is measured, and in jsdom,
// which has no layout.
function useElementSize(fallbackWidth) {
  const [el, setEl] = useState(null);
  const [size, setSize] = useState({ width: fallbackWidth, height: 0 });
  useEffect(() => {
    if (!el) return undefined;
    const update = () => {
      if (el.clientWidth > 0) setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, size];
}

function RevenueChart({ daily, color, fmtMoney, locale }) {
  const [view, setView] = useState('chart');
  const [hover, setHover] = useState(null);
  const [boxRef, size] = useElementSize(720);

  const W = Math.max(260, Math.round(size.width));
  const narrow = W < 480;
  const minH = narrow ? 210 : 300;
  const H = Math.max(minH, Math.round(size.height));
  const m = { l: narrow ? 40 : 46, r: 8, t: 12, b: 28 };
  const plotW = W - m.l - m.r;
  const plotH = H - m.t - m.b;
  const n = daily.length;
  const step = plotW / n;
  const barW = Math.max(4, step * 0.62);
  const yMax = niceMax(Math.max(...daily.map((d) => d.revenue), 0));
  const y = (v) => m.t + plotH - (v / yMax) * plotH;
  const base = m.t + plotH;

  const fmtDay = (key, opts) => {
    const [yy, mm, dd] = key.split('-').map(Number);
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(new Date(Date.UTC(yy, mm - 1, dd)));
  };
  const total = daily.reduce((a, d) => a + d.revenue, 0);
  const labelIdx = narrow ? [0, Math.floor(n / 2), n - 1] : [0, 7, 14, 21, n - 1];
  const yTicks = narrow ? [0, 1, 2] : [0, 1, 2, 3, 4];
  const hovered = hover != null ? daily[hover] : null;
  const hoverX = hover != null ? m.l + step * hover + step / 2 : 0;

  return (
    <Panel
      title="Revenue, last 30 days"
      fill
      subtitle={`${fmtMoney(total)} across ${daily.reduce((a, d) => a + d.count, 0)} sales`}
      action={
        <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => v && setView(v)} aria-label="Revenue view">
          <ToggleButton value="chart" aria-label="Chart view">
            <BarChartIcon fontSize="small" />
          </ToggleButton>
          <ToggleButton value="table" aria-label="Table view">
            <TableChartIcon fontSize="small" />
          </ToggleButton>
        </ToggleButtonGroup>
      }
    >
      {view === 'table' ? (
        <TableContainer sx={{ maxHeight: 260 }}>
          <Table size="small" stickyHeader>
            <TableHead>
              <TableRow>
                <TableCell>Date</TableCell>
                <TableCell align="right">Sales</TableCell>
                <TableCell align="right">Revenue</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {[...daily].reverse().map((d) => (
                <TableRow key={d.key}>
                  <TableCell>{fmtDay(d.key, { weekday: 'short', month: 'short', day: 'numeric' })}</TableCell>
                  <TableCell align="right">{d.count}</TableCell>
                  <TableCell align="right">{fmtMoney(d.revenue)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      ) : (
        <Box ref={boxRef} sx={{ position: 'relative', flex: 1, minHeight: minH }} onMouseLeave={() => setHover(null)}>
          {/* Absolutely positioned so the drawing never props its own container open: the box
              takes the card's spare height, and the chart is sized to the box. */}
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width={W}
            height={H}
            role="img"
            aria-label={`Daily revenue for the last 30 days, ${fmtMoney(total)} in total. Use the table view for exact values.`}
            style={{ display: 'block', position: 'absolute', top: 0, left: 0 }}
          >
            {yTicks.map((i) => {
              const v = (yMax / (yTicks.length - 1)) * i;
              return (
                <g key={i}>
                  <line x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={i === 0 ? 0.35 : 0.12} />
                  <text x={m.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="currentColor" fillOpacity={0.65}>
                    {compactMoney(v)}
                  </text>
                </g>
              );
            })}
            {daily.map((d, i) => {
              const x = m.l + step * i + (step - barW) / 2;
              const h = (d.revenue / yMax) * plotH;
              const r = Math.min(4, barW / 2, h);
              const top = base - h;
              return (
                <path
                  key={d.key}
                  d={
                    h <= 0
                      ? ''
                      : `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${base} Z`
                  }
                  fill={color}
                  fillOpacity={hover == null || hover === i ? 1 : 0.55}
                />
              );
            })}
            {labelIdx.map((i) => (
              <text
                key={i}
                x={m.l + step * i + step / 2}
                y={H - 8}
                textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
                fontSize="11"
                fill="currentColor"
                fillOpacity={0.65}
              >
                {i === n - 1 ? 'Today' : fmtDay(daily[i].key, { month: 'short', day: 'numeric' })}
              </text>
            ))}
            {daily.map((d, i) => (
              <rect
                key={`hit-${d.key}`}
                x={m.l + step * i}
                y={m.t}
                width={step}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              />
            ))}
          </svg>
          {hovered && (
            <Paper
              elevation={4}
              sx={{
                position: 'absolute',
                top: 0,
                left: `${(hoverX / W) * 100}%`,
                transform: `translateX(${hover > n - 6 ? '-100%' : hover < 5 ? '0' : '-50%'})`,
                px: 1.25,
                py: 0.75,
                pointerEvents: 'none',
                zIndex: 1,
              }}
            >
              <Typography variant="caption" color="text.secondary" display="block">
                {fmtDay(hovered.key, { weekday: 'long', month: 'short', day: 'numeric' })}
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>
                {fmtMoney(hovered.revenue)}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {hovered.count} sale{hovered.count === 1 ? '' : 's'}
              </Typography>
            </Paper>
          )}
        </Box>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
// The dashboard sections
// ---------------------------------------------------------------------------------------------

export default function DashboardInsights({
  sales,
  salesLoading,
  salesError,
  inventory,
  inventoryLoading,
  customers,
}) {
  const navigate = useNavigate();
  const theme = useTheme();
  const colors = SERIES[theme.palette.mode] || SERIES.light;
  const { getAuthHeaders, isAuthenticated } = useAuth();
  const { hasPermission, loading: permissionsLoading } = usePermissions();
  const { locale, timezone } = useFormatting();
  const [tradeIns, setTradeIns] = useState([]);
  const [tradeInsLoading, setTradeInsLoading] = useState(false);
  const [tradeInsError, setTradeInsError] = useState(null);
  const [loyalty, setLoyalty] = useState({});
  const [feedLimit, setFeedLimit] = useState(8);

  const can = (perm) => permissionsLoading || hasPermission(perm);
  const canSales = can('sales.view');
  const canInventory = can('inventory.view');
  const canTradeIns = can('inventory.create');

  const fmtMoney = useMemo(() => {
    const f = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD' });
    return (v) => f.format(v);
  }, [locale]);

  const inventoryById = useMemo(() => {
    const map = {};
    for (const it of inventory || []) map[it.id] = { name: it.name, buyPrice: it.buyPrice };
    return map;
  }, [inventory]);

  const customerNames = useMemo(() => {
    const map = {};
    for (const c of customers || []) map[c.id] = `${c.firstName || ''} ${c.lastName || ''}`.trim();
    return map;
  }, [customers]);

  const now = useMemo(() => new Date(), [sales]); // eslint-disable-line react-hooks/exhaustive-deps
  const salesMetrics = useMemo(
    () => computeSalesMetrics(sales, { now, timeZone: timezone, inventoryById }),
    [sales, now, timezone, inventoryById]
  );
  const inventoryMetrics = useMemo(
    () => computeInventoryMetrics(inventory, salesMetrics.itemSales),
    [inventory, salesMetrics]
  );
  const tradeInMetrics = useMemo(
    () => computeTradeInMetrics(tradeIns, { now, timeZone: timezone }),
    [tradeIns, now, timezone]
  );
  const feed = useMemo(
    () => buildActivityFeed({ sales: canSales ? sales : [], tradeIns: canTradeIns ? tradeIns : [], customerNames }),
    [sales, tradeIns, customerNames, canSales, canTradeIns]
  );

  useEffect(() => {
    if (!canTradeIns || !isAuthenticated || !getAuthHeaders().Authorization) return undefined;
    let cancelled = false;
    (async () => {
      setTradeInsLoading(true);
      try {
        const res = await getTradeIns(getAuthHeaders());
        const list = res?.data ?? res;
        if (!cancelled) {
          setTradeIns(Array.isArray(list) ? list : []);
          setTradeInsError(null);
        }
      } catch (err) {
        if (!cancelled) setTradeInsError(err.message || 'Failed to load trade-ins');
      } finally {
        if (!cancelled) setTradeInsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canTradeIns, isAuthenticated, getAuthHeaders]);

  // Loyalty balances for the top customers only (one request each, failures just hide the number).
  const topCustomerIds = salesMetrics.topCustomers.map((c) => c.id).join(',');
  useEffect(() => {
    if (!topCustomerIds || !isAuthenticated || !getAuthHeaders().Authorization) return undefined;
    let cancelled = false;
    (async () => {
      const ids = topCustomerIds.split(',');
      const results = await Promise.allSettled(ids.map((id) => getCustomerLoyalty(id, getAuthHeaders())));
      if (cancelled) return;
      const next = {};
      results.forEach((r, i) => {
        if (r.status === 'fulfilled' && r.value?.data?.balance != null) next[ids[i]] = r.value.data.balance;
      });
      setLoyalty(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [topCustomerIds, isAuthenticated, getAuthHeaders]);

  const stockIssues = inventoryMetrics.outOfStock.length + inventoryMetrics.lowStock.length;
  const pct = (v) => `${(v * 100).toFixed(0)}%`;
  const { today, sameDayLastWeek } = salesMetrics;

  return (
    <Box data-testid="dashboard-insights">
      {canInventory && !inventoryLoading && stockIssues > 0 && (
        <Alert
          severity="warning"
          icon={<WarningAmber />}
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={() => navigate('/dashboard/inventory')}>
              View inventory
            </Button>
          }
        >
          {inventoryMetrics.outOfStock.length > 0 &&
            `${inventoryMetrics.outOfStock.length} item${inventoryMetrics.outOfStock.length === 1 ? '' : 's'} out of stock`}
          {inventoryMetrics.outOfStock.length > 0 && inventoryMetrics.lowStock.length > 0 && ' · '}
          {inventoryMetrics.lowStock.length > 0 &&
            `${inventoryMetrics.lowStock.length} running low (${LOW_STOCK_THRESHOLD} or fewer left)`}
        </Alert>
      )}

      {canSales && (
        <>
          <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
            Sales performance
          </Typography>
          {salesError ? (
            <Alert severity="error" sx={{ mb: 3 }}>
              {salesError}
            </Alert>
          ) : (
            <>
              <Grid container spacing={3} sx={{ mb: 3 }}>
                <Grid item xs={12} sm={6} md={3}>
                  <Kpi
                    label="Sales today"
                    loading={salesLoading}
                    value={formatCount(today.count)}
                    footer={
                      <DeltaChip
                        change={sameDayLastWeek.count ? (today.count - sameDayLastWeek.count) / sameDayLastWeek.count : null}
                        suffix="vs last week"
                      />
                    }
                  />
                </Grid>
                <Grid item xs={12} sm={6} md={3}>
                  <Kpi
                    label="Revenue, 30 days"
                    loading={salesLoading}
                    value={fmtMoney(salesMetrics.revenue30)}
                    footer={<DeltaChip change={salesMetrics.revenueChange} suffix="vs prior 30" />}
                  />
                </Grid>
                <Grid item xs={12} sm={6} md={3}>
                  <Kpi
                    label="Average sale, 30 days"
                    loading={salesLoading}
                    value={fmtMoney(salesMetrics.avgTicket30)}
                    footer={<DeltaChip change={salesMetrics.avgTicketChange} suffix="vs prior 30" />}
                  />
                </Grid>
                <Grid item xs={12} sm={6} md={3}>
                  <Kpi
                    label="Est. gross profit, 30 days"
                    loading={salesLoading || inventoryLoading}
                    value={fmtMoney(salesMetrics.grossProfit30)}
                    footer={
                      salesMetrics.grossMargin30 != null && (
                        <Typography variant="caption" color="text.secondary">
                          {pct(salesMetrics.grossMargin30)} margin on items with a known cost
                        </Typography>
                      )
                    }
                  />
                </Grid>
              </Grid>

              <Grid container spacing={3} sx={{ mb: 4 }}>
                <Grid item xs={12} md={8}>
                  {salesLoading ? (
                    <Skeleton variant="rectangular" height={330} sx={{ borderRadius: 1 }} />
                  ) : (
                    <RevenueChart
                      daily={salesMetrics.daily}
                      color={colors[0]}
                      fmtMoney={fmtMoney}
                      locale={locale}
                    />
                  )}
                </Grid>
                <Grid item xs={12} md={4}>
                  <Stack spacing={3} sx={{ height: '100%' }}>
                    <Panel title="How customers pay" subtitle="Share of 30-day revenue" sx={{ height: 'auto', flexShrink: 0 }}>
                      {salesLoading ? (
                        <Skeleton variant="rectangular" height={90} sx={{ borderRadius: 1 }} />
                      ) : salesMetrics.paymentMix.length === 0 ? (
                        <EmptyNote>No sales in the last 30 days.</EmptyNote>
                      ) : (
                        <>
                          <Box sx={{ display: 'flex', gap: '2px', height: 20, mb: 1.5 }}>
                            {salesMetrics.paymentMix.map((p, i) => (
                              <Box
                                key={p.label}
                                title={`${p.label}: ${pct(p.share)}`}
                                sx={{
                                  flex: p.share,
                                  bgcolor: colors[i],
                                  borderRadius: '4px',
                                }}
                              />
                            ))}
                          </Box>
                          <Stack spacing={0.75}>
                            {salesMetrics.paymentMix.map((p, i) => (
                              <Stack key={p.label} direction="row" alignItems="center" spacing={1}>
                                <Box sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: colors[i] }} />
                                <Typography variant="body2" sx={{ flexGrow: 1 }}>
                                  {p.label}
                                </Typography>
                                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                                  {fmtMoney(p.revenue)} · {pct(p.share)}
                                </Typography>
                              </Stack>
                            ))}
                          </Stack>
                        </>
                      )}
                    </Panel>
                    <Panel title="Busiest days" subtitle="Average revenue per day of week" sx={{ flexGrow: 1 }}>
                      {salesLoading ? (
                        <Skeleton variant="rectangular" height={120} sx={{ borderRadius: 1 }} />
                      ) : (
                        <BarList
                          color={colors[0]}
                          emptyText="No sales yet."
                          rows={[1, 2, 3, 4, 5, 6, 0].map((wd) => {
                            const a = salesMetrics.dowAverages[wd].average;
                            return { key: wd, label: WEEKDAYS[wd], value: a, display: fmtMoney(a) };
                          })}
                        />
                      )}
                    </Panel>
                  </Stack>
                </Grid>
              </Grid>
            </>
          )}
        </>
      )}

      {canInventory && (
        <>
          <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
            Inventory health
          </Typography>
          <Grid container spacing={3} sx={{ mb: 3 }}>
            <Grid item xs={6} md={3}>
              <Kpi label="Units in stock" loading={inventoryLoading} value={formatCount(inventoryMetrics.units)}
                footer={<Typography variant="caption" color="text.secondary">across {inventoryMetrics.itemCount} items</Typography>} />
            </Grid>
            <Grid item xs={6} md={3}>
              <Kpi label="Stock value at cost" loading={inventoryLoading} value={fmtMoney(inventoryMetrics.costValue)} />
            </Grid>
            <Grid item xs={6} md={3}>
              <Kpi label="Stock value at retail" loading={inventoryLoading} value={fmtMoney(inventoryMetrics.retailValue)} />
            </Grid>
            <Grid item xs={6} md={3}>
              <Kpi label="Potential profit on shelf" loading={inventoryLoading} value={fmtMoney(inventoryMetrics.potentialProfit)} />
            </Grid>
          </Grid>
          <Grid container spacing={3} sx={{ mb: 4 }}>
            <Grid item xs={12} md={4}>
              <Panel title="Needs restocking" subtitle="Out of stock first, then low; best sellers on top">
                {inventoryLoading ? (
                  <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                ) : stockIssues === 0 ? (
                  <EmptyNote>Everything is well stocked.</EmptyNote>
                ) : (
                  <List dense disablePadding>
                    {[...inventoryMetrics.outOfStock, ...inventoryMetrics.lowStock].slice(0, 7).map((it) => (
                      <ListItem key={it.id} disableGutters secondaryAction={
                        <Chip
                          size="small"
                          icon={<WarningAmber />}
                          color={it.quantity === 0 ? 'error' : 'warning'}
                          variant="outlined"
                          label={it.quantity === 0 ? 'Out of stock' : `${it.quantity} left`}
                        />
                      }>
                        <ListItemText
                          primary={it.name}
                          secondary={it.sold30 ? `${it.sold30} sold in 30 days` : 'No sales in 30 days'}
                          primaryTypographyProps={{ noWrap: true, sx: { pr: 14 } }}
                        />
                      </ListItem>
                    ))}
                  </List>
                )}
              </Panel>
            </Grid>
            {canSales && (
              <Grid item xs={12} md={4}>
                <Panel title="Best sellers" subtitle="Units sold, last 30 days">
                  {salesLoading ? (
                    <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                  ) : (
                    <BarList
                      color={colors[0]}
                      emptyText="No sales in the last 30 days."
                      rows={salesMetrics.topSellers.map((t) => ({
                        key: t.id,
                        label: t.label,
                        value: t.units,
                        display: `${t.units} sold`,
                        sub: fmtMoney(t.revenue),
                      }))}
                    />
                  )}
                </Panel>
              </Grid>
            )}
            {canSales && (
              <Grid item xs={12} md={4}>
                <Panel title="Slow movers" subtitle="In stock, nothing sold in 30 days; most cash tied up first">
                  {salesLoading || inventoryLoading ? (
                    <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                  ) : (
                    <BarList
                      color={colors[1]}
                      emptyText="Everything on the shelf has sold recently."
                      rows={inventoryMetrics.slowMovers.map((s) => ({
                        key: s.id,
                        label: s.name,
                        value: s.tiedUp,
                        display: fmtMoney(s.tiedUp),
                        sub: `${s.quantity} in stock`,
                      }))}
                    />
                  )}
                </Panel>
              </Grid>
            )}
          </Grid>
        </>
      )}

      {(canSales || canTradeIns) && (
        <>
          <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
            Customers and team
          </Typography>
          <Grid container spacing={3} sx={{ mb: 4 }}>
            {canSales && (
              <Grid item xs={12} md={4}>
                <Panel title="Top customers" subtitle="By spend, last 30 days">
                  {salesLoading ? (
                    <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                  ) : (
                    <BarList
                      color={colors[0]}
                      emptyText="No sales in the last 30 days."
                      rows={salesMetrics.topCustomers.map((c) => ({
                        key: c.id,
                        label: c.label,
                        value: c.revenue,
                        display: fmtMoney(c.revenue),
                        sub: `${c.count} visit${c.count === 1 ? '' : 's'}${loyalty[c.id] != null ? ` · ${loyalty[c.id]} loyalty pts` : ''}`,
                      }))}
                    />
                  )}
                </Panel>
              </Grid>
            )}
            {canSales && (
              <Grid item xs={12} md={4}>
                <Panel title="Sales by team member" subtitle="Revenue rung up, last 30 days">
                  {salesLoading ? (
                    <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                  ) : (
                    <BarList
                      color={colors[2]}
                      emptyText="No sales in the last 30 days."
                      rows={salesMetrics.employees.map((e) => ({
                        key: e.id,
                        label: e.label,
                        value: e.revenue,
                        display: fmtMoney(e.revenue),
                        sub: `${e.count} sale${e.count === 1 ? '' : 's'}`,
                      }))}
                    />
                  )}
                </Panel>
              </Grid>
            )}
            {canTradeIns && (
              <Grid item xs={12} md={4}>
                <Panel
                  title="Trade-ins"
                  subtitle="Last 30 days"
                  action={
                    <Button size="small" onClick={() => navigate('/trade-ins')}>
                      Open
                    </Button>
                  }
                >
                  {tradeInsError ? (
                    <Alert severity="error">{tradeInsError}</Alert>
                  ) : tradeInsLoading ? (
                    <Skeleton variant="rectangular" height={150} sx={{ borderRadius: 1 }} />
                  ) : (
                    <Stack spacing={1}>
                      <Stat label="Completed" value={tradeInMetrics.completed} />
                      <Stat label="Items acquired" value={tradeInMetrics.itemsAcquired} />
                      <Stat label="Paid out in cash" value={fmtMoney(tradeInMetrics.cash)} />
                      <Stat label="Issued as store credit" value={fmtMoney(tradeInMetrics.storeCredit)} />
                      <Stat label="Rejected" value={tradeInMetrics.rejected} />
                      <Stat label="Drafts waiting" value={tradeInMetrics.drafts} />
                    </Stack>
                  )}
                </Panel>
              </Grid>
            )}
          </Grid>
        </>
      )}

      {(canSales || canTradeIns) && (
        <Box sx={{ mb: 4 }}>
          <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
            Recent activity
          </Typography>
          <Paper elevation={2}>
            {salesLoading && feed.length === 0 ? (
              <Box sx={{ p: 2 }}>
                {Array.from({ length: 5 }).map((_, i) => (
                  <Skeleton key={i} variant="text" height={44} />
                ))}
              </Box>
            ) : feed.length === 0 ? (
              <Box sx={{ p: 2 }}>
                <Typography variant="body2" color="text.secondary">
                  No recent activity found
                </Typography>
              </Box>
            ) : (
              <List disablePadding>
                {feed.slice(0, feedLimit).map((a) => (
                  <ListItem key={a.id} disablePadding divider>
                    <ListItemButton onClick={() => navigate(a.type === 'sale' ? '/dashboard/sales-history' : '/trade-ins')}>
                      <ListItemAvatar>
                        <Avatar sx={{ bgcolor: a.type === 'sale' ? colors[0] : colors[1], width: 36, height: 36 }}>
                          {a.type === 'sale' ? <PointOfSale fontSize="small" /> : <SwapHoriz fontSize="small" />}
                        </Avatar>
                      </ListItemAvatar>
                      <ListItemText
                        primary={a.title}
                        secondary={[a.detail, a.meta].filter(Boolean).join(' · ')}
                        primaryTypographyProps={{ noWrap: true }}
                        secondaryTypographyProps={{ noWrap: true }}
                      />
                      <Box sx={{ textAlign: 'right', pl: 2, flexShrink: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 600 }}>
                          {a.type === 'tradeIn' && !a.rejected ? `-${fmtMoney(a.amount)}` : a.rejected ? '—' : fmtMoney(a.amount)}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {relativeTime(a.at, now, locale, timezone)}
                        </Typography>
                      </Box>
                    </ListItemButton>
                  </ListItem>
                ))}
              </List>
            )}
            {feed.length > feedLimit && (
              <Box sx={{ p: 1, textAlign: 'center' }}>
                <Button size="small" onClick={() => setFeedLimit((n) => n + 12)}>
                  Show more
                </Button>
              </Box>
            )}
          </Paper>
        </Box>
      )}
    </Box>
  );
}

function Stat({ label, value }) {
  return (
    <Stack direction="row" justifyContent="space-between">
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {value}
      </Typography>
    </Stack>
  );
}

function formatCount(n) {
  return new Intl.NumberFormat().format(n);
}
