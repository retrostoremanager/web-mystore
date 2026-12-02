import config from '../config';
import { fetchWithRetry, parseJsonResponse } from '../utils/fetchWithRetry';

export async function getTradeIns(authHeaders, status) {
  // apiUrl is relative ("/api", proxied by Vite) in local dev; `new URL` needs a base for that.
  // The base is ignored when apiUrl is already absolute.
  const url = new URL(`${config.apiUrl}/trade-ins`, window.location.origin);
  if (status && status !== 'all') {
    url.searchParams.set('status', status);
  }
  const response = await fetchWithRetry(url.toString(), { method: 'GET', headers: authHeaders }, 3, 1500);
  const result = await parseJsonResponse(response, 'Failed to retrieve trade-ins');
  if (!response.ok) {
    throw new Error(result.message || 'Failed to retrieve trade-ins');
  }
  return result;
}

export async function createTradeIn(body, authHeaders) {
  const response = await fetch(`${config.apiUrl}/trade-ins`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(body),
  });
  const result = await parseJsonResponse(response, 'Failed to create trade-in');
  if (!response.ok) {
    throw new Error(result.message || 'Failed to create trade-in');
  }
  return result;
}

export async function completeTradeIn(tradeInId, paymentType, authHeaders) {
  const response = await fetch(`${config.apiUrl}/trade-ins/${tradeInId}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ paymentType }),
  });
  const result = await parseJsonResponse(response, 'Failed to complete trade-in');
  if (!response.ok) {
    throw new Error(result.message || 'Failed to complete trade-in');
  }
  return result;
}

export async function rejectTradeIn(tradeInId, authHeaders) {
  const response = await fetch(`${config.apiUrl}/trade-ins/${tradeInId}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
  });
  const result = await parseJsonResponse(response, 'Failed to reject trade-in');
  if (!response.ok) {
    throw new Error(result.message || 'Failed to reject trade-in');
  }
  return result;
}

export async function parseTradeInImage(imageBase64, mimeType, authHeaders) {
  const response = await fetchWithRetry(
    `${config.apiUrl}/trade-ins/parse-image`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ imageBase64, mimeType }),
    },
    3,
    1500
  );
  if (response.status === 404) {
    throw new Error('AI image scanning is not available at this time. Please add items manually.');
  }
  const result = await parseJsonResponse(response, 'Failed to parse image');
  if (!response.ok) {
    throw new Error(result.message || 'Failed to parse image');
  }
  return result;
}
