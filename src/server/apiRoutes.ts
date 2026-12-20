import crypto from 'crypto';
import express, { type Response } from 'express';
import { and, asc, count, desc, eq, gte, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  banners,
  categories,
  customers,
  mediaAssets,
  orderItems,
  orders,
  passwordResets,
  paymentConditions,
  priceTables,
  products,
  supplierSettings,
  syncLogs,
} from '../db/schema.ts';
import { ensureInitialSeed } from '../db/seed.ts';
import {
  optionalAuth,
  requireAdmin,
  requireAuth,
  type AuthRequest,
} from '../middleware/auth.ts';
import {
  hashPassword,
  hashResetToken,
  signSessionToken,
  verifyPassword,
} from './cryptoAuth.ts';
import {
  fetchErpImage,
  findOrCreateVhsysCustomer,
  getVhsysConfigState,
  hydrateSingleVhsysProductImages,
  hydrateVhsysProductsBatch,
  isAllowedErpImageUrl,
  pushOrderToVhsys,
  refreshOrderStatusFromVhsys,
  syncCatalogFromVhsys,
  syncPendingOrdersToVhsys,
  syncVhsysProductImages,
  testVhsysConnection,
} from './vhsysConnector.ts';
import {
  formatCEP,
  formatCNPJ,
  formatPhoneBR,
  onlyDigits,
  sanitizeExternalUrl,
  validateCNPJ,
  validateEmail,
  validatePhoneBR,
} from '../lib/validators.ts';

export const apiRouter = express.Router();

// Ensure initial catalog & settings seed runs once lazily on first request
apiRouter.use(async (_req, res, next) => {
  try {
    await ensureInitialSeed();
    next();
  } catch (err) {
    console.error('Database bootstrap error:', err);
    res.status(503).json({ error: 'Serviço de banco de dados temporariamente indisponível.' });
  }
});

async function getSupplierRow() {
  const rows = await db.select().from(supplierSettings).where(eq(supplierSettings.id, 1)).limit(1);
  if (rows[0]) return rows[0];
  const fallback = await db.select().from(supplierSettings).limit(1);
  return fallback[0];
}

function sanitizeSupplier(row: typeof supplierSettings.$inferSelect) {
  return row;
}

function sanitizeCustomer(row: typeof customers.$inferSelect, priceTableName?: string | null) {
  const { passwordHash: _h, passwordSalt: _s, ...safe } = row;
  return { ...safe, priceTableName: priceTableName ?? null };
}

async function resolveCustomerForActor(req: AuthRequest) {
  if (!req.actor) return null;
  if (req.actor.customerId) {
    const found = await db
      .select()
      .from(customers)
      .where(eq(customers.id, req.actor.customerId))
      .limit(1);
    if (found[0]) return found[0];
  }
  if (req.actor.email) {
    const found = await db
      .select()
      .from(customers)
      .where(eq(customers.email, req.actor.email.toLowerCase()))
      .limit(1);
    if (found[0]) return found[0];
  }
  return null;
}

function computeProductPrice(
  product: typeof products.$inferSelect,
  priceTableId: string,
  tableMap: Map<string, typeof priceTables.$inferSelect>
): number {
  const tablePrices = product.tablePrices ?? {};
  const explicit = tablePrices[priceTableId];
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return Number(explicit.toFixed(2));
  }
  const base = parseFloat(product.basePrice);
  const tbl = tableMap.get(priceTableId);
  const discount = tbl ? parseFloat(tbl.discountPercent) : 0;
  if (Number.isFinite(discount) && discount > 0 && discount < 95) {
    return Number((base * (1 - discount / 100)).toFixed(2));
  }
  return Number((Number.isFinite(base) ? base : 0).toFixed(2));
}

function canSeePrices(
  visibility: string,
  actor: AuthRequest['actor'],
  customer: typeof customers.$inferSelect | null
): boolean {
  if (actor?.role === 'admin') return true;
  if (visibility === 'public') return true;
  if (visibility === 'authenticated') return Boolean(customer || actor);
  if (visibility === 'approved_only') return Boolean(customer && customer.status === 'approved');
  return true;
}

async function logAudit(
  actorEmail: string,
  action: string,
  entityType: string,
  entityId = '',
  details?: Record<string, unknown>
) {
  try {
    await db.insert(auditLogs).values({
      actorEmail,
      action,
      entityType,
      entityId,
      details: details ?? null,
    });
  } catch (err) {
    console.error('Audit log insert failed:', err);
  }
}

function handleError(res: Response, context: string, err: unknown) {
  console.error(`[API Error] ${context}:`, err);
  res.status(500).json({ error: 'Erro interno ao processar a solicitação. Tente novamente.' });
}

// ==========================================
// 1. PUBLIC STOREFRONT & MEDIA
// ==========================================

apiRouter.get('/bootstrap', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const supplier = await getSupplierRow();
    const [activeBanners, activeCategories, activeTables, allConditions, customer] = await Promise.all([
      db.select().from(banners).where(eq(banners.active, true)).orderBy(asc(banners.sortOrder), asc(banners.id)),
      db.select().from(categories).where(eq(categories.active, true)).orderBy(asc(categories.sortOrder), asc(categories.name)),
      db.select().from(priceTables).where(eq(priceTables.active, true)).orderBy(asc(priceTables.name)),
      db.select().from(paymentConditions).where(eq(paymentConditions.active, true)).orderBy(asc(paymentConditions.installments), asc(paymentConditions.name)),
      resolveCustomerForActor(req),
    ]);

    const tableMap = new Map(activeTables.map((t) => [t.id, t]));
    const allowedIds = customer?.allowedPaymentConditionIds;
    const filteredConditions =
      Array.isArray(allowedIds) && allowedIds.length > 0
        ? allConditions.filter((c) => allowedIds.includes(c.id))
        : allConditions;

    res.json({
      supplier: sanitizeSupplier(supplier),
      banners: activeBanners,
      categories: activeCategories,
      priceTables: activeTables,
      paymentConditions: filteredConditions,
      actor: {
        authenticated: Boolean(req.actor),
        role: req.actor?.role ?? null,
        email: req.actor?.email ?? null,
        customer: customer
          ? sanitizeCustomer(customer, tableMap.get(customer.priceTableId ?? supplier.defaultPriceTableId)?.name)
          : null,
      },
      vhsysConfigured: getVhsysConfigState().configured,
    });
  } catch (err) {
    handleError(res, 'GET /bootstrap', err);
  }
});

apiRouter.get('/media/:id', async (req, res) => {
  try {
    const id = req.params.id.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) {
      res.status(400).json({ error: 'ID inválido.' });
      return;
    }
    const rows = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).limit(1);
    const asset = rows[0];
    if (!asset) {
      res.status(404).json({ error: 'Mídia não encontrada.' });
      return;
    }
    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const safeMime = allowedMimes.has(asset.mimeType) ? asset.mimeType : 'application/octet-stream';
    const buffer = Buffer.from(asset.dataBase64, 'base64');
    res.setHeader('Content-Type', safeMime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (err) {
    handleError(res, 'GET /media/:id', err);
  }
});

// SSRF-protected image proxy for ERP product images (solves HTTP mixed-content, hotlinking, and api.vhsys.com auth headers)
apiRouter.get('/erp-image', async (req, res) => {
  try {
    const rawUrl = typeof req.query['url'] === 'string' ? req.query['url'].trim() : '';
    const safeUrl = isAllowedErpImageUrl(rawUrl);
    if (!safeUrl) {
      res.status(400).json({ error: 'URL de imagem externa não permitida.' });
      return;
    }

    const result = await fetchErpImage(safeUrl);
    if (!result.ok || !result.buffer || !result.contentType) {
      res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({
        error: result.error || 'Não foi possível carregar a imagem do ERP.',
      });
      return;
    }

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(result.buffer);
  } catch (err) {
    handleError(res, 'GET /erp-image', err);
  }
});

