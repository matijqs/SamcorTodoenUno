import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { FactoError, credentialsFromEnv, createStockReader } from './facto-stock.mjs';

export function csvSkus(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const header = lines.shift()?.split(';').map(value => value.trim()) ?? [];
  const index = header.indexOf('CODIGO');
  if (index < 0) throw new FactoError('El CSV debe contener la columna CODIGO.');
  const skus = [...new Set(lines.map(line => line.split(';')[index]?.trim()).filter(Boolean))];
  if (!skus.length) throw new FactoError('El CSV no contiene SKU.');
  return skus;
}

export function pacedFetch({ fetchImpl = fetch, sleep = delay, spacingMs = 1000 } = {}) {
  let first = true;
  return async (url, options) => {
    if (!first) await sleep(spacingMs);
    first = false;
    return fetchImpl(url, { ...options, signal: AbortSignal.timeout(15000) });
  };
}

export async function buildSnapshot({ skus, readStock, now = Date.now, progress = () => {} }) {
  const products = []; let verified = 0;
  for (const sku of skus) {
    try {
      const result = await readStock(sku);
      products.push({ sku, status: 'ok', warehouses: result.warehouses, checkedAt: result.checkedAt });
      verified++;
    } catch {
      products.push({ sku, status: 'unverified', warehouses: {}, checkedAt: null });
    }
    if (products.length % 50 === 0) progress({ processed: products.length, total: skus.length, verified });
  }
  if (!verified) throw new FactoError('Ningún SKU pudo verificarse; no se reemplaza el archivo anterior.');
  return { schemaVersion: 2, generatedAt: new Date(now()).toISOString(), status: verified === skus.length ? 'complete' : 'partial', total: skus.length, verified, products };
}

export async function saveSnapshot(path, snapshot) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  await writeFile(temp, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  await rename(temp, path);
}

async function main() {
  const skus = csvSkus(await readFile('Webprecios/files/stock-bodega.csv', 'utf8'));
  const snapshot = await buildSnapshot({ skus, readStock: createStockReader({ credentials: credentialsFromEnv(process.env), fetchImpl: pacedFetch() }), progress: value => console.log(`Progreso: ${value.processed}/${value.total}; verificados: ${value.verified}.`) });
  await saveSnapshot('Webprecios/files/stock-facto.json', snapshot);
  console.log(`Consulta terminada: ${snapshot.verified} de ${snapshot.total} SKU. Estado: ${snapshot.status}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main().catch(error => { console.error(error instanceof FactoError ? error.message : 'No se pudo actualizar el stock.'); process.exitCode = 1; });
