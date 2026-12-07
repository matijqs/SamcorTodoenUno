(function (root) {
  'use strict';
  const URL_STOCK = 'https://raw.githubusercontent.com/matijqs/SamcorTodoenUno/master/Webprecios/files/stock-facto.json';
  const CACHE_MS = 5 * 60 * 1000;
  let cached = null, loadedAt = 0, pending = null;

  function parseSnapshot(value) {
    if (!value || value.schemaVersion !== 2 || !Array.isArray(value.products)) throw new Error('Stock inválido');
    const products = new Map();
    for (const item of value.products) {
      if (!item?.sku || products.has(item.sku)) throw new Error('SKU inválido o duplicado');
      products.set(item.sku, item.status === 'ok' ? { warehouses: item.warehouses || {}, checkedAt: item.checkedAt } : null);
    }
    return { products, generatedAt: Date.parse(value.generatedAt), status: value.status };
  }

  function quantityFor(column) {
    return column === 'X 4 EFEC' || column === 'X 4 TC' ? 4 : column === 'X 2 EFEC' ? 2 : 1;
  }

  function summary(snapshot) {
    if (!snapshot) return 'Stock sin verificar: no se pudo cargar la actualización diaria.';
    const date = Number.isFinite(snapshot.generatedAt) ? new Intl.DateTimeFormat('es-CL', {
      timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(snapshot.generatedAt)) : 'fecha desconocida';
    return `Stock separado por bodega · Actualización diaria · ${date}`;
  }

  function stockView(snapshot, sku, needed, warehouseId) {
    const item = snapshot?.products.get(String(sku || '').trim());
    if (!item) return { tone: 'unknown', text: 'Stock sin verificar' };
    if (!warehouseId) {
      const rows = Object.values(item.warehouses);
      if (!rows.length) return { tone: 'unknown', text: 'Stock sin verificar' };
      return {
        tone: 'ok',
        text: rows.map(row => `${row.name}: ${new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 }).format(row.available)} u`).join(' · '),
        warehouses: rows,
      };
    }
    const row = item.warehouses[String(warehouseId)];
    if (!row) return { tone: 'unknown', text: 'Sin stock verificado en esa bodega' };
    const amount = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 }).format(row.available);
    if (row.available <= 0) return { tone: 'empty', text: `${row.name}: ${amount} u · Sin disponibilidad` };
    if (row.available < needed) return { tone: 'low', text: `${row.name}: ${amount} u · No alcanza para ${needed}` };
    return { tone: 'ok', text: `${row.name}: ${amount} u · Alcanza para ${needed}` };
  }

  async function load(fetchImpl = root.fetch.bind(root)) {
    const now = Date.now();
    if (cached && now - loadedAt < CACHE_MS) return cached;
    if (pending) return pending;
    pending = fetchImpl(URL_STOCK + '?v=' + Math.floor(now / CACHE_MS), { cache: 'no-store', credentials: 'omit' })
      .then(response => { if (!response.ok) throw new Error('Stock no disponible'); return response.json(); })
      .then(parseSnapshot).then(value => { cached = value; loadedAt = Date.now(); return value; });
    try { return await pending; } finally { pending = null; }
  }

  root.SamcorStock = { parseSnapshot, stockView, quantityFor, summary, load };
})(globalThis);