apiRouter.get('/catalog/products', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const supplier = await getSupplierRow();
    const customer = await resolveCustomerForActor(req);
    const allTables = await db.select().from(priceTables);
    const tableMap = new Map(allTables.map((t) => [t.id, t]));
    const activeTableId = customer?.priceTableId || supplier.defaultPriceTableId || 'padrao';
    const activeTableName = tableMap.get(activeTableId)?.name ?? 'Tabela Padrão';
    const showPrice = canSeePrices(supplier.priceVisibility, req.actor, customer);

    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    const categoryIdRaw = typeof req.query['categoryId'] === 'string' ? Number(req.query['categoryId']) : 0;
    const inStock = req.query['inStock'] === 'true';
    const sort = typeof req.query['sort'] === 'string' ? req.query['sort'] : 'name_asc';
    const page = Math.max(1, Number(req.query['page']) || 1);
    const limit = Math.min(48, Math.max(4, Number(req.query['limit']) || 12));
    const offset = (page - 1) * limit;

    const conditions = [eq(products.active, true)];
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(products.name, pattern),
          ilike(products.sku, pattern),
          ilike(products.reference, pattern),
          ilike(products.shortDescription, pattern)
        )!
      );
    }
    if (categoryIdRaw > 0 && Number.isFinite(categoryIdRaw)) {
      conditions.push(eq(products.categoryId, categoryIdRaw));
    }
    if (inStock) {
      conditions.push(
        or(
          eq(products.hasReliableStock, false),
          and(eq(products.hasReliableStock, true), gte(products.stockQty, 1))
        )!
      );
    }

    const whereClause = and(...conditions);

    let orderClause = asc(products.name);
    if (sort === 'name_desc') orderClause = desc(products.name);
    else if (sort === 'price_asc') orderClause = asc(products.basePrice);
    else if (sort === 'price_desc') orderClause = desc(products.basePrice);

    const [totalRows, rows, allCats] = await Promise.all([
      db.select({ total: count() }).from(products).where(whereClause),
      db.select().from(products).where(whereClause).orderBy(orderClause).limit(limit).offset(offset),
      db.select().from(categories),
    ]);

    const missingImageTargets = rows
      .filter((p): p is typeof p & { vhsysId: string } => Boolean(p.vhsysId && !p.imageUrl))
      .map((p) => ({ id: p.id, vhsysId: p.vhsysId }));

    const hydratedImages =
      missingImageTargets.length > 0
        ? await hydrateVhsysProductsBatch(missingImageTargets, { concurrency: 6, maxDurationMs: 8000 })
        : new Map<number, { imageUrl: string; galleryUrls: string[] }>();

    const catMap = new Map(allCats.map((c) => [c.id, c.name]));
    const items = rows.map((p) => {
      const hydrated = hydratedImages.get(p.id);
      const imageUrl = hydrated?.imageUrl ?? p.imageUrl;
      const galleryUrls = hydrated?.galleryUrls ?? p.galleryUrls ?? [];
      return {
        id: p.id,
        vhsysId: p.vhsysId,
        sku: p.sku,
        reference: p.reference,
        name: p.name,
        shortDescription: p.shortDescription,
        fullDescription: p.fullDescription,
        categoryId: p.categoryId,
        categoryName: p.categoryId ? catMap.get(p.categoryId) ?? null : null,
        unitPrice: showPrice ? computeProductPrice(p, activeTableId, tableMap) : null,
        priceTableName: showPrice ? activeTableName : null,
        unit: p.unit,
        packInfo: p.packInfo,
        stockQty: supplier.showStock && p.hasReliableStock ? p.stockQty : null,
        hasReliableStock: supplier.showStock && p.hasReliableStock,
        imageUrl,
        galleryUrls,
        active: p.active,
        minQty: Math.max(p.minQty, supplier.minOrderQty),
      };
    });

    const total = totalRows[0]?.total ?? 0;
    res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      priceVisible: showPrice,
      priceTableName: showPrice ? activeTableName : null,
    });
  } catch (err) {
    handleError(res, 'GET /catalog/products', err);
  }
});

apiRouter.get('/catalog/products/:id', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Produto inválido.' });
      return;
    }

    const supplier = await getSupplierRow();
    const customer = await resolveCustomerForActor(req);
    const allTables = await db.select().from(priceTables);
    const tableMap = new Map(allTables.map((t) => [t.id, t]));
    const activeTableId = customer?.priceTableId || supplier.defaultPriceTableId || 'padrao';
    const activeTableName = tableMap.get(activeTableId)?.name ?? 'Tabela Padrão';
    const showPrice = canSeePrices(supplier.priceVisibility, req.actor, customer);

    const rows = await db
      .select()
      .from(products)
      .where(and(eq(products.id, id), eq(products.active, true)))
      .limit(1);
    const p = rows[0];
    if (!p) {
      res.status(404).json({ error: 'Produto não encontrado.' });
      return;
    }

    let categoryName: string | null = null;
    if (p.categoryId) {
      const cat = await db.select().from(categories).where(eq(categories.id, p.categoryId)).limit(1);
      categoryName = cat[0]?.name ?? null;
    }

    let imageUrl = p.imageUrl;
    let galleryUrls = p.galleryUrls?.length ? p.galleryUrls : p.imageUrl ? [p.imageUrl] : [];

    // Lazy hydration for synced VHSYS products whose images were not yet fetched
    if (p.vhsysId && !imageUrl) {
      const hydrated = await hydrateSingleVhsysProductImages(p.id, p.vhsysId);
      if (hydrated.imageUrl) {
        imageUrl = hydrated.imageUrl;
        galleryUrls = hydrated.galleryUrls;
      }
    }

    res.json({
      product: {
        id: p.id,
        vhsysId: p.vhsysId,
        sku: p.sku,
        reference: p.reference,
        name: p.name,
        shortDescription: p.shortDescription,
        fullDescription: p.fullDescription,
        categoryId: p.categoryId,
        categoryName,
        unitPrice: showPrice ? computeProductPrice(p, activeTableId, tableMap) : null,
        priceTableName: showPrice ? activeTableName : null,
        unit: p.unit,
        packInfo: p.packInfo,
        stockQty: supplier.showStock && p.hasReliableStock ? p.stockQty : null,
        hasReliableStock: supplier.showStock && p.hasReliableStock,
        imageUrl,
        galleryUrls,
        active: p.active,
        minQty: Math.max(p.minQty, supplier.minOrderQty),
      },
    });
  } catch (err) {
    handleError(res, 'GET /catalog/products/:id', err);
  }
});

// ==========================================
// 1.5 PUBLIC RECEITA FEDERAL CNPJ LOOKUP
// ==========================================

interface CnpjLookupPayload {
  cnpj: string;
  legalName: string;
  tradeName: string;
  email: string;
  phone: string;
  status: string;
  isActive: boolean;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  source: string;
}

const CNPJ_CACHE_HIT_TTL_MS = 30 * 60 * 1000;
const CNPJ_CACHE_MISS_TTL_MS = 5 * 60 * 1000;
const CNPJ_RATE_WINDOW_MS = 5 * 60 * 1000;
const CNPJ_RATE_MAX_PER_WINDOW = 30;
const cnpjCache = new Map<string, { expiresAt: number; payload: CnpjLookupPayload | null }>();
const cnpjRateMap = new Map<string, number[]>();

function isCnpjLookupRateLimited(ipKey: string): boolean {
  const now = Date.now();
  const recent = (cnpjRateMap.get(ipKey) ?? []).filter((ts) => now - ts < CNPJ_RATE_WINDOW_MS);
  if (recent.length >= CNPJ_RATE_MAX_PER_WINDOW) {
    cnpjRateMap.set(ipKey, recent);
    return true;
  }
  recent.push(now);
  cnpjRateMap.set(ipKey, recent);
  if (cnpjRateMap.size > 500) {
    for (const [k, list] of cnpjRateMap.entries()) {
      const alive = list.filter((ts) => now - ts < CNPJ_RATE_WINDOW_MS);
      if (alive.length === 0) cnpjRateMap.delete(k);
      else cnpjRateMap.set(k, alive);
    }
  }
  return false;
}

function normalizeCnpjPhone(rawPrimary: unknown, rawSecondary?: unknown): string {
  const pick = (val: unknown): string => {
    const str = String(val ?? '').split('/')[0] ?? '';
    const digits = onlyDigits(str);
    if (digits.length === 10 || digits.length === 11) {
      return formatPhoneBR(digits);
    }
    return '';
  };
  return pick(rawPrimary) || pick(rawSecondary);
}

function normalizeCnpjEmail(raw: unknown): string {
  const str = String(raw ?? '').trim().toLowerCase().slice(0, 200);
  return validateEmail(str) ? str : '';
}

function normalizeCnpjField(raw: unknown, maxLen = 200): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, maxLen);
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 6000): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CatalogoB2B-CNPJ-Lookup/1.0',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    return { ok: response.ok && parsed !== null, status: response.status, data: parsed };
  } catch {
    clearTimeout(timer);
    return { ok: false, status: 0, data: null };
  }
}

