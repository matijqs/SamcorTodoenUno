import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = 'https://apifacto.com/v1';
const FIELDS = { client_id: 'FACTO_CLIENT_ID', client_secret: 'FACTO_CLIENT_SECRET', username: 'FACTO_USERNAME', password: 'FACTO_PASSWORD' };

export class FactoError extends Error {
  constructor(message, status = null) { super(message); this.status = status; }
}

export function credentialsFromEnv(env) {
  const credentials = {};
  for (const [field, variable] of Object.entries(FIELDS)) {
    if (!env[variable]?.trim()) throw new FactoError(`Falta configurar el secreto ${variable}.`);
    credentials[field] = env[variable].trim();
  }
  return credentials;
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const quantity = value => {
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
};

async function request(fetchImpl, path, { token, body } = {}) {
  let response;
  try {
    response = await fetchImpl(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(15000),
    });
  } catch { throw new FactoError('No se pudo contactar a Facto.', null); }
  if (!response.ok) throw new FactoError(`Facto respondió HTTP ${response.status}.`, response.status);
  try { return await response.json(); } catch { throw new FactoError('Facto devolvió JSON inválido.'); }
}

function productsFrom(response) {
  if (Array.isArray(response)) return response;
  if (object(response) && Array.isArray(response.products)) return response.products;
  if (object(response)) {
    const candidates = Object.values(response).filter(value => object(value) && Array.isArray(value.products));
    if (candidates.length === 1) return candidates[0].products;
  }
  throw new FactoError('Facto no entregó una lista de productos válida.');
}

function detailFrom(response) {
  const found = [];
  const visit = value => {
    if (!object(value)) return;
    if ('product_id' in value && 'sku' in value) { found.push(value); return; }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) child.forEach(visit); else visit(child);
    }
  };
  visit(response);
  if (found.length !== 1) throw new FactoError('Facto no entregó un detalle único del producto.');
  return found[0];
}

function locationId(row) {
  const value = row.product_location_id ?? row.location_id ?? row.id;
  return value === undefined || value === null ? null : String(value);
}

function locationName(row, id) {
  const value = row.product_location_name ?? row.location_name ?? row.location ?? row.name;
  return typeof value === 'string' && value.trim() ? value.trim() : id;
}

async function authenticate(credentials, fetchImpl) {
  const auth = await request(fetchImpl, '/auth', { body: { grant_type: 'password', ...credentials } });
  if (!auth?.access_token) throw new FactoError('Facto no devolvió un token válido.');
  return auth;
}

async function stockWithToken(sku, token, fetchImpl) {
  const listing = productsFrom(await request(fetchImpl, `/products?${new URLSearchParams({ sku })}`, { token }));
  const matches = listing.filter(item => object(item) && item.sku === sku);
  if (matches.length !== 1) throw new FactoError(matches.length ? 'SKU duplicado en Facto.' : 'SKU no encontrado en Facto.');
  const product = detailFrom(await request(fetchImpl, `/products/${matches[0].product_id}`, { token }));
  const rows = product.inventories?.details;
  if (!Array.isArray(rows) || !rows.length) throw new FactoError(`Facto no entregó bodegas para ${sku}.`);
  const warehouses = {};
  for (const row of rows) {
    const id = locationId(row);
    const available = quantity(row.available_quantity);
    if (!id || available === null || warehouses[id]) throw new FactoError(`Inventario inválido o duplicado para ${sku}.`);
    warehouses[id] = { id, name: locationName(row, id), available };
  }
  return { sku, warehouses, checkedAt: new Date().toISOString() };
}

export function createStockReader({ credentials, fetchImpl = fetch, now = Date.now } = {}) {
  let token = null, expiresAt = 0;
  return async sku => {
    if (!token || now() >= expiresAt) {
      const auth = await authenticate(credentials, fetchImpl);
      token = auth.access_token;
      const ttl = Number(auth.expires_in);
      expiresAt = now() + (Number.isFinite(ttl) && ttl > 0 ? Math.max(60, ttl - 60) : 3540) * 1000;
    }
    return stockWithToken(String(sku).trim(), token, fetchImpl);
  };
}

export async function readStock({ credentials, sku, fetchImpl = fetch } = {}) {
  const auth = await authenticate(credentials, fetchImpl);
  return stockWithToken(String(sku).trim(), auth.access_token, fetchImpl);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log('Módulo listo. Use facto-sync.mjs para generar el snapshot diario.');
}