apiRouter.get('/cnpj/:cnpj', async (req, res) => {
  try {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    if (isCnpjLookupRateLimited(clientIp)) {
      res.status(429).json({
        error: 'Muitas consultas de CNPJ em sequência. Aguarde alguns instantes e tente novamente.',
      });
      return;
    }

    const digits = onlyDigits(String(req.params.cnpj ?? ''));
    if (!/^\d{14}$/.test(digits) || !validateCNPJ(digits)) {
      res.status(400).json({ error: 'CNPJ inválido. Verifique os 14 dígitos informados.' });
      return;
    }

    const cached = cnpjCache.get(digits);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.payload) {
        res.status(404).json({ error: 'CNPJ não encontrado na base da Receita Federal.' });
        return;
      }
      res.json(cached.payload);
      return;
    }

    const formattedCnpj = formatCNPJ(digits);
    const providers: Array<{
      name: string;
      url: string;
      parse: (d: Record<string, unknown>) => CnpjLookupPayload | null;
    }> = [
      {
        name: 'brasilapi',
        url: `https://brasilapi.com.br/api/cnpj/v1/${digits}`,
        parse: (d) => {
          const legalName = normalizeCnpjField(d['razao_social']);
          if (!legalName) return null;
          const status = normalizeCnpjField(d['descricao_situacao_cadastral'] ?? 'DESCONHECIDA', 60).toUpperCase();
          const streetType = normalizeCnpjField(d['descricao_tipo_de_logradouro'], 40);
          const streetName = normalizeCnpjField(d['logradouro'], 160);
          const street = streetType && !streetName.toUpperCase().startsWith(streetType.toUpperCase())
            ? `${streetType} ${streetName}`.trim()
            : streetName;
          const cepDigits = onlyDigits(String(d['cep'] ?? ''));
          return {
            cnpj: formattedCnpj,
            legalName,
            tradeName: normalizeCnpjField(d['nome_fantasia']),
            email: normalizeCnpjEmail(d['email']),
            phone: normalizeCnpjPhone(d['ddd_telefone_1'], d['ddd_telefone_2']),
            status,
            isActive: status === 'ATIVA',
            cep: cepDigits.length === 8 ? formatCEP(cepDigits) : '',
            street,
            number: normalizeCnpjField(d['numero'], 40),
            complement: normalizeCnpjField(d['complemento'], 120),
            neighborhood: normalizeCnpjField(d['bairro'], 100),
            city: normalizeCnpjField(d['municipio'], 100),
            state: normalizeCnpjField(d['uf'], 2).toUpperCase(),
            source: 'brasilapi',
          };
        },
      },
      {
        name: 'minhareceita',
        url: `https://minhareceita.org/${digits}`,
        parse: (d) => {
          const legalName = normalizeCnpjField(d['razao_social']);
          if (!legalName) return null;
          const status = normalizeCnpjField(d['descricao_situacao_cadastral'] ?? 'DESCONHECIDA', 60).toUpperCase();
          const streetType = normalizeCnpjField(d['descricao_tipo_de_logradouro'], 40);
          const streetName = normalizeCnpjField(d['logradouro'], 160);
          const street = streetType && !streetName.toUpperCase().startsWith(streetType.toUpperCase())
            ? `${streetType} ${streetName}`.trim()
            : streetName;
          const cepDigits = onlyDigits(String(d['cep'] ?? ''));
          return {
            cnpj: formattedCnpj,
            legalName,
            tradeName: normalizeCnpjField(d['nome_fantasia']),
            email: normalizeCnpjEmail(d['email']),
            phone: normalizeCnpjPhone(d['ddd_telefone_1'], d['ddd_telefone_2']),
            status,
            isActive: status === 'ATIVA',
            cep: cepDigits.length === 8 ? formatCEP(cepDigits) : '',
            street,
            number: normalizeCnpjField(d['numero'], 40),
            complement: normalizeCnpjField(d['complemento'], 120),
            neighborhood: normalizeCnpjField(d['bairro'], 100),
            city: normalizeCnpjField(d['municipio'], 100),
            state: normalizeCnpjField(d['uf'], 2).toUpperCase(),
            source: 'minhareceita',
          };
        },
      },
      {
        name: 'receitaws',
        url: `https://www.receitaws.com.br/v1/cnpj/${digits}`,
        parse: (d) => {
          if (String(d['status'] ?? '').toUpperCase() === 'ERROR') return null;
          const legalName = normalizeCnpjField(d['nome']);
          if (!legalName) return null;
          const status = normalizeCnpjField(d['situacao'] ?? 'DESCONHECIDA', 60).toUpperCase();
          const cepDigits = onlyDigits(String(d['cep'] ?? ''));
          return {
            cnpj: formattedCnpj,
            legalName,
            tradeName: normalizeCnpjField(d['fantasia']),
            email: normalizeCnpjEmail(d['email']),
            phone: normalizeCnpjPhone(d['telefone']),
            status,
            isActive: status === 'ATIVA',
            cep: cepDigits.length === 8 ? formatCEP(cepDigits) : '',
            street: normalizeCnpjField(d['logradouro'], 160),
            number: normalizeCnpjField(d['numero'], 40),
            complement: normalizeCnpjField(d['complemento'], 120),
            neighborhood: normalizeCnpjField(d['bairro'], 100),
            city: normalizeCnpjField(d['municipio'], 100),
            state: normalizeCnpjField(d['uf'], 2).toUpperCase(),
            source: 'receitaws',
          };
        },
      },
    ];

    let allNotFound = false;
    let sawNotFound = 0;

    for (const provider of providers) {
      const result = await fetchJsonWithTimeout(provider.url);
      if (result.status === 404) {
        sawNotFound++;
        continue;
      }
      if (!result.ok || !result.data) {
        continue;
      }
      const parsed = provider.parse(result.data);
      if (parsed) {
        cnpjCache.set(digits, {
          expiresAt: Date.now() + CNPJ_CACHE_HIT_TTL_MS,
          payload: parsed,
        });
        if (cnpjCache.size > 1000) {
          const oldestKey = cnpjCache.keys().next().value;
          if (oldestKey) cnpjCache.delete(oldestKey);
        }
        res.json(parsed);
        return;
      }
    }

    allNotFound = sawNotFound >= 2;
    if (allNotFound) {
      cnpjCache.set(digits, {
        expiresAt: Date.now() + CNPJ_CACHE_MISS_TTL_MS,
        payload: null,
      });
      res.status(404).json({ error: 'CNPJ não encontrado na base da Receita Federal.' });
      return;
    }

    res.status(503).json({
      error: 'Consulta automática à Receita Federal indisponível no momento. Preencha os dados manualmente.',
    });
  } catch (err) {
    handleError(res, 'GET /cnpj/:cnpj', err);
  }
});

// ==========================================
// 2. CUSTOMER REGISTRATION, LOGIN & ACCOUNT
// ==========================================

apiRouter.post('/auth/register', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const rawCnpj = String(body['cnpj'] ?? '');
    const legalName = String(body['legalName'] ?? '').trim();
    const tradeName = String(body['tradeName'] ?? '').trim();
    const email = String(body['email'] ?? '').trim().toLowerCase();
    const phone = String(body['phone'] ?? '').trim();
    const password = String(body['password'] ?? '');
    const confirmPassword = String(body['confirmPassword'] ?? '');
    const lgpdAccepted = Boolean(body['lgpdAccepted']);

    if (!validateCNPJ(rawCnpj)) {
      res.status(400).json({ error: 'CNPJ inválido. Verifique os 14 dígitos informados.' });
      return;
    }
    if (legalName.length < 3) {
      res.status(400).json({ error: 'Informe a Razão Social completa.' });
      return;
    }
    if (tradeName.length < 2) {
      res.status(400).json({ error: 'Informe o Nome Fantasia.' });
      return;
    }
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Formato de e-mail inválido.' });
      return;
    }
    if (!validatePhoneBR(phone)) {
      res.status(400).json({ error: 'Informe um número de telefone/WhatsApp válido com DDD.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'A senha deve conter no mínimo 8 caracteres.' });
      return;
    }
    if (password !== confirmPassword) {
      res.status(400).json({ error: 'A confirmação de senha não confere.' });
      return;
    }
    if (!lgpdAccepted) {
      res.status(400).json({ error: 'É necessário aceitar a Política de Privacidade (LGPD) para cadastrar.' });
      return;
    }

    const formattedCnpj = formatCNPJ(rawCnpj);
    const existing = await db
      .select({ id: customers.id, cnpj: customers.cnpj, email: customers.email })
      .from(customers)
      .where(or(eq(customers.cnpj, formattedCnpj), eq(customers.email, email)))
      .limit(1);

    if (existing[0]) {
      const conflictField = existing[0].cnpj === formattedCnpj ? 'CNPJ' : 'E-mail';
      res.status(409).json({
        error: `${conflictField} já cadastrado na plataforma. Faça login ou recupere sua senha.`,
      });
      return;
    }

    const supplier = await getSupplierRow();
    const { hash, salt } = hashPassword(password);
    const initialStatus = supplier.autoApproveCustomers ? 'approved' : 'pending';

    const inserted = await db
      .insert(customers)
      .values({
        cnpj: formattedCnpj,
        legalName,
        tradeName,
        email,
        phone,
        contactName: String(body['contactName'] ?? '').trim(),
        cep: String(body['cep'] ?? '').trim(),
        street: String(body['street'] ?? '').trim(),
        number: String(body['number'] ?? '').trim(),
        complement: String(body['complement'] ?? '').trim(),
        neighborhood: String(body['neighborhood'] ?? '').trim(),
        city: String(body['city'] ?? '').trim(),
        state: String(body['state'] ?? '').trim().toUpperCase().slice(0, 2),
        passwordHash: hash,
        passwordSalt: salt,
        status: initialStatus,
        priceTableId: supplier.defaultPriceTableId || 'padrao',
        lgpdConsentAt: new Date(),
      })
      .returning();

    const customer = inserted[0];

    // Query VHSYS to link existing CNPJ or register new customer in ERP
    const vhsysSync = await findOrCreateVhsysCustomer(customer);
    const refreshed = await db
      .select()
      .from(customers)
      .where(eq(customers.id, customer.id))
      .limit(1);
    const finalCustomer = refreshed[0] ?? customer;

    const token = signSessionToken({
      sub: `customer:${finalCustomer.id}`,
      role: 'customer',
      customerId: finalCustomer.id,
      email: finalCustomer.email,
    });

    res.status(201).json({
      token,
      customer: sanitizeCustomer(finalCustomer),
      vhsysSync,
      message:
        initialStatus === 'approved'
          ? 'Cadastro realizado e liberado para pedidos!'
          : 'Cadastro enviado! Aguardando aprovação do administrador para envio de pedidos.',
    });
  } catch (err) {
    handleError(res, 'POST /auth/register', err);
  }
});

apiRouter.post('/auth/login', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const email = String(body['email'] ?? '').trim().toLowerCase();
    const password = String(body['password'] ?? '');

    if (!validateEmail(email) || !password) {
      res.status(400).json({ error: 'Informe e-mail e senha válidos.' });
      return;
    }

    const rows = await db.select().from(customers).where(eq(customers.email, email)).limit(1);
    const customer = rows[0];
    if (!customer || !verifyPassword(password, customer.passwordHash, customer.passwordSalt)) {
      res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      return;
    }

    if (customer.status === 'blocked') {
      res.status(403).json({
        error: 'Seu acesso está temporariamente bloqueado. Entre em contato com o comercial via WhatsApp.',
      });
      return;
    }

    const token = signSessionToken({
      sub: `customer:${customer.id}`,
      role: 'customer',
      customerId: customer.id,
      email: customer.email,
    });

    res.json({
      token,
      customer: sanitizeCustomer(customer),
    });
  } catch (err) {
    handleError(res, 'POST /auth/login', err);
  }
});

apiRouter.post('/auth/forgot-password', async (req, res) => {
  try {
    const email = String((req.body as Record<string, unknown>)?.['email'] ?? '').trim().toLowerCase();
    if (!validateEmail(email)) {
      res.status(400).json({ error: 'Informe um e-mail válido.' });
      return;
    }

    const rows = await db.select().from(customers).where(eq(customers.email, email)).limit(1);
    const customer = rows[0];
    if (!customer) {
      res.json({
        ok: true,
        message: 'Se o e-mail estiver cadastrado, um código de recuperação foi gerado.',
      });
      return;
    }

    const rawCode = String(crypto.randomInt(100000, 999999));
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await db.insert(passwordResets).values({
      customerId: customer.id,
      tokenHash: hashResetToken(rawCode),
      expiresAt,
    });

    await logAudit(email, 'PASSWORD_RESET_REQUESTED', 'customer', String(customer.id));

    // In production SMTP/WhatsApp dispatches this code; when no SMTP is configured, guide contacting supplier support
    res.json({
      ok: true,
      message:
        'Solicitação registrada com validade de 30 minutos. Caso não receba o código por e-mail corporativo, confirme com nossa equipe comercial pelo WhatsApp.',
    });
  } catch (err) {
    handleError(res, 'POST /auth/forgot-password', err);
  }
});

apiRouter.post('/auth/reset-password', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const email = String(body['email'] ?? '').trim().toLowerCase();
    const code = String(body['code'] ?? '').trim();
    const newPassword = String(body['newPassword'] ?? '');

    if (!validateEmail(email) || !code || newPassword.length < 8) {
      res.status(400).json({ error: 'Preencha e-mail, código de recuperação e nova senha (mín. 8 caracteres).' });
      return;
    }

    const rows = await db.select().from(customers).where(eq(customers.email, email)).limit(1);
    const customer = rows[0];
    if (!customer) {
      res.status(400).json({ error: 'Código de recuperação inválido ou expirado.' });
      return;
    }

    const tokenHash = hashResetToken(code);
    const resets = await db
      .select()
      .from(passwordResets)
      .where(and(eq(passwordResets.customerId, customer.id), eq(passwordResets.tokenHash, tokenHash)))
      .orderBy(desc(passwordResets.createdAt))
      .limit(1);

    const resetRow = resets[0];
    if (!resetRow || resetRow.usedAt || resetRow.expiresAt < new Date()) {
      res.status(400).json({ error: 'Código de recuperação inválido ou expirado.' });
      return;
    }

    const { hash, salt } = hashPassword(newPassword);
    await db
      .update(customers)
      .set({ passwordHash: hash, passwordSalt: salt, updatedAt: new Date() })
      .where(eq(customers.id, customer.id));
    await db.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.id, resetRow.id));

    res.json({ ok: true, message: 'Senha redefinida com sucesso. Você já pode entrar.' });
  } catch (err) {
    handleError(res, 'POST /auth/reset-password', err);
  }
});

apiRouter.get('/auth/me', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    let priceTableName: string | null = null;
    if (customer?.priceTableId) {
      const tbl = await db
        .select()
        .from(priceTables)
        .where(eq(priceTables.id, customer.priceTableId))
        .limit(1);
      priceTableName = tbl[0]?.name ?? null;
    }
    res.json({
      role: req.actor!.role,
      email: req.actor!.email,
      displayName: req.actor!.displayName ?? null,
      customer: customer ? sanitizeCustomer(customer, priceTableName) : null,
    });
  } catch (err) {
    handleError(res, 'GET /auth/me', err);
  }
});

apiRouter.patch('/customer/profile', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    if (!customer) {
      res.status(404).json({ error: 'Perfil de cliente B2B não encontrado.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const tradeName = String(body['tradeName'] ?? customer.tradeName).trim();
    const phone = String(body['phone'] ?? customer.phone).trim();
    if (!validatePhoneBR(phone)) {
      res.status(400).json({ error: 'Telefone/WhatsApp inválido.' });
      return;
    }

    const updated = await db
      .update(customers)
      .set({
        tradeName: tradeName || customer.tradeName,
        phone,
        contactName: String(body['contactName'] ?? customer.contactName).trim(),
        cep: String(body['cep'] ?? customer.cep).trim(),
        street: String(body['street'] ?? customer.street).trim(),
        number: String(body['number'] ?? customer.number).trim(),
        complement: String(body['complement'] ?? customer.complement).trim(),
        neighborhood: String(body['neighborhood'] ?? customer.neighborhood).trim(),
        city: String(body['city'] ?? customer.city).trim(),
        state: String(body['state'] ?? customer.state).trim().toUpperCase().slice(0, 2),
        updatedAt: new Date(),
      })
      .where(eq(customers.id, customer.id))
      .returning();

    res.json({ customer: sanitizeCustomer(updated[0]) });
  } catch (err) {
    handleError(res, 'PATCH /customer/profile', err);
  }
});

apiRouter.post('/customer/change-password', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    if (!customer) {
      res.status(404).json({ error: 'Cliente não encontrado.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const currentPassword = String(body['currentPassword'] ?? '');
    const newPassword = String(body['newPassword'] ?? '');

    if (!verifyPassword(currentPassword, customer.passwordHash, customer.passwordSalt)) {
      res.status(400).json({ error: 'Senha atual incorreta.' });
      return;
    }
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'A nova senha deve ter no mínimo 8 caracteres.' });
      return;
    }

    const { hash, salt } = hashPassword(newPassword);
    await db
      .update(customers)
      .set({ passwordHash: hash, passwordSalt: salt, updatedAt: new Date() })
      .where(eq(customers.id, customer.id));

    res.json({ ok: true, message: 'Senha alterada com sucesso.' });
  } catch (err) {
    handleError(res, 'POST /customer/change-password', err);
  }
});

apiRouter.post('/customer/lgpd-deletion-request', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    if (!customer) {
      res.status(404).json({ error: 'Cliente não encontrado.' });
      return;
    }
    const now = new Date();
    await db
      .update(customers)
      .set({ lgpdDeletionRequestedAt: now, updatedAt: now })
      .where(eq(customers.id, customer.id));
    await logAudit(customer.email, 'LGPD_DELETION_REQUESTED', 'customer', String(customer.id), {
      cnpj: customer.cnpj,
    });
    res.json({
      ok: true,
      requestedAt: now.toISOString(),
      message:
        'Solicitação de exclusão/anonimização registrada (LGPD). O departamento fiscal processará preservando documentos fiscais obrigatórios por lei.',
    });
  } catch (err) {
    handleError(res, 'POST /customer/lgpd-deletion-request', err);
  }
});

// ==========================================
// 3. ORDERS & CHECKOUT
// ==========================================

const GUEST_ORDER_WINDOW_MS = 15 * 60 * 1000;
const GUEST_ORDER_MAX_PER_WINDOW = 15;
const guestOrderAttempts = new Map<string, number[]>();

function isGuestOrderRateLimited(ipKey: string): boolean {
  const now = Date.now();
  const recent = (guestOrderAttempts.get(ipKey) ?? []).filter((ts) => now - ts < GUEST_ORDER_WINDOW_MS);
  if (recent.length >= GUEST_ORDER_MAX_PER_WINDOW) {
    guestOrderAttempts.set(ipKey, recent);
    return true;
  }
  recent.push(now);
  guestOrderAttempts.set(ipKey, recent);
  if (guestOrderAttempts.size > 500) {
    for (const [k, list] of guestOrderAttempts.entries()) {
      const alive = list.filter((ts) => now - ts < GUEST_ORDER_WINDOW_MS);
      if (alive.length === 0) guestOrderAttempts.delete(k);
      else guestOrderAttempts.set(k, alive);
    }
  }
  return false;
}

function sanitizeGuestOrderResponse<T extends Record<string, unknown>>(orderRow: T) {
  const { erpResponse: _raw, erpError: _err, idempotencyKey: _idem, ...safeOrder } = orderRow;
  return safeOrder;
}

apiRouter.post('/orders', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const authenticatedCustomer = await resolveCustomerForActor(req);
    const isGuestCheckout = !authenticatedCustomer;
    const supplier = await getSupplierRow();

    let customer = authenticatedCustomer;
    let guestContactNote = '';

    if (customer) {
      if (customer.status === 'blocked') {
        res.status(403).json({ error: 'Sua conta está bloqueada para novos pedidos.' });
        return;
      }
      if (customer.status !== 'approved') {
        res.status(403).json({
          error: 'Seu cadastro aguarda aprovação comercial do administrador antes de enviar pedidos.',
        });
        return;
      }
    } else {
      const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
      if (isGuestOrderRateLimited(clientIp)) {
        res.status(429).json({
          error: 'Muitos pedidos enviados em sequência. Aguarde alguns minutos e tente novamente.',
        });
        return;
      }

      const rawBuyer =
        body['buyer'] && typeof body['buyer'] === 'object'
          ? (body['buyer'] as Record<string, unknown>)
          : {};
      const rawCnpj = String(rawBuyer['cnpj'] ?? '');
      const legalName = String(rawBuyer['legalName'] ?? '').trim().slice(0, 200);
      const tradeName = String(rawBuyer['tradeName'] ?? '').trim().slice(0, 200);
      const email = String(rawBuyer['email'] ?? '').trim().toLowerCase().slice(0, 200);
      const phone = String(rawBuyer['phone'] ?? '').trim().slice(0, 40);

      if (!validateCNPJ(rawCnpj)) {
        res.status(400).json({ error: 'CNPJ inválido. Verifique os 14 dígitos informados.' });
        return;
      }
      if (legalName.length < 3) {
        res.status(400).json({ error: 'Informe a Razão Social completa.' });
        return;
      }
      if (tradeName.length < 2) {
        res.status(400).json({ error: 'Informe o Nome Fantasia.' });
        return;
      }
      if (!validateEmail(email)) {
        res.status(400).json({ error: 'Formato de e-mail inválido.' });
        return;
      }
      if (!validatePhoneBR(phone)) {
        res.status(400).json({ error: 'Informe um número de telefone/WhatsApp válido com DDD.' });
        return;
      }

      const formattedCnpj = formatCNPJ(rawCnpj);
      const existingByCnpj = await db
        .select()
        .from(customers)
        .where(eq(customers.cnpj, formattedCnpj))
        .limit(1);

      if (existingByCnpj[0]) {
        if (existingByCnpj[0].status === 'blocked') {
          res.status(403).json({
            error: 'Este CNPJ está temporariamente indisponível para novos pedidos. Fale com o comercial.',
          });
          return;
        }
        // Attach order without mutating the existing customer's profile, credentials, or status
        customer = existingByCnpj[0];
        if (
          customer.email.toLowerCase() !== email ||
          onlyDigits(customer.phone) !== onlyDigits(phone) ||
          customer.legalName.toLowerCase() !== legalName.toLowerCase()
        ) {
          guestContactNote = `[Contato informado no pedido: ${legalName} (${tradeName}) | ${email} | ${phone}]`;
        }
        if (!customer.vhsysId) {
          await findOrCreateVhsysCustomer(customer);
          const refreshed = await db
            .select()
            .from(customers)
            .where(eq(customers.id, customer.id))
            .limit(1);
          if (refreshed[0]) customer = refreshed[0];
        }
      } else {
        const existingByEmail = await db
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.email, email))
          .limit(1);
        if (existingByEmail[0]) {
          res.status(409).json({
            error: 'Este e-mail já está vinculado a outro CNPJ. Informe outro e-mail ou acesse sua conta.',
          });
          return;
        }

        // Random non-interactive password satisfies NOT NULL constraint without exposing account login
        const { hash, salt } = hashPassword(crypto.randomBytes(32).toString('hex'));
        const inserted = await db
          .insert(customers)
          .values({
            cnpj: formattedCnpj,
            legalName,
            tradeName,
            email,
            phone,
            passwordHash: hash,
            passwordSalt: salt,
            status: 'approved',
            priceTableId: supplier.defaultPriceTableId || 'padrao',
            lgpdConsentAt: new Date(),
          })
          .returning();

        customer = inserted[0];
        await findOrCreateVhsysCustomer(customer);
        const refreshed = await db
          .select()
          .from(customers)
          .where(eq(customers.id, customer.id))
          .limit(1);
        if (refreshed[0]) customer = refreshed[0];
      }
    }

    const idempotencyKey = String(body['idempotencyKey'] ?? '').trim();
    const paymentConditionId = String(body['paymentConditionId'] ?? '').trim();
    const userNotes = String(body['notes'] ?? '').trim().slice(0, 800);
    const notes = [userNotes, guestContactNote].filter(Boolean).join('\n').slice(0, 1000);
    const rawItems = Array.isArray(body['items']) ? (body['items'] as Array<{ productId?: number; quantity?: number }>) : [];

    if (!idempotencyKey || idempotencyKey.length < 8) {
      res.status(400).json({ error: 'Chave de controle de duplicidade ausente.' });
      return;
    }
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Adicione ao menos um produto ao carrinho.' });
      return;
    }

    // Idempotency check: prevent duplicate order on repeated click/retry
    const existingOrder = await db
      .select()
      .from(orders)
      .where(and(eq(orders.idempotencyKey, idempotencyKey), eq(orders.customerId, customer.id)))
      .limit(1);
    if (existingOrder[0]) {
      const existingItems = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, existingOrder[0].id));
      const payloadOrder = isGuestCheckout
        ? sanitizeGuestOrderResponse(existingOrder[0] as unknown as Record<string, unknown>)
        : existingOrder[0];
      res.json({
        order: { ...payloadOrder, items: existingItems },
        deduplicated: true,
      });
      return;
    }

    // Validate payment condition against active (and for signed-in users, authorized) commercial conditions
    const condRows = await db
      .select()
      .from(paymentConditions)
      .where(and(eq(paymentConditions.id, paymentConditionId), eq(paymentConditions.active, true)))
      .limit(1);
    const condition = condRows[0];
    if (!condition) {
      res.status(400).json({ error: 'Condição de pagamento selecionada não está disponível.' });
      return;
    }
    if (
      !isGuestCheckout &&
      Array.isArray(customer.allowedPaymentConditionIds) &&
      customer.allowedPaymentConditionIds.length > 0 &&
      !customer.allowedPaymentConditionIds.includes(condition.id)
    ) {
      res.status(403).json({ error: 'Condição de pagamento não autorizada para este cadastro.' });
      return;
    }

    const allTables = await db.select().from(priceTables);
    const tableMap = new Map(allTables.map((t) => [t.id, t]));
    // Unauthenticated guest orders always use the default catalog price table
    const activeTableId = isGuestCheckout
      ? supplier.defaultPriceTableId || 'padrao'
      : customer.priceTableId || supplier.defaultPriceTableId || 'padrao';

    // Validate products & recalculate authoritative server-side prices
    const productIds = [...new Set(rawItems.map((i) => Number(i.productId)).filter((n) => Number.isInteger(n) && n > 0))];
    if (productIds.length === 0) {
      res.status(400).json({ error: 'Itens de pedido inválidos.' });
      return;
    }

    const dbProducts = await db
      .select()
      .from(products)
      .where(and(inArray(products.id, productIds), eq(products.active, true)));
    const prodMap = new Map(dbProducts.map((p) => [p.id, p]));

    const computedItems: Array<{
      productId: number;
      vhsysProductId: string | null;
      sku: string;
      productName: string;
      unit: string;
      quantity: number;
      unitPrice: string;
      subtotal: string;
    }> = [];

    let totalOrderValue = 0;
    for (const reqItem of rawItems) {
      const pid = Number(reqItem.productId);
      const qty = Math.floor(Number(reqItem.quantity));
      const prod = prodMap.get(pid);
      if (!prod) {
        res.status(400).json({ error: `Produto #${pid} não está mais disponível no catálogo.` });
        return;
      }
      const minRequired = Math.max(prod.minQty, supplier.minOrderQty);
      if (!Number.isFinite(qty) || qty < minRequired) {
        res.status(400).json({
          error: `Quantidade mínima para "${prod.name}" é ${minRequired} ${prod.unit}.`,
        });
        return;
      }
      if (supplier.showStock && prod.hasReliableStock && prod.stockQty !== null && qty > prod.stockQty) {
        res.status(400).json({
          error: `Estoque insuficiente para "${prod.name}". Disponível: ${prod.stockQty} ${prod.unit}.`,
        });
        return;
      }

      const unitPrice = computeProductPrice(prod, activeTableId, tableMap);
      const itemSubtotal = Number((unitPrice * qty).toFixed(2));
      totalOrderValue = Number((totalOrderValue + itemSubtotal).toFixed(2));

      computedItems.push({
        productId: prod.id,
        vhsysProductId: prod.vhsysId,
        sku: prod.sku,
        productName: prod.name,
        unit: prod.unit,
        quantity: qty,
        unitPrice: unitPrice.toFixed(2),
        subtotal: itemSubtotal.toFixed(2),
      });
    }

    const orderNumber = `PED-${new Date().getFullYear()}${String(Date.now()).slice(-6)}`;
    const insertedOrders = await db
      .insert(orders)
      .values({
        idempotencyKey,
        orderNumber,
        customerId: customer.id,
        paymentConditionId: condition.id,
        paymentConditionName: condition.name,
        installments: condition.installments,
        subtotal: totalOrderValue.toFixed(2),
        total: totalOrderValue.toFixed(2),
        notes,
        status: 'Pedido recebido',
        erpSyncStatus: 'pending_erp',
      })
      .returning();

    const createdOrder = insertedOrders[0];
    const insertedItems = await db
      .insert(orderItems)
      .values(computedItems.map((it) => ({ ...it, orderId: createdOrder.id })))
      .returning();

    // Push directly to VHSYS ERP as Sales Order
    const erpResult = await pushOrderToVhsys(createdOrder.id);

    const refreshedOrder = await db
      .select()
      .from(orders)
      .where(eq(orders.id, createdOrder.id))
      .limit(1);

    const finalOrderRow = refreshedOrder[0] ?? createdOrder;
    res.status(201).json({
      order: {
        ...(isGuestCheckout
          ? sanitizeGuestOrderResponse(finalOrderRow as unknown as Record<string, unknown>)
          : finalOrderRow),
        items: insertedItems,
      },
      erpResult: isGuestCheckout
        ? {
            ok: erpResult.ok,
            erpSyncStatus: erpResult.erpSyncStatus,
            vhsysOrderNumber: erpResult.vhsysOrderNumber,
            status: erpResult.status,
          }
        : erpResult,
    });
  } catch (err) {
    handleError(res, 'POST /orders', err);
  }
});

apiRouter.get('/customer/orders', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    if (!customer) {
      res.json({ orders: [] });
      return;
    }

    const customerOrders = await db
      .select()
      .from(orders)
      .where(eq(orders.customerId, customer.id))
      .orderBy(desc(orders.createdAt));

    if (customerOrders.length === 0) {
      res.json({ orders: [] });
      return;
    }

    const orderIds = customerOrders.map((o) => o.id);
    const items = await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds));
    const itemsByOrder = new Map<number, typeof items>();
    for (const it of items) {
      const list = itemsByOrder.get(it.orderId) ?? [];
      list.push(it);
      itemsByOrder.set(it.orderId, list);
    }

    res.json({
      orders: customerOrders.map((o) => ({
        ...o,
        erpResponse: undefined,
        items: itemsByOrder.get(o.id) ?? [],
      })),
    });
  } catch (err) {
    handleError(res, 'GET /customer/orders', err);
  }
});

apiRouter.post('/customer/orders/:id/sync-status', requireAuth, async (req: AuthRequest, res) => {
  try {
    const customer = await resolveCustomerForActor(req);
    const orderId = Number(req.params.id);
    if (!customer || !Number.isInteger(orderId)) {
      res.status(400).json({ error: 'Pedido inválido.' });
      return;
    }
    const owned = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.customerId, customer.id)))
      .limit(1);
    if (!owned[0]) {
      res.status(404).json({ error: 'Pedido não encontrado.' });
      return;
    }

    const result = await refreshOrderStatusFromVhsys(orderId);
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /customer/orders/:id/sync-status', err);
  }
});

// ==========================================
// 4. ADMIN PANEL ROUTES (PROTECTED VIA FIREBASE AUTH)
// ==========================================

apiRouter.get('/admin/dashboard', requireAdmin, async (_req, res) => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [
      supplier,
      totalCustomersRow,
      newCustomersRow,
      pendingCustomersRow,
      totalOrdersRow,
      pendingOrdersRow,
      approvedOrdersRow,
      orderValueRow,
      recentSyncLogs,
      recentAuditLogs,
    ] = await Promise.all([
      getSupplierRow(),
      db.select({ total: count() }).from(customers),
      db.select({ total: count() }).from(customers).where(gte(customers.createdAt, sevenDaysAgo)),
      db.select({ total: count() }).from(customers).where(eq(customers.status, 'pending')),
      db.select({ total: count() }).from(orders),
      db
        .select({ total: count() })
        .from(orders)
        .where(inArray(orders.status, ['Pedido recebido', 'Em análise'])),
      db
        .select({ total: count() })
        .from(orders)
        .where(inArray(orders.status, ['Aprovado', 'Em separação', 'Enviado', 'Concluído'])),
      db.select({ sum: sql<string>`coalesce(sum(${orders.total}), 0)` }).from(orders),
      db.select().from(syncLogs).orderBy(desc(syncLogs.createdAt)).limit(15),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(15),
    ]);

    res.json({
      kpis: {
        totalCustomers: totalCustomersRow[0]?.total ?? 0,
        newCustomers7d: newCustomersRow[0]?.total ?? 0,
        pendingCustomers: pendingCustomersRow[0]?.total ?? 0,
        totalOrders: totalOrdersRow[0]?.total ?? 0,
        pendingOrders: pendingOrdersRow[0]?.total ?? 0,
        approvedOrders: approvedOrdersRow[0]?.total ?? 0,
        totalOrderValue: parseFloat(orderValueRow[0]?.sum ?? '0') || 0,
        lastSyncAt: supplier.lastSyncAt,
        vhsysStatus: supplier.vhsysStatus,
        vhsysConfigured: getVhsysConfigState().configured,
      },
      syncLogs: recentSyncLogs,
      auditLogs: recentAuditLogs,
    });
  } catch (err) {
    handleError(res, 'GET /admin/dashboard', err);
  }
});

apiRouter.get('/admin/settings', requireAdmin, async (_req, res) => {
  try {
    const supplier = await getSupplierRow();
    const [allPriceTables, allConditions] = await Promise.all([
      db.select().from(priceTables).orderBy(asc(priceTables.name)),
      db.select().from(paymentConditions).orderBy(asc(paymentConditions.installments), asc(paymentConditions.name)),
    ]);
    res.json({
      supplier: sanitizeSupplier(supplier),
      priceTables: allPriceTables,
      paymentConditions: allConditions,
      vhsysConfig: getVhsysConfigState(),
    });
  } catch (err) {
    handleError(res, 'GET /admin/settings', err);
  }
});

apiRouter.put('/admin/settings', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const current = await getSupplierRow();

    const allowedVisibility = new Set(['public', 'authenticated', 'approved_only']);
    const priceVisibility = allowedVisibility.has(String(body['priceVisibility']))
      ? String(body['priceVisibility'])
      : current.priceVisibility;

    const rawWebsite = typeof body['website'] === 'string' ? body['website'].trim() : current.website;
    const safeWebsite = rawWebsite ? sanitizeExternalUrl(rawWebsite) ?? current.website : '';

    const socialRaw = (body['socialLinks'] as Record<string, string> | undefined) ?? current.socialLinks;
    const safeSocials: { instagram?: string; linkedin?: string; facebook?: string } = {};
    for (const key of ['instagram', 'linkedin', 'facebook'] as const) {
      const val = socialRaw?.[key];
      if (val && typeof val === 'string') {
        const clean = sanitizeExternalUrl(val);
        if (clean) safeSocials[key] = clean;
      }
    }

    const updated = await db
      .update(supplierSettings)
      .set({
        companyName: String(body['companyName'] ?? current.companyName).trim() || current.companyName,
        legalName: String(body['legalName'] ?? current.legalName).trim(),
        cnpj: String(body['cnpj'] ?? current.cnpj).trim(),
        logoUrl:
          body['logoUrl'] === null
            ? null
            : typeof body['logoUrl'] === 'string'
              ? sanitizeExternalUrl(body['logoUrl']) ?? current.logoUrl
              : current.logoUrl,
        phone: String(body['phone'] ?? current.phone).trim(),
        whatsapp: onlyDigits(String(body['whatsapp'] ?? current.whatsapp)) || current.whatsapp,
        email: String(body['email'] ?? current.email).trim(),
        address: String(body['address'] ?? current.address).trim(),
        website: safeWebsite,
        aboutText: String(body['aboutText'] ?? current.aboutText).trim(),
        socialLinks: safeSocials,
        defaultPriceTableId: String(body['defaultPriceTableId'] ?? current.defaultPriceTableId),
        autoApproveCustomers:
          typeof body['autoApproveCustomers'] === 'boolean'
            ? body['autoApproveCustomers']
            : current.autoApproveCustomers,
        priceVisibility,
        minOrderQty: Math.max(1, Number(body['minOrderQty'] ?? current.minOrderQty) || 1),
        showStock: typeof body['showStock'] === 'boolean' ? body['showStock'] : current.showStock,
        syncFrequencyMinutes: Math.max(5, Number(body['syncFrequencyMinutes'] ?? current.syncFrequencyMinutes) || 30),
        privacyPolicyText: String(body['privacyPolicyText'] ?? current.privacyPolicyText).trim(),
        updatedAt: new Date(),
      })
      .where(eq(supplierSettings.id, current.id))
      .returning();

    await logAudit(req.actor!.email, 'SUPPLIER_SETTINGS_UPDATED', 'supplier_settings', String(current.id));
    res.json({ supplier: sanitizeSupplier(updated[0]) });
  } catch (err) {
    handleError(res, 'PUT /admin/settings', err);
  }
});

apiRouter.post('/admin/media', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const body = req.body as { dataUrl?: string };
    const dataUrl = String(body?.dataUrl ?? '');
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Formato de imagem inválido. Envie PNG, JPG ou WEBP.' });
      return;
    }

    const mimeType = match[1];
    const dataBase64 = match[2];
    const sizeBytes = Buffer.byteLength(dataBase64, 'base64');
    if (sizeBytes > 2 * 1024 * 1024) {
      res.status(413).json({ error: 'Imagem excede o limite de 2 MB.' });
      return;
    }

    const id = crypto.randomBytes(12).toString('hex');
    await db.insert(mediaAssets).values({ id, mimeType, dataBase64, sizeBytes });
    await logAudit(req.actor!.email, 'MEDIA_UPLOADED', 'media_assets', id, { mimeType, sizeBytes });

    res.status(201).json({ id, url: `/api/media/${id}` });
  } catch (err) {
    handleError(res, 'POST /admin/media', err);
  }
});

// Banners CRUD
apiRouter.get('/admin/banners', requireAdmin, async (_req, res) => {
  try {
    const rows = await db.select().from(banners).orderBy(asc(banners.sortOrder), asc(banners.id));
    res.json({ banners: rows });
  } catch (err) {
    handleError(res, 'GET /admin/banners', err);
  }
});

apiRouter.post('/admin/banners', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const title = String(body['title'] ?? '').trim();
    const imageUrl = sanitizeExternalUrl(String(body['imageUrl'] ?? ''));
    if (!title || !imageUrl) {
      res.status(400).json({ error: 'Informe título e imagem válida para o banner.' });
      return;
    }
    const linkType = ['category', 'product', 'external', 'none'].includes(String(body['linkType']))
      ? String(body['linkType'])
      : 'none';
    const rawTarget = String(body['linkTarget'] ?? '').trim();
    const linkTarget = linkType === 'external' ? sanitizeExternalUrl(rawTarget) ?? '' : rawTarget;

    const inserted = await db
      .insert(banners)
      .values({
        title,
        description: String(body['description'] ?? '').trim(),
        imageUrl,
        linkType,
        linkTarget,
        active: body['active'] !== false,
        sortOrder: Number(body['sortOrder'] ?? 0) || 0,
      })
      .returning();

    await logAudit(req.actor!.email, 'BANNER_CREATED', 'banner', String(inserted[0].id));
    res.status(201).json({ banner: inserted[0] });
  } catch (err) {
    handleError(res, 'POST /admin/banners', err);
  }
});

apiRouter.put('/admin/banners/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Banner inválido.' });
      return;
    }
    const existingRows = await db.select().from(banners).where(eq(banners.id, id)).limit(1);
    const current = existingRows[0];
    if (!current) {
      res.status(404).json({ error: 'Banner não encontrado.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const linkType = ['category', 'product', 'external', 'none'].includes(String(body['linkType']))
      ? String(body['linkType'])
      : current.linkType;
    const rawTarget =
      body['linkTarget'] !== undefined ? String(body['linkTarget']).trim() : current.linkTarget;
    const linkTarget = linkType === 'external' ? sanitizeExternalUrl(rawTarget) ?? '' : rawTarget;

    const updated = await db
      .update(banners)
      .set({
        title: body['title'] !== undefined ? String(body['title']).trim() : current.title,
        description: body['description'] !== undefined ? String(body['description']).trim() : current.description,
        imageUrl:
          body['imageUrl'] !== undefined
            ? sanitizeExternalUrl(String(body['imageUrl'])) ?? current.imageUrl
            : current.imageUrl,
        linkType,
        linkTarget,
        active: typeof body['active'] === 'boolean' ? body['active'] : current.active,
        sortOrder: body['sortOrder'] !== undefined ? Number(body['sortOrder']) || 0 : current.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(banners.id, id))
      .returning();

    await logAudit(req.actor!.email, 'BANNER_UPDATED', 'banner', String(id));
    res.json({ banner: updated[0] });
  } catch (err) {
    handleError(res, 'PUT /admin/banners/:id', err);
  }
});

apiRouter.delete('/admin/banners/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Banner inválido.' });
      return;
    }
    await db.delete(banners).where(eq(banners.id, id));
    await logAudit(req.actor!.email, 'BANNER_DELETED', 'banner', String(id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, 'DELETE /admin/banners/:id', err);
  }
});

// Customers management
apiRouter.get('/admin/customers', requireAdmin, async (req, res) => {
  try {
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'].trim() : '';

    const conditions = [];
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(customers.cnpj, pattern),
          ilike(customers.legalName, pattern),
          ilike(customers.tradeName, pattern),
          ilike(customers.email, pattern)
        )!
      );
    }
    if (['pending', 'approved', 'blocked'].includes(statusFilter)) {
      conditions.push(eq(customers.status, statusFilter));
    }

    const [rows, tables] = await Promise.all([
      conditions.length > 0
        ? db.select().from(customers).where(and(...conditions)).orderBy(desc(customers.createdAt))
        : db.select().from(customers).orderBy(desc(customers.createdAt)),
      db.select().from(priceTables),
    ]);

    const tableMap = new Map(tables.map((t) => [t.id, t.name]));
    res.json({
      customers: rows.map((c) => sanitizeCustomer(c, c.priceTableId ? tableMap.get(c.priceTableId) : null)),
    });
  } catch (err) {
    handleError(res, 'GET /admin/customers', err);
  }
});

apiRouter.patch('/admin/customers/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Cliente inválido.' });
      return;
    }
    const existing = await db.select().from(customers).where(eq(customers.id, id)).limit(1);
    const current = existing[0];
    if (!current) {
      res.status(404).json({ error: 'Cliente não encontrado.' });
      return;
    }

    const body = req.body as Record<string, unknown>;
    const status = ['pending', 'approved', 'blocked'].includes(String(body['status']))
      ? String(body['status'])
      : current.status;
    const priceTableId =
      typeof body['priceTableId'] === 'string' && body['priceTableId']
        ? body['priceTableId']
        : current.priceTableId;
    const allowedPaymentConditionIds =
      body['allowedPaymentConditionIds'] === null
        ? null
        : Array.isArray(body['allowedPaymentConditionIds'])
          ? (body['allowedPaymentConditionIds'] as string[]).map(String)
          : current.allowedPaymentConditionIds;

    const updated = await db
      .update(customers)
      .set({
        status,
        priceTableId,
        allowedPaymentConditionIds,
        updatedAt: new Date(),
      })
      .where(eq(customers.id, id))
      .returning();

    await logAudit(req.actor!.email, 'CUSTOMER_UPDATED', 'customer', String(id), {
      status,
      priceTableId,
    });

    res.json({ customer: sanitizeCustomer(updated[0]) });
  } catch (err) {
    handleError(res, 'PATCH /admin/customers/:id', err);
  }
});

apiRouter.post('/admin/customers/:id/sync-vhsys', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await db.select().from(customers).where(eq(customers.id, id)).limit(1);
    if (!existing[0]) {
      res.status(404).json({ error: 'Cliente não encontrado.' });
      return;
    }
    const result = await findOrCreateVhsysCustomer(existing[0]);
    await logAudit(req.actor!.email, 'CUSTOMER_VHSYS_SYNC', 'customer', String(id), result);
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/customers/:id/sync-vhsys', err);
  }
});

// Orders management
apiRouter.get('/admin/orders', requireAdmin, async (req, res) => {
  try {
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim() : '';
    const allOrders = await db
      .select({
        order: orders,
        customerName: customers.tradeName,
        customerLegalName: customers.legalName,
        customerCnpj: customers.cnpj,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .orderBy(desc(orders.createdAt));

    const filtered = q
      ? allOrders.filter(
          (row) =>
            row.order.orderNumber.toLowerCase().includes(q.toLowerCase()) ||
            (row.order.vhsysOrderNumber ?? '').toLowerCase().includes(q.toLowerCase()) ||
            row.customerName.toLowerCase().includes(q.toLowerCase()) ||
            row.customerLegalName.toLowerCase().includes(q.toLowerCase()) ||
            row.customerCnpj.includes(q)
        )
      : allOrders;

    const orderIds = filtered.map((r) => r.order.id);
    const allItems =
      orderIds.length > 0
        ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
        : [];
    const itemsMap = new Map<number, typeof allItems>();
    for (const it of allItems) {
      const list = itemsMap.get(it.orderId) ?? [];
      list.push(it);
      itemsMap.set(it.orderId, list);
    }

    res.json({
      orders: filtered.map((row) => ({
        ...row.order,
        customerName: row.customerName || row.customerLegalName,
        customerCnpj: row.customerCnpj,
        items: itemsMap.get(row.order.id) ?? [],
      })),
    });
  } catch (err) {
    handleError(res, 'GET /admin/orders', err);
  }
});

apiRouter.post('/admin/orders/sync-pending', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await syncPendingOrdersToVhsys();
    await logAudit(req.actor!.email, 'ORDERS_SYNC_PENDING_VHSYS', 'order', '', {
      total: result.total,
      synced: result.synced,
      failed: result.failed,
    });
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/orders/sync-pending', err);
  }
});

apiRouter.post('/admin/orders/:id/reprocess', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Pedido inválido.' });
      return;
    }
    const result = await pushOrderToVhsys(id);
    await logAudit(req.actor!.email, 'ORDER_REPROCESS_VHSYS', 'order', String(id), {
      ok: result.ok,
      erpSyncStatus: result.erpSyncStatus,
    });
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/orders/:id/reprocess', err);
  }
});

apiRouter.post('/admin/orders/:id/sync-status', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Pedido inválido.' });
      return;
    }
    const result = await refreshOrderStatusFromVhsys(id);
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/orders/:id/sync-status', err);
  }
});

// Price tables & payment conditions management
apiRouter.post('/admin/price-tables', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const name = String(body['name'] ?? '').trim();
    const discountPercent = Math.min(90, Math.max(0, Number(body['discountPercent'] ?? 0) || 0));
    if (!name) {
      res.status(400).json({ error: 'Informe o nome da tabela de preços.' });
      return;
    }
    const id =
      name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .slice(0, 32) +
      '_' +
      String(Date.now()).slice(-4);
    const inserted = await db
      .insert(priceTables)
      .values({
        id,
        name,
        discountPercent: discountPercent.toFixed(2),
        active: true,
        source: 'local',
      })
      .returning();

    await logAudit(req.actor!.email, 'PRICE_TABLE_CREATED', 'price_table', id, { name, discountPercent });
    res.status(201).json({ priceTable: inserted[0] });
  } catch (err) {
    handleError(res, 'POST /admin/price-tables', err);
  }
});

apiRouter.patch('/admin/payment-conditions/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id;
    const active = Boolean((req.body as Record<string, unknown>)?.['active']);
    const updated = await db
      .update(paymentConditions)
      .set({ active })
      .where(eq(paymentConditions.id, id))
      .returning();
    if (!updated[0]) {
      res.status(404).json({ error: 'Condição de pagamento não encontrada.' });
      return;
    }
    await logAudit(req.actor!.email, 'PAYMENT_CONDITION_TOGGLED', 'payment_condition', id, { active });
    res.json({ paymentCondition: updated[0] });
  } catch (err) {
    handleError(res, 'PATCH /admin/payment-conditions/:id', err);
  }
});

// VHSYS Sync Actions
apiRouter.post('/admin/sync/test', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await testVhsysConnection();
    await logAudit(req.actor!.email, 'VHSYS_CONNECTION_TEST', 'vhsys', '', result);
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/sync/test', err);
  }
});

apiRouter.post('/admin/sync/run', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await syncCatalogFromVhsys();
    await logAudit(req.actor!.email, 'VHSYS_MANUAL_SYNC', 'vhsys', '', {
      ok: result.ok,
      productsSynced: result.productsSynced,
      categoriesSynced: result.categoriesSynced,
      productsWithImages: result.productsWithImages,
      imageSource: result.imageSource,
    });
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/sync/run', err);
  }
});

apiRouter.post('/admin/sync/images', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const result = await syncVhsysProductImages();
    await logAudit(req.actor!.email, 'VHSYS_IMAGE_SYNC', 'vhsys', '', {
      ok: result.ok,
      productsUpdated: result.productsUpdated,
      productsChecked: result.productsChecked,
      imageSource: result.imageSource,
    });
    res.json(result);
  } catch (err) {
    handleError(res, 'POST /admin/sync/images', err);
  }
});
