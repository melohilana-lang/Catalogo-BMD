import crypto from 'crypto';
import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  categories,
  customers,
  mediaAssets,
  orders,
  paymentConditions,
  priceTables,
  products,
  supplierSettings,
  syncLogs,
} from '../db/schema.ts';
import { onlyDigits } from '../lib/validators.ts';

const VHSYS_BASE_URL = 'https://api.vhsys.com/v2';
const VHSYS_WEB_ASSET_BASE = 'https://app.vhsys.com.br';
const ALLOWED_VHSYS_HOSTS = new Set(['api.vhsys.com']);
const ALLOWED_ERP_IMAGE_DOMAINS = [
  'vhsys.com',
  'vhsys.com.br',
  'amazonaws.com',
  'cloudfront.net',
  'googleapis.com',
  'googleusercontent.com',
  'cloudinary.com',
  'imgix.net',
  'vteximg.com.br',
  'vtexassets.com',
  'nuvemshop.com.br',
  'mitiendanube.com',
  'tray.com.br',
  'tcdn.com.br',
  'mlstatic.com',
  'shopify.com',
  'azureedge.net',
  'digitaloceanspaces.com',
  'backblazeb2.com',
  'r2.dev',
  'b-cdn.net',
  'imgur.com',
  'ibb.co',
];
const ALLOWED_PROXY_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);
const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12000;
const MAX_RETRY_ATTEMPTS = 3;
const HYDRATION_COOLDOWN_MS = 10 * 60 * 1000;
const hydrationAttempts = new Map<string, number>();

export interface VhsysConfigState {
  configured: boolean;
  baseUrl: string;
}

export function getVhsysConfigState(): VhsysConfigState {
  const accessToken = (process.env['VHSYS_ACCESS_TOKEN'] ?? '').trim();
  const secretToken = (process.env['VHSYS_SECRET_ACCESS_TOKEN'] ?? '').trim();
  return {
    configured: Boolean(accessToken && secretToken),
    baseUrl: VHSYS_BASE_URL,
  };
}

function getHeaders(): Record<string, string> {
  const accessToken = (process.env['VHSYS_ACCESS_TOKEN'] ?? '').trim();
  const secretToken = (process.env['VHSYS_SECRET_ACCESS_TOKEN'] ?? '').trim();

  return {
    'access-token': accessToken,
    'secret-access-token': secretToken,
    'Content-Type': 'application/json',
    'User-Agent': 'VerticeB2B-Catalogo/1.0',
  };
}

function buildSafeVhsysUrl(endpoint: string, params?: Record<string, string | number>): URL {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = new URL(`${VHSYS_BASE_URL}${cleanEndpoint}`);
  if (!ALLOWED_VHSYS_HOSTS.has(url.hostname) || url.protocol !== 'https:') {
    throw new Error('URL de integração VHSYS não permitida.');
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  return url;
}

interface VhsysApiResult<T = unknown> {
  ok: boolean;
  status: number;
  httpStatus?: number;
  data?: T;
  raw?: unknown;
  error?: string;
}

async function vhsysRequest<T = unknown>(
  method: 'GET' | 'POST' | 'PUT',
  endpoint: string,
  options?: { params?: Record<string, string | number>; body?: unknown }
): Promise<VhsysApiResult<T>> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured) {
    return {
      ok: false,
      status: 0,
      httpStatus: 0,
      error: 'Credenciais VHSYS (VHSYS_ACCESS_TOKEN e VHSYS_SECRET_ACCESS_TOKEN) não configuradas no servidor.',
    };
  }

  const url = buildSafeVhsysUrl(endpoint, options?.params);

  for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url.toString(), {
        method,
        headers: getHeaders(),
        body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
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

      const logicalError =
        parsed !== null &&
        String(parsed['status'] ?? '').toLowerCase() === 'error';

      if (response.ok && !logicalError) {
        const data = (parsed?.['data'] ?? parsed) as T;
        return { ok: true, status: response.status, httpStatus: response.status, data, raw: parsed };
      }

      if (logicalError) {
        const rawCode = Number(parsed?.['code']);
        const effectiveStatus = Number.isFinite(rawCode) && rawCode >= 400 ? rawCode : response.status;
        const apiMsg = extractVhsysErrorMessage(parsed, effectiveStatus);
        return {
          ok: false,
          status: effectiveStatus,
          httpStatus: response.status,
          error: apiMsg,
          raw: parsed,
        };
      }

      // Retry only on transient rate-limit or 5xx errors
      if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRY_ATTEMPTS) {
        const delayMs = 500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      const apiMsg = extractVhsysErrorMessage(parsed, response.status);
      return {
        ok: false,
        status: response.status,
        httpStatus: response.status,
        error: apiMsg,
        raw: parsed ?? (text ? { rawText: text.slice(0, 160) } : null),
      };
    } catch (err) {
      clearTimeout(timer);
      if (attempt < MAX_RETRY_ATTEMPTS) {
        const delayMs = 500 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      return {
        ok: false,
        status: 0,
        httpStatus: 0,
        error: err instanceof Error ? `Falha de comunicação com VHSYS: ${err.message}` : 'Falha de rede VHSYS',
      };
    }
  }

  return { ok: false, status: 0, httpStatus: 0, error: 'Limite de tentativas excedido na API VHSYS.' };
}

async function fetchAllPaginated<T>(endpoint: string, maxPages = 20): Promise<{
  ok: boolean;
  items: T[];
  error?: string;
}> {
  const limit = 250;
  let offset = 0;
  const all: T[] = [];

  for (let page = 0; page < maxPages; page++) {
    const res = await vhsysRequest<T[] | Record<string, unknown>>('GET', endpoint, {
      params: { limit, offset },
    });
    if (!res.ok) {
      return { ok: false, items: all, error: res.error };
    }
    const batch = Array.isArray(res.data) ? res.data : [];
    all.push(...batch);
    if (batch.length < limit) {
      break;
    }
    offset += limit;
  }

  return { ok: true, items: all };
}

function flattenVhsysErrorNode(node: unknown, depth = 0): string[] {
  if (node === null || node === undefined || depth > 4) return [];
  if (typeof node === 'string') {
    const trimmed = node.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(node)) {
    return node.flatMap((item) => flattenVhsysErrorNode(item, depth + 1));
  }
  if (typeof node === 'object') {
    const out: string[] = [];
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const nested = flattenVhsysErrorNode(v, depth + 1);
      if (nested.length === 0) continue;
      if (['message', 'erro', 'msg', 'error', 'data'].includes(k.toLowerCase())) {
        out.push(...nested);
      } else {
        out.push(`${k}: ${nested.join(', ')}`);
      }
    }
    return out;
  }
  return [];
}

function extractVhsysErrorMessage(parsed: Record<string, unknown> | null, status: number): string {
  const candidates: string[] = [];
  if (parsed) {
    if (typeof parsed['message'] === 'string' && parsed['message'].trim()) {
      candidates.push(parsed['message'].trim());
    }
    if (typeof parsed['error'] === 'string' && parsed['error'].trim()) {
      candidates.push(parsed['error'].trim());
    }
    const rawData = parsed['data'];
    if (rawData !== undefined && rawData !== null) {
      candidates.push(...flattenVhsysErrorNode(rawData));
    }
  }
  const combined = [...new Set(candidates.filter(Boolean))].join(' | ').slice(0, 600);
  return combined || `Erro HTTP ${status} na API VHSYS`;
}

function mapPaymentConditionToVhsysFormaPagamento(conditionName: string): string {
  const normalized = conditionName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (normalized.includes('pix')) return 'Pix';
  if (normalized.includes('dinheiro') || normalized.includes('especie')) return 'Dinheiro';
  if (normalized.includes('debito')) return 'Cartão de Débito';
  if (normalized.includes('credito') || normalized.includes('cartao')) return 'Cartão de Crédito';
  if (normalized.includes('cheque')) return 'Cheque';
  if (normalized.includes('transfer') || normalized.includes('ted') || normalized.includes('doc')) {
    return 'Transferência';
  }
  if (normalized.includes('deposito')) return 'Depósito';
  if (normalized.includes('bonific')) return 'Outros';
  if (
    normalized.includes('boleto') ||
    normalized.includes('prazo') ||
    normalized.includes('dia') ||
    /\d+\/\d+/.test(normalized)
  ) {
    return 'Boleto';
  }
  return 'Outros';
}

function getBrazilDateIso(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parsePaymentConditionDueDays(
  name: string,
  fallbackInstallments = 1,
  fallbackFirstDue = 0,
  fallbackInterval = 30
): number[] {
  const normalized = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (normalized.includes('vista') || normalized.includes('pix') || normalized.includes('bonific')) {
    return [0];
  }

  // Extract explicit day numbers like "20/30 DIAS", "PRAZO 14/21/28/35/42", "Prazo: 14 dias"
  const rawMatches = name.match(/\d{1,3}/g);
  if (rawMatches && rawMatches.length > 0) {
    const nums = rawMatches
      .map((n) => parseInt(n, 10))
      .filter((n) => Number.isFinite(n) && n >= 0 && n <= 365);

    // Handle "Parcelado 2x (28 / 56 dias)" where first number before "x" is count, not days
    const afterParen = name.includes('(') ? name.slice(name.indexOf('(')) : name;
    const parenMatches = afterParen.match(/\d{1,3}/g);
    const cleanedNums =
      name.includes('(') && parenMatches && parenMatches.length > 0
        ? parenMatches.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 365)
        : nums;

    if (cleanedNums.length >= 2) {
      return cleanedNums.slice(0, 12);
    }
    if (cleanedNums.length === 1 && fallbackInstallments <= 1) {
      return [cleanedNums[0]];
    }
  }

  const count = Math.max(1, Math.min(12, fallbackInstallments || 1));
  return Array.from({ length: count }, (_, idx) => Math.max(0, fallbackFirstDue + idx * fallbackInterval));
}

export function mapVhsysOrderStatus(rawStatus: unknown): string {
  const normalized = String(rawStatus ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (!normalized || normalized.includes('aberto') || normalized.includes('recebido') || normalized === '1') {
    return 'Pedido recebido';
  }
  if (normalized.includes('analise') || normalized.includes('orcamento') || normalized.includes('pendente')) {
    return 'Em análise';
  }
  if (normalized.includes('aprovado') || normalized.includes('confirmado') || normalized.includes('faturado')) {
    return 'Aprovado';
  }
  if (
    normalized.includes('andamento') ||
    normalized.includes('separacao') ||
    normalized.includes('atendimento') ||
    normalized.includes('producao')
  ) {
    return 'Em separação';
  }
  if (normalized.includes('enviado') || normalized.includes('transporte') || normalized.includes('expedid')) {
    return 'Enviado';
  }
  if (
    normalized.includes('atendido') ||
    normalized.includes('concluido') ||
    normalized.includes('entregue') ||
    normalized.includes('finalizado')
  ) {
    return 'Concluído';
  }
  if (normalized.includes('cancelado') || normalized.includes('estornado')) {
    return 'Cancelado';
  }
  return 'Pedido recebido';
}

function slugify(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'categoria';
}

export async function recordSyncLog(entry: {
  module: string;
  direction: 'pull' | 'push';
  status: 'success' | 'warning' | 'error';
  recordsProcessed: number;
  message: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await db.insert(syncLogs).values({
      module: entry.module,
      direction: entry.direction,
      status: entry.status,
      recordsProcessed: entry.recordsProcessed,
      message: entry.message,
      details: entry.details ?? null,
    });
  } catch (err) {
    console.error('Failed to record sync log:', err);
  }
}

export async function testVhsysConnection(): Promise<{
  connected: boolean;
  configured: boolean;
  status: 'connected' | 'awaiting_credentials' | 'error';
  message: string;
}> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured) {
    await db
      .update(supplierSettings)
      .set({ vhsysStatus: 'awaiting_credentials', updatedAt: new Date() })
      .where(eq(supplierSettings.id, 1));
    return {
      connected: false,
      configured: false,
      status: 'awaiting_credentials',
      message:
        'Aguardando configuração de VHSYS_ACCESS_TOKEN e VHSYS_SECRET_ACCESS_TOKEN nas variáveis de ambiente.',
    };
  }

  const probe = await vhsysRequest('GET', '/produtos', { params: { limit: 1, offset: 0 } });
  const status = probe.ok ? 'connected' : 'error';

  await db
    .update(supplierSettings)
    .set({ vhsysStatus: status, updatedAt: new Date() })
    .where(eq(supplierSettings.id, 1));

  return {
    connected: probe.ok,
    configured: true,
    status,
    message: probe.ok
      ? 'Conexão autenticada com sucesso na API oficial VHSYS v2.'
      : probe.error || 'Não foi possível validar as credenciais junto ao VHSYS.',
  };
}

type VhsysImageEndpointKind = 'imagens' | 'detail' | 'arquivos' | 'fotos';
type VhsysImageSource = 'list' | VhsysImageEndpointKind | 'none';

const IMAGE_CONTAINER_KEYS = new Set([
  'imagens',
  'imagens_produto',
  'fotos',
  'fotos_produto',
  'galeria',
  'arquivos',
  'anexos',
  'midias',
  'midia',
  'images',
  'gallery',
]);

const IMAGE_VALUE_KEYS = new Set([
  'imagem_produto',
  'url_imagem',
  'link_imagem',
  'imagem',
  'imagem_principal',
  'foto_produto',
  'foto',
  'url_foto',
  'link_foto',
  'img_produto',
  'img',
  'thumb',
  'thumbnail',
  'caminho_imagem',
  'url',
  'link',
  'src',
  'caminho',
  'arquivo',
  'path',
  'image',
  'image_url',
  'base64',
  'imagem_base64',
  'conteudo',
  'dados',
]);

const IMAGE_EXTENSION_RE = /\.(jpe?g|png|webp|gif|avif)(\?.*)?$/i;
const IPV4_LITERAL_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

export function isAllowedErpImageUrl(rawUrl: string): URL | null {
  if (!rawUrl || rawUrl.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return null;
  }
  if (IPV4_LITERAL_RE.test(host) || host.includes(':') || host.startsWith('[')) {
    return null;
  }

  const allowed = ALLOWED_ERP_IMAGE_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
  return allowed ? parsed : null;
}

export async function fetchErpImage(initialUrl: URL): Promise<{
  ok: boolean;
  status: number;
  contentType?: string;
  buffer?: Buffer;
  error?: string;
}> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
        'User-Agent': 'VerticeB2B-Catalogo/1.0',
      };

      // Send VHSYS API auth headers ONLY to api.vhsys.com
      if (currentUrl.hostname.toLowerCase() === 'api.vhsys.com') {
        const cfg = getVhsysConfigState();
        if (cfg.configured) {
          headers['access-token'] = (process.env['VHSYS_ACCESS_TOKEN'] ?? '').trim();
          headers['secret-access-token'] = (process.env['VHSYS_SECRET_ACCESS_TOKEN'] ?? '').trim();
        }
      }

      const response = await fetch(currentUrl.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return { ok: false, status: 502, error: 'Redirecionamento sem destino.' };
        }
        let nextResolved: string;
        try {
          nextResolved = new URL(location, currentUrl).toString();
        } catch {
          return { ok: false, status: 400, error: 'URL de redirecionamento inválida.' };
        }
        const safeNext = isAllowedErpImageUrl(nextResolved);
        if (!safeNext) {
          return { ok: false, status: 403, error: 'Destino de redirecionamento não permitido.' };
        }
        currentUrl = safeNext;
        continue;
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          error: `Imagem indisponível na origem (HTTP ${response.status}).`,
        };
      }

      const rawContentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const isOctetStream =
        rawContentType === '' ||
        rawContentType === 'application/octet-stream' ||
        rawContentType === 'binary/octet-stream';

      if (!ALLOWED_PROXY_IMAGE_MIMES.has(rawContentType) && !isOctetStream) {
        return {
          ok: false,
          status: 415,
          error: 'Conteúdo retornado não é uma imagem suportada.',
        };
      }

      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > MAX_PROXY_IMAGE_BYTES) {
        return { ok: false, status: 413, error: 'Imagem excede o limite de tamanho.' };
      }

      const arrayBuf = await response.arrayBuffer();
      if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_PROXY_IMAGE_BYTES) {
        return { ok: false, status: 413, error: 'Imagem vazia ou acima do limite permitido.' };
      }

      const buffer = Buffer.from(arrayBuf);
      const detectedMime = detectImageMimeFromBuffer(buffer);
      if (!detectedMime) {
        return {
          ok: false,
          status: 415,
          error: 'Arquivo retornado não possui assinatura válida de imagem.',
        };
      }

      return {
        ok: true,
        status: 200,
        contentType: detectedMime,
        buffer,
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 504,
        error: err instanceof Error ? err.message : 'Timeout ao buscar imagem do ERP.',
      };
    }
  }

  return { ok: false, status: 502, error: 'Excesso de redirecionamentos ao carregar imagem.' };
}

function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return 'image/gif';
  }
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  // AVIF / HEIF ftyp box
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
  }
  return null;
}

async function storeBase64ImageAsset(mimeType: string, dataBase64: string): Promise<string | null> {
  const normalizedMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType.toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(normalizedMime)) {
    return null;
  }
  const cleanBase64 = dataBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length > 5_500_000) return null;

  const hash = crypto.createHash('sha256').update(cleanBase64).digest('hex').slice(0, 20);
  const id = `vhsys_${hash}`;
  const sizeBytes = Buffer.byteLength(cleanBase64, 'base64');
  await db
    .insert(mediaAssets)
    .values({
      id,
      mimeType: normalizedMime,
      dataBase64: cleanBase64,
      sizeBytes,
    })
    .onConflictDoNothing({ target: mediaAssets.id });

  return `/api/media/${id}`;
}

async function normalizeVhsysImageValue(raw: string, allowRawBase64 = false): Promise<string | null> {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === '0' || trimmed === 'false') {
    return null;
  }

  // Handle data URI base64 images
  const dataUriMatch = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (dataUriMatch) {
    return storeBase64ImageAsset(dataUriMatch[1], dataUriMatch[2]);
  }

  // Handle raw base64 payloads in dedicated base64 fields (detected via magic prefixes)
  if (allowRawBase64 && trimmed.length > 100 && !trimmed.includes('://')) {
    if (trimmed.startsWith('/9j/')) return storeBase64ImageAsset('image/jpeg', trimmed);
    if (trimmed.startsWith('iVBORw0KGgo')) return storeBase64ImageAsset('image/png', trimmed);
    if (trimmed.startsWith('UklGR')) return storeBase64ImageAsset('image/webp', trimmed);
    if (trimmed.startsWith('R0lGOD')) return storeBase64ImageAsset('image/gif', trimmed);
  }

  // Protocol-relative URL (e.g. //cdn.vhsys.com.br/...)
  if (trimmed.startsWith('//')) {
    const candidate = `https:${trimmed}`;
    try {
      const parsed = new URL(candidate);
      return parsed.toString();
    } catch {
      return null;
    }
  }

  // Absolute HTTP(S) URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.toString();
    } catch {
      return null;
    }
  }

  // Relative path with explicit leading slash on known VHSYS upload folders
  if (
    trimmed.startsWith('/') &&
    /^\/(uploads|imagens|images|arquivos|produtos|fotos|midia|vh-drive)\//i.test(trimmed)
  ) {
    try {
      return new URL(trimmed, VHSYS_WEB_ASSET_BASE).toString();
    } catch {
      return null;
    }
  }

  return null;
}

function isImageRelatedKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (IMAGE_CONTAINER_KEYS.has(lower) || IMAGE_VALUE_KEYS.has(lower)) return true;
  return (
    lower.includes('imag') ||
    lower.includes('foto') ||
    lower.includes('thumb') ||
    lower.includes('galeria') ||
    lower.includes('midia') ||
    lower.includes('img')
  );
}

async function extractVhsysImages(payload: unknown): Promise<string[]> {
  const found: string[] = [];
  const seen = new Set<string>();

  const pushUrl = (url: string | null) => {
    if (url && !seen.has(url)) {
      seen.add(url);
      found.push(url);
    }
  };

  const walk = async (node: unknown, insideImageContext: boolean, depth: number, keyHint = ''): Promise<void> => {
    if (node === null || node === undefined || depth > 4) return;

    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (!trimmed) return;

      // Some APIs serialize image arrays as a JSON string
      if ((trimmed.startsWith('[') || trimmed.startsWith('{')) && (insideImageContext || isImageRelatedKey(keyHint))) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          await walk(parsed, true, depth + 1, keyHint);
          return;
        } catch {
          // Not JSON, fall through to URL normalization
        }
      }

      if (insideImageContext || isImageRelatedKey(keyHint)) {
        const allowRawBase64 = ['base64', 'imagem_base64', 'conteudo', 'dados', 'imagem'].includes(
          keyHint.toLowerCase()
        );
        const normalized = await normalizeVhsysImageValue(trimmed, allowRawBase64);
        pushUrl(normalized);
      } else if (/^https?:\/\//i.test(trimmed) && IMAGE_EXTENSION_RE.test(trimmed)) {
        const normalized = await normalizeVhsysImageValue(trimmed, false);
        pushUrl(normalized);
      }
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) {
        await walk(item, insideImageContext, depth + 1, keyHint);
      }
      return;
    }

    if (typeof node === 'object') {
      const record = node as Record<string, unknown>;
      for (const [k, v] of Object.entries(record)) {
        const keyLower = k.toLowerCase();
        const isContainer = IMAGE_CONTAINER_KEYS.has(keyLower);
        const isValueKey = IMAGE_VALUE_KEYS.has(keyLower);
        const related = isImageRelatedKey(k);

        if (insideImageContext) {
          if (isContainer || isValueKey || related || keyLower === 'data' || keyLower === 'item') {
            await walk(v, true, depth + 1, k);
          } else if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) {
            const normalized = await normalizeVhsysImageValue(v, false);
            pushUrl(normalized);
          }
        } else if (isContainer || related) {
          await walk(v, true, depth + 1, k);
        } else if (typeof v === 'string' && /^https?:\/\//i.test(v.trim()) && IMAGE_EXTENSION_RE.test(v.trim())) {
          const normalized = await normalizeVhsysImageValue(v, false);
          pushUrl(normalized);
        }
      }
    }
  };

  await walk(payload, false, 0);

  // Deduplicate _thumb variants when the full-resolution counterpart is present, and prefer full-res first
  const fullResSet = new Set(found.filter((u) => !/_thumb(\.[a-z0-9]+)(\?.*)?$/i.test(u)));
  const cleaned = found.filter((u) => {
    const nonThumb = u.replace(/_thumb(\.[a-z0-9]+)(\?.*)?$/i, '$1$2');
    if (nonThumb !== u && fullResSet.has(nonThumb)) {
      return false;
    }
    return true;
  });

  // Sort so non-thumb full-res URLs come before any thumb-only fallback
  cleaned.sort((a, b) => {
    const aThumb = /_thumb(\.[a-z0-9]+)(\?.*)?$/i.test(a) ? 1 : 0;
    const bThumb = /_thumb(\.[a-z0-9]+)(\?.*)?$/i.test(b) ? 1 : 0;
    return aThumb - bThumb;
  });

  return cleaned;
}

function getEndpointForImageSource(vhsysId: string, source: VhsysImageEndpointKind): string {
  const safeId = encodeURIComponent(vhsysId);
  switch (source) {
    case 'imagens':
      return `/produtos/${safeId}/imagens`;
    case 'detail':
      return `/produtos/${safeId}`;
    case 'arquivos':
      return `/produtos/${safeId}/arquivos`;
    case 'fotos':
      return `/produtos/${safeId}/fotos`;
  }
}

async function fetchProductImagesFromEndpoint(
  vhsysId: string,
  source: VhsysImageEndpointKind
): Promise<{ ok: boolean; status: number; images: string[]; sampleKeys: string[] }> {
  const endpoint = getEndpointForImageSource(vhsysId, source);
  const res = await vhsysRequest<unknown>('GET', endpoint);
  if (!res.ok) {
    return { ok: false, status: res.status, images: [], sampleKeys: [] };
  }

  let sampleKeys: string[] = [];
  if (Array.isArray(res.data) && res.data[0] && typeof res.data[0] === 'object') {
    sampleKeys = Object.keys(res.data[0] as Record<string, unknown>).slice(0, 25);
  } else if (res.data && typeof res.data === 'object') {
    sampleKeys = Object.keys(res.data as Record<string, unknown>).slice(0, 25);
  }

  const images = await extractVhsysImages(res.data ?? res.raw);
  return { ok: true, status: res.status, images, sampleKeys };
}

async function discoverSubEndpointImageSource(sampleVhsysIds: string[]): Promise<{
  discoveredSource: VhsysImageEndpointKind | null;
  initialFoundMap: Map<string, string[]>;
  probeSummary: Record<string, { status: number; sampleKeys: string[]; imagesFound: number }>;
}> {
  const candidates: VhsysImageEndpointKind[] = ['detail', 'imagens', 'arquivos', 'fotos'];
  const probeSummary: Record<string, { status: number; sampleKeys: string[]; imagesFound: number }> = {};
  const initialFoundMap = new Map<string, string[]>();
  const sampleIds = sampleVhsysIds.slice(0, 4);

  for (const source of candidates) {
    let lastStatus = 0;
    let sampleKeys: string[] = [];
    let totalFound = 0;

    for (const vhsysId of sampleIds) {
      const res = await fetchProductImagesFromEndpoint(vhsysId, source);
      lastStatus = res.status;
      if (res.sampleKeys.length > 0 && sampleKeys.length === 0) {
        sampleKeys = res.sampleKeys;
      }
      if (res.images.length > 0) {
        initialFoundMap.set(vhsysId, res.images);
        totalFound += res.images.length;
      }
      // If endpoint itself returns 404 or 405, skip remaining sample IDs for this endpoint
      if (res.status === 404 || res.status === 405 || res.status === 403) {
        break;
      }
    }

    probeSummary[source] = { status: lastStatus, sampleKeys, imagesFound: totalFound };

    if (totalFound > 0) {
      return { discoveredSource: source, initialFoundMap, probeSummary };
    }
  }

  return { discoveredSource: null, initialFoundMap, probeSummary };
}

async function batchFetchAndPersistImages(
  items: Array<{ id: number; vhsysId: string }>,
  source: VhsysImageEndpointKind,
  options?: { concurrency?: number; maxDurationMs?: number; preloaded?: Map<string, string[]> }
): Promise<{ checked: number; updated: number }> {
  const concurrency = options?.concurrency ?? 6;
  const maxDurationMs = options?.maxDurationMs ?? 25000;
  const startedAt = Date.now();
  let cursor = 0;
  let checked = 0;
  let updated = 0;
  let stoppedEarly = false;

  const worker = async () => {
    while (cursor < items.length && !stoppedEarly) {
      if (Date.now() - startedAt > maxDurationMs) {
        stoppedEarly = true;
        break;
      }
      const idx = cursor++;
      const target = items[idx];
      if (!target) break;

      let urls = options?.preloaded?.get(target.vhsysId);
      if (!urls) {
        const res = await fetchProductImagesFromEndpoint(target.vhsysId, source);
        if (res.status === 429) {
          stoppedEarly = true;
          break;
        }
        urls = res.images;
      }

      checked++;
      if (urls.length > 0) {
        await db
          .update(products)
          .set({
            imageUrl: urls[0],
            galleryUrls: urls,
            updatedAt: new Date(),
          })
          .where(eq(products.id, target.id));
        updated++;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return { checked, updated };
}

let cachedPreferredImageSource: VhsysImageEndpointKind | null = null;

export async function hydrateSingleVhsysProductImages(
  productId: number,
  vhsysId: string
): Promise<{ imageUrl: string | null; galleryUrls: string[] }> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured || !vhsysId) {
    return { imageUrl: null, galleryUrls: [] };
  }

  const lastTry = hydrationAttempts.get(vhsysId);
  if (lastTry && Date.now() - lastTry < HYDRATION_COOLDOWN_MS) {
    return { imageUrl: null, galleryUrls: [] };
  }
  hydrationAttempts.set(vhsysId, Date.now());

  const sources: VhsysImageEndpointKind[] = cachedPreferredImageSource
    ? [cachedPreferredImageSource]
    : ['detail', 'imagens', 'arquivos'];

  for (const source of sources) {
    const res = await fetchProductImagesFromEndpoint(vhsysId, source);
    if (res.images.length > 0) {
      cachedPreferredImageSource = source;
      await db
        .update(products)
        .set({
          imageUrl: res.images[0],
          galleryUrls: res.images,
          updatedAt: new Date(),
        })
        .where(eq(products.id, productId));
      return { imageUrl: res.images[0], galleryUrls: res.images };
    }
  }

  return { imageUrl: null, galleryUrls: [] };
}

export async function hydrateVhsysProductsBatch(
  items: Array<{ id: number; vhsysId: string }>,
  options?: { concurrency?: number; maxDurationMs?: number }
): Promise<Map<number, { imageUrl: string; galleryUrls: string[] }>> {
  const hydratedMap = new Map<number, { imageUrl: string; galleryUrls: string[] }>();
  const cfg = getVhsysConfigState();
  if (!cfg.configured || items.length === 0) return hydratedMap;

  const eligible = items.filter((item) => {
    const lastTry = hydrationAttempts.get(item.vhsysId);
    return !(lastTry && Date.now() - lastTry < HYDRATION_COOLDOWN_MS);
  });
  if (eligible.length === 0) return hydratedMap;

  const concurrency = options?.concurrency ?? 6;
  const maxDurationMs = options?.maxDurationMs ?? 4500;
  const startedAt = Date.now();
  let cursor = 0;

  const worker = async () => {
    while (cursor < eligible.length) {
      if (Date.now() - startedAt > maxDurationMs) break;
      const idx = cursor++;
      const target = eligible[idx];
      if (!target) break;
      const result = await hydrateSingleVhsysProductImages(target.id, target.vhsysId);
      if (result.imageUrl) {
        hydratedMap.set(target.id, {
          imageUrl: result.imageUrl,
          galleryUrls: result.galleryUrls,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, eligible.length) }, () => worker()));
  return hydratedMap;
}

export async function syncVhsysProductImages(): Promise<{
  ok: boolean;
  configured: boolean;
  productsChecked: number;
  productsUpdated: number;
  imageSource: VhsysImageSource;
  sampleProductKeys: string[];
  message: string;
}> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured) {
    return {
      ok: false,
      configured: false,
      productsChecked: 0,
      productsUpdated: 0,
      imageSource: 'none',
      sampleProductKeys: [],
      message: 'Credenciais VHSYS não configuradas no servidor.',
    };
  }

  const syncedRows = await db
    .select({ id: products.id, vhsysId: products.vhsysId, imageUrl: products.imageUrl })
    .from(products)
    .where(and(eq(products.active, true), isNotNull(products.vhsysId)));

  const targets = syncedRows
    .filter((r): r is { id: number; vhsysId: string; imageUrl: string | null } => Boolean(r.vhsysId))
    .sort((a, b) => Number(Boolean(a.imageUrl)) - Number(Boolean(b.imageUrl)));

  if (targets.length === 0) {
    return {
      ok: true,
      configured: true,
      productsChecked: 0,
      productsUpdated: 0,
      imageSource: 'none',
      sampleProductKeys: [],
      message: 'Nenhum produto sincronizado do VHSYS encontrado. Execute "Sincronizar VHSYS" primeiro.',
    };
  }

  // 1. Check list payload (/produtos) for image fields
  const listSample = await vhsysRequest<Record<string, unknown>[]>('GET', '/produtos', {
    params: { limit: 25, offset: 0 },
  });
  const sampleItems = listSample.ok && Array.isArray(listSample.data) ? listSample.data : [];
  const sampleProductKeys = sampleItems[0] ? Object.keys(sampleItems[0]).slice(0, 40) : [];

  let listHasImages = false;
  for (const item of sampleItems) {
    const imgs = await extractVhsysImages(item);
    if (imgs.length > 0) {
      listHasImages = true;
      break;
    }
  }

  if (listHasImages) {
    const allRes = await fetchAllPaginated<Record<string, unknown>>('/produtos');
    let updated = 0;
    const idMap = new Map(targets.map((t) => [t.vhsysId, t.id]));

    for (const rawProd of allRes.items) {
      const vhsysId = String(rawProd['id_produto'] ?? '').trim();
      const productId = idMap.get(vhsysId);
      if (!productId) continue;
      const imgs = await extractVhsysImages(rawProd);
      if (imgs.length > 0) {
        await db
          .update(products)
          .set({ imageUrl: imgs[0], galleryUrls: imgs, updatedAt: new Date() })
          .where(eq(products.id, productId));
        updated++;
      }
    }

    const msg = `${updated} produtos atualizados com imagens da listagem do VHSYS.`;
    await recordSyncLog({
      module: 'imagens',
      direction: 'pull',
      status: 'success',
      recordsProcessed: updated,
      message: msg,
      details: { imageSource: 'list', sampleProductKeys, productsChecked: allRes.items.length, productsUpdated: updated },
    });
    return {
      ok: true,
      configured: true,
      productsChecked: allRes.items.length,
      productsUpdated: updated,
      imageSource: 'list',
      sampleProductKeys,
      message: msg,
    };
  }

  // 2. Auto-discover sub-endpoint (/produtos/{id}/imagens, /produtos/{id}, /arquivos, /fotos)
  const missingTargets = targets.filter((t) => !t.imageUrl);
  const probePool = missingTargets.length > 0 ? missingTargets : targets;
  const discovery = await discoverSubEndpointImageSource(probePool.map((t) => t.vhsysId));

  if (discovery.discoveredSource) {
    cachedPreferredImageSource = discovery.discoveredSource;
    const batchSlice = probePool.slice(0, 500).map((t) => ({ id: t.id, vhsysId: t.vhsysId }));
    const batchRes = await batchFetchAndPersistImages(batchSlice, discovery.discoveredSource, {
      concurrency: 8,
      maxDurationMs: 55000,
      preloaded: discovery.initialFoundMap,
    });
    const remaining = Math.max(0, missingTargets.length - batchRes.checked);
    const msg =
      remaining > 0
        ? `${batchRes.updated} imagens sincronizadas via /produtos/{id}/${discovery.discoveredSource} (${remaining} produtos restantes; clique novamente para continuar).`
        : `${batchRes.updated} imagens sincronizadas com sucesso via /produtos/{id}/${discovery.discoveredSource}.`;

    await recordSyncLog({
      module: 'imagens',
      direction: 'pull',
      status: 'success',
      recordsProcessed: batchRes.updated,
      message: msg,
      details: {
        imageSource: discovery.discoveredSource,
        sampleProductKeys,
        probeSummary: discovery.probeSummary,
        productsChecked: batchRes.checked,
        productsUpdated: batchRes.updated,
      },
    });

    return {
      ok: true,
      configured: true,
      productsChecked: batchRes.checked,
      productsUpdated: batchRes.updated,
      imageSource: discovery.discoveredSource,
      sampleProductKeys,
      message: msg,
    };
  }

  const msg =
    'A API VHSYS não retornou URLs de imagens nos endpoints consultados (/produtos, /imagens, /arquivos). Verifique se os produtos possuem fotos cadastradas e liberadas na API VHSYS.';
  await recordSyncLog({
    module: 'imagens',
    direction: 'pull',
    status: 'warning',
    recordsProcessed: 0,
    message: msg,
    details: {
      imageSource: 'none',
      sampleProductKeys,
      probeSummary: discovery.probeSummary,
      productsChecked: Math.min(4, probePool.length),
      productsUpdated: 0,
    },
  });

  return {
    ok: true,
    configured: true,
    productsChecked: Math.min(4, probePool.length),
    productsUpdated: 0,
    imageSource: 'none',
    sampleProductKeys,
    message: msg,
  };
}

export async function syncCatalogFromVhsys(): Promise<{
  ok: boolean;
  configured: boolean;
  categoriesSynced: number;
  productsSynced: number;
  productsWithImages: number;
  imageSource: VhsysImageSource;
  conditionsSynced: number;
  priceTablesSynced: number;
  warnings: string[];
  message: string;
}> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured) {
    const msg =
      'Sincronização não executada: configure VHSYS_ACCESS_TOKEN e VHSYS_SECRET_ACCESS_TOKEN nos Secrets do ambiente.';
    await recordSyncLog({
      module: 'geral',
      direction: 'pull',
      status: 'warning',
      recordsProcessed: 0,
      message: msg,
    });
    return {
      ok: false,
      configured: false,
      categoriesSynced: 0,
      productsSynced: 0,
      productsWithImages: 0,
      imageSource: 'none',
      conditionsSynced: 0,
      priceTablesSynced: 0,
      warnings: [msg],
      message: msg,
    };
  }

  const warnings: string[] = [];
  let categoriesSynced = 0;
  let productsSynced = 0;
  let productsWithImages = 0;
  let imageSource: VhsysImageSource = 'none';
  let conditionsSynced = 0;
  let priceTablesSynced = 0;

  // 1. Sync Categories (/categorias)
  const catRes = await fetchAllPaginated<Record<string, unknown>>('/categorias');
  const vhsysCategoryMap = new Map<string, number>();

  if (catRes.ok) {
    for (const rawCat of catRes.items) {
      const vhsysId = String(rawCat['id_categoria'] ?? '').trim();
      const name = String(rawCat['desc_categoria'] ?? rawCat['nome_categoria'] ?? '').trim();
      if (!vhsysId || !name) continue;
      const slug = `${slugify(name)}-${vhsysId}`;
      const upserted = await db
        .insert(categories)
        .values({
          vhsysId,
          name,
          slug,
          active: true,
        })
        .onConflictDoUpdate({
          target: categories.vhsysId,
          set: { name, active: true },
        })
        .returning({ id: categories.id });
      if (upserted[0]) {
        vhsysCategoryMap.set(vhsysId, upserted[0].id);
        categoriesSynced++;
      }
    }
    if (categoriesSynced > 0) {
      // Deactivate initial unlinked seed categories so storefront reflects real ERP categories
      await db.update(categories).set({ active: false }).where(isNull(categories.vhsysId));
    }
    await recordSyncLog({
      module: 'categorias',
      direction: 'pull',
      status: 'success',
      recordsProcessed: categoriesSynced,
      message: `${categoriesSynced} categorias sincronizadas do VHSYS.`,
    });
  } else {
    warnings.push(`Categorias: ${catRes.error}`);
    await recordSyncLog({
      module: 'categorias',
      direction: 'pull',
      status: 'warning',
      recordsProcessed: 0,
      message: catRes.error || 'Falha ao sincronizar categorias.',
    });
  }

  // 2. Sync Products (/produtos)
  const prodRes = await fetchAllPaginated<Record<string, unknown>>('/produtos');
  if (prodRes.ok) {
    const sampleProductKeys = prodRes.items[0] ? Object.keys(prodRes.items[0]).slice(0, 40) : [];
    const syncedProductsMissingImage: Array<{ id: number; vhsysId: string }> = [];

    for (const rawProd of prodRes.items) {
      const vhsysId = String(rawProd['id_produto'] ?? '').trim();
      const name = String(rawProd['desc_produto'] ?? '').trim();
      if (!vhsysId || !name) continue;

      const sku = String(rawProd['cod_produto'] || `VHS-${vhsysId}`).trim();
      const reference = String(rawProd['codigo_barra_produto'] || rawProd['referencia_produto'] || sku).trim();
      const basePriceNum = parseFloat(String(rawProd['valor_produto'] ?? '0').replace(',', '.'));
      const basePrice = Number.isFinite(basePriceNum) ? basePriceNum.toFixed(2) : '0.00';
      const stockRaw = rawProd['qtde_produto'];
      const stockParsed = stockRaw !== undefined && stockRaw !== null && stockRaw !== '' ? Math.floor(Number(stockRaw)) : null;
      const hasReliableStock = stockParsed !== null && Number.isFinite(stockParsed);
      const unit = String(rawProd['unidade_produto'] || 'UN').trim().toUpperCase();
      const vhsysCatId = String(rawProd['id_categoria'] ?? '').trim();
      const categoryId = vhsysCatId ? vhsysCategoryMap.get(vhsysCatId) ?? null : null;
      const statusStr = String(rawProd['status_produto'] ?? 'Ativo').toLowerCase();
      const active = !statusStr.includes('inativ') && rawProd['lixeira'] !== 'Sim';
      const fullDescription = String(rawProd['observacoes_produto'] ?? rawProd['desc_produto'] ?? '').trim();
      const shortDescription = fullDescription.slice(0, 140);

      const extractedImages = await extractVhsysImages(rawProd);
      const imageUrl = extractedImages[0] ?? null;
      const galleryUrls = extractedImages;

      const upserted = await db
        .insert(products)
        .values({
          vhsysId,
          sku,
          reference,
          name,
          shortDescription,
          fullDescription,
          categoryId,
          basePrice,
          unit,
          packInfo: `Unidade (${unit})`,
          stockQty: hasReliableStock ? stockParsed : null,
          hasReliableStock,
          imageUrl,
          galleryUrls,
          active,
          syncedAt: new Date(),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: products.vhsysId,
          set: {
            sku,
            reference,
            name,
            shortDescription,
            fullDescription,
            categoryId,
            basePrice,
            unit,
            stockQty: hasReliableStock ? stockParsed : null,
            hasReliableStock,
            ...(imageUrl ? { imageUrl, galleryUrls } : {}),
            active,
            syncedAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning({ id: products.id, imageUrl: products.imageUrl });

      productsSynced++;
      if (imageUrl) {
        productsWithImages++;
        imageSource = 'list';
      } else if (upserted[0] && !upserted[0].imageUrl && active) {
        syncedProductsMissingImage.push({ id: upserted[0].id, vhsysId });
      }
    }

    if (productsSynced > 0) {
      // Deactivate unlinked initial demo products so storefront shows real ERP catalog
      await db.update(products).set({ active: false }).where(isNull(products.vhsysId));
    }

    let probeSummary: Record<string, { status: number; sampleKeys: string[]; imagesFound: number }> | undefined;

    // If list endpoint omitted images, automatically probe VHSYS sub-endpoints and hydrate images
    if (productsWithImages === 0 && syncedProductsMissingImage.length > 0) {
      const discovery = await discoverSubEndpointImageSource(
        syncedProductsMissingImage.map((p) => p.vhsysId)
      );
      probeSummary = discovery.probeSummary;
      if (discovery.discoveredSource) {
        cachedPreferredImageSource = discovery.discoveredSource;
        imageSource = discovery.discoveredSource;
        const batchRes = await batchFetchAndPersistImages(
          syncedProductsMissingImage.slice(0, 500),
          discovery.discoveredSource,
          {
            concurrency: 8,
            maxDurationMs: 45000,
            preloaded: discovery.initialFoundMap,
          }
        );
        productsWithImages = batchRes.updated;
      }
    }

    await recordSyncLog({
      module: 'produtos',
      direction: 'pull',
      status: 'success',
      recordsProcessed: productsSynced,
      message: `${productsSynced} produtos sincronizados do VHSYS (${productsWithImages} com imagem).`,
      details: {
        imageSource,
        productsWithImages,
        sampleProductKeys,
        ...(probeSummary ? { probeSummary } : {}),
      },
    });
  } else {
    warnings.push(`Produtos: ${prodRes.error}`);
    await recordSyncLog({
      module: 'produtos',
      direction: 'pull',
      status: 'error',
      recordsProcessed: 0,
      message: prodRes.error || 'Falha ao sincronizar produtos.',
    });
  }

  // 3. Optional Payment Conditions endpoint (only if enabled on account's VHSYS plan)
  const condRes = await vhsysRequest<Record<string, unknown>[]>('GET', '/condicoes-pagamento', {
    params: { limit: 100, offset: 0 },
  });
  if (condRes.ok && Array.isArray(condRes.data)) {
    for (const c of condRes.data) {
      const cid = String(c['id_condicao'] ?? c['id'] ?? '').trim();
      const cname = String(c['nome_condicao'] ?? c['descricao'] ?? '').trim();
      if (!cid || !cname) continue;
      const rawInstallments = Math.max(1, Number(c['parcelas'] ?? 1) || 1);
      const dueDays = parsePaymentConditionDueDays(cname, rawInstallments, 0, 30);
      const installments = Math.max(rawInstallments, dueDays.length);
      const firstDueDays = dueDays[0] ?? 0;
      const daysInterval = dueDays.length > 1 ? Math.max(0, dueDays[1] - dueDays[0]) : 0;
      const type =
        installments > 1
          ? 'parcelado'
          : firstDueDays === 0 || cname.toLowerCase().includes('vista')
            ? 'avista'
            : 'aprazo';
      await db
        .insert(paymentConditions)
        .values({
          id: `vhsys_${cid}`,
          vhsysId: cid,
          name: cname,
          type,
          installments,
          firstDueDays,
          daysInterval,
          active: true,
          source: 'vhsys',
        })
        .onConflictDoUpdate({
          target: paymentConditions.id,
          set: { name: cname, type, installments, firstDueDays, daysInterval, active: true, source: 'vhsys' },
        });
      conditionsSynced++;
    }
  } else if (condRes.status === 404) {
    warnings.push(
      'Endpoint /condicoes-pagamento não disponibilizado nesta conta VHSYS; utilizando condições homologadas configuradas.'
    );
  }

  // 4. Optional Price Tables endpoint (only if enabled on account's VHSYS plan)
  const tblRes = await vhsysRequest<Record<string, unknown>[]>('GET', '/tabelas-preco', {
    params: { limit: 100, offset: 0 },
  });
  if (tblRes.ok && Array.isArray(tblRes.data)) {
    for (const t of tblRes.data) {
      const tid = String(t['id_tabela'] ?? t['id'] ?? '').trim();
      const tname = String(t['nome_tabela'] ?? t['descricao'] ?? '').trim();
      if (!tid || !tname) continue;
      await db
        .insert(priceTables)
        .values({
          id: `vhsys_${tid}`,
          vhsysId: tid,
          name: tname,
          discountPercent: '0.00',
          active: true,
          source: 'vhsys',
        })
        .onConflictDoUpdate({
          target: priceTables.id,
          set: { name: tname, active: true, source: 'vhsys' },
        });
      priceTablesSynced++;
    }
  }

  const finalStatus = prodRes.ok ? 'connected' : 'error';
  await db
    .update(supplierSettings)
    .set({
      lastSyncAt: new Date(),
      vhsysStatus: finalStatus,
      updatedAt: new Date(),
    })
    .where(eq(supplierSettings.id, 1));

  return {
    ok: prodRes.ok,
    configured: true,
    categoriesSynced,
    productsSynced,
    productsWithImages,
    imageSource,
    conditionsSynced,
    priceTablesSynced,
    warnings,
    message: prodRes.ok
      ? `Sincronização concluída: ${productsSynced} produtos (${productsWithImages} com imagem) e ${categoriesSynced} categorias atualizados.`
      : prodRes.error || 'Erro ao sincronizar catálogo com o VHSYS.',
  };
}

export async function findOrCreateVhsysCustomer(customer: {
  id: number;
  cnpj: string;
  legalName: string;
  tradeName: string;
  email: string;
  phone: string;
  contactName: string;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
}): Promise<{ vhsysId: string | null; linkedExisting: boolean; status: 'synced' | 'pending' | 'error'; message: string }> {
  const cfg = getVhsysConfigState();
  if (!cfg.configured) {
    return {
      vhsysId: null,
      linkedExisting: false,
      status: 'pending',
      message: 'Cadastro salvo localmente; vinculação ao VHSYS ocorrerá quando as chaves API forem configuradas.',
    };
  }

  const cnpjDigits = onlyDigits(customer.cnpj);

  // 1. Lookup by CNPJ to prevent duplicate customer records in VHSYS
  const searchRes = await vhsysRequest<Record<string, unknown>[]>('GET', '/clientes', {
    params: { cnpj_cliente: cnpjDigits, limit: 10 },
  });

  if (searchRes.ok && Array.isArray(searchRes.data)) {
    const existing = searchRes.data.find((c) => onlyDigits(String(c['cnpj_cliente'] ?? '')) === cnpjDigits);
    if (existing && existing['id_cliente']) {
      const vhsysId = String(existing['id_cliente']);
      await db
        .update(customers)
        .set({ vhsysId, updatedAt: new Date() })
        .where(eq(customers.id, customer.id));
      await recordSyncLog({
        module: 'clientes',
        direction: 'pull',
        status: 'success',
        recordsProcessed: 1,
        message: `Cliente CNPJ ${customer.cnpj} vinculado ao registro VHSYS #${vhsysId}.`,
      });
      return {
        vhsysId,
        linkedExisting: true,
        status: 'synced',
        message: `Cliente já existente no VHSYS vinculado automaticamente (#${vhsysId}).`,
      };
    }
  }

  // 2. Create new customer in VHSYS (/clientes)
  const payload = {
    tipo_pessoa: 'PJ',
    tipo_cadastro: 'Cliente',
    cnpj_cliente: cnpjDigits,
    razao_cliente: customer.legalName,
    fantasia_cliente: customer.tradeName,
    email_cliente: customer.email,
    fone_cliente: onlyDigits(customer.phone),
    celular_cliente: onlyDigits(customer.phone),
    contato_cliente: customer.contactName || customer.tradeName,
    cep_cliente: onlyDigits(customer.cep),
    endereco_cliente: customer.street,
    numero_cliente: customer.number,
    complemento_cliente: customer.complement,
    bairro_cliente: customer.neighborhood,
    cidade_cliente: customer.city,
    uf_cliente: customer.state.toUpperCase().slice(0, 2),
  };

  const createRes = await vhsysRequest<unknown>('POST', '/clientes', { body: payload });
  const createdObj = createRes.ok ? unwrapVhsysEntity(createRes.data) : null;
  if (createdObj) {
    const createdId = String(
      createdObj['id_cliente'] ??
        (createRes.raw as Record<string, unknown> | undefined)?.['id_cliente'] ??
        ''
    );
    if (createdId) {
      await db
        .update(customers)
        .set({ vhsysId: createdId, updatedAt: new Date() })
        .where(eq(customers.id, customer.id));
      await recordSyncLog({
        module: 'clientes',
        direction: 'push',
        status: 'success',
        recordsProcessed: 1,
        message: `Novo cliente CNPJ ${customer.cnpj} cadastrado no VHSYS (#${createdId}).`,
      });
      return {
        vhsysId: createdId,
        linkedExisting: false,
        status: 'synced',
        message: `Cliente cadastrado no ERP VHSYS (#${createdId}).`,
      };
    }
  }

  await recordSyncLog({
    module: 'clientes',
    direction: 'push',
    status: 'error',
    recordsProcessed: 0,
    message: createRes.error || 'Falha ao cadastrar cliente no VHSYS.',
    details: { cnpj: customer.cnpj },
  });
  return {
    vhsysId: null,
    linkedExisting: false,
    status: 'error',
    message: createRes.error || 'Não foi possível enviar o cliente ao VHSYS no momento.',
  };
}

const inFlightOrderPushes = new Set<number>();

interface VhsysExistingOrderMatch {
  idPed: string;
  idPedido: string;
  statusPedido: unknown;
  raw: Record<string, unknown>;
}

function unwrapVhsysEntity(data: unknown): Record<string, unknown> | null {
  if (!data) return null;
  if (Array.isArray(data)) {
    const first = data[0];
    return first && typeof first === 'object' && !Array.isArray(first)
      ? (first as Record<string, unknown>)
      : null;
  }
  if (typeof data === 'object') {
    return data as Record<string, unknown>;
  }
  return null;
}

async function findExistingVhsysOrderByTag(
  orderNumber: string,
  vhsysCustomerId?: string | null
): Promise<VhsysExistingOrderMatch | null> {
  const tag = orderNumber.trim();
  if (!tag) return null;

  const queries: Array<Record<string, string | number>> = [];
  if (vhsysCustomerId) {
    queries.push({ id_cliente: Number(vhsysCustomerId) || vhsysCustomerId, limit: 100, offset: 0 });
  }
  queries.push({ limit: 100, offset: 0 });

  for (const params of queries) {
    const res = await vhsysRequest<unknown>('GET', '/pedidos', { params });
    if (!res.ok || !Array.isArray(res.data)) {
      continue;
    }

    for (const row of res.data) {
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const ref = String(obj['referencia_pedido'] ?? '');
      const obs = String(obj['obs_pedido'] ?? '');
      const obsInt = String(obj['obs_interno_pedido'] ?? '');
      if (ref.includes(tag) || obs.includes(tag) || obsInt.includes(tag)) {
        const idPed = String(obj['id_ped'] ?? obj['id_pedido'] ?? obj['id'] ?? '').trim();
        if (!idPed) continue;
        return {
          idPed,
          idPedido: String(obj['id_pedido'] ?? obj['numero_pedido'] ?? idPed).trim(),
          statusPedido: obj['status_pedido'] ?? 'Em Aberto',
          raw: obj,
        };
      }
    }
  }
  return null;
}

interface VhsysOrderItemInput {
  vhsysProductId: string | null;
  sku?: string | null;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: string;
  subtotal: string;
}

interface VhsysItemAttemptLog {
  mode: string;
  method: 'POST' | 'PUT';
  endpoint: string;
  status: number;
  httpStatus?: number;
  rawCode?: string;
  verified?: boolean;
  error?: string;
}

interface VhsysProductDefaults {
  status: number;
  httpStatus?: number;
  raw: Record<string, unknown> | null;
  idRegistro: string;
  codProduto: string;
  unit: string;
  cost: string;
  peso: string;
  pesoLiq: string;
  ipi: string;
  icms: string;
  ncm: string;
}

function toFixedDecimalString(val: unknown, fallback: string, decimals = 2): string {
  const num = typeof val === 'number' ? val : parseFloat(String(val ?? '').replace(',', '.'));
  return Number.isFinite(num) && num >= 0 ? num.toFixed(decimals) : fallback;
}

function describeFieldFormat(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (typeof val === 'number') return Number.isInteger(val) ? 'number:int' : 'number:float';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'string') {
    if (val === '') return 'string:empty';
    const match = val.match(/^-?\d+\.(\d+)$/);
    if (match) return `string:dec${match[1].length}`;
    if (/^-?\d+$/.test(val)) return 'string:int';
    return 'string:text';
  }
  if (Array.isArray(val)) return `array:${val.length}`;
  return typeof val;
}

async function fetchVhsysProductDefaults(
  prodIdStr: string,
  cache: Map<string, VhsysProductDefaults>
): Promise<VhsysProductDefaults | null> {
  if (!prodIdStr) return null;
  const cached = cache.get(prodIdStr);
  if (cached) return cached;

  const res = await vhsysRequest<unknown>('GET', `/produtos/${encodeURIComponent(prodIdStr)}`);
  const obj = res.ok ? unwrapVhsysEntity(res.data) : null;
  const defaults: VhsysProductDefaults = {
    status: res.status,
    httpStatus: res.httpStatus,
    raw: obj,
    idRegistro: obj ? String(obj['id_registro'] ?? '').trim() : '',
    codProduto: obj ? String(obj['cod_produto'] ?? '').trim() : '',
    unit: obj ? String(obj['unidade_produto'] ?? '').trim() : '',
    cost: obj ? toFixedDecimalString(obj['valor_custo_produto'], '0.00', 2) : '0.00',
    peso: obj ? toFixedDecimalString(obj['peso_produto'], '0.00', 2) : '0.00',
    pesoLiq: obj ? toFixedDecimalString(obj['peso_liq_produto'], '0.00', 2) : '0.00',
    ipi: obj ? toFixedDecimalString(obj['ipi_produto'] ?? obj['ipi_produto_bkp'], '0.00', 2) : '0.00',
    icms: obj ? toFixedDecimalString(obj['icms_produto'] ?? obj['icms_produto_bkp'], '0.00', 2) : '0.00',
    ncm: obj ? String(obj['ncm_produto'] ?? '').trim() : '',
  };
  cache.set(prodIdStr, defaults);
  return defaults;
}

function buildItemCandidateList(params: {
  vhsysOrderId: string;
  vhsysOrderNumber: string;
  item: VhsysOrderItemInput;
  prodDefaults: VhsysProductDefaults | null;
}): Array<{ key: string; method: 'POST' | 'PUT'; endpoint: string; body: unknown }> {
  const { vhsysOrderId, vhsysOrderNumber, item, prodDefaults } = params;
  const safeId = encodeURIComponent(vhsysOrderId);
  const safeNum =
    vhsysOrderNumber && vhsysOrderNumber !== vhsysOrderId
      ? encodeURIComponent(vhsysOrderNumber)
      : '';

  const prodIdStr = item.vhsysProductId ? String(item.vhsysProductId).trim() : '';
  const prodIdNum = prodIdStr ? Number(prodIdStr) || prodIdStr : undefined;
  const idPedVal = Number(vhsysOrderId) || vhsysOrderId;

  const qtyNum = Number(item.quantity);
  const safeQty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : 1;
  const unitPriceNum = parseFloat(item.unitPrice);
  const safeUnitPrice = Number.isFinite(unitPriceNum) ? unitPriceNum : 0;
  const totalNum = parseFloat(item.subtotal);
  const safeTotal = Number.isFinite(totalNum) ? totalNum : safeQty * safeUnitPrice;

  const prodUnit = prodDefaults?.unit || item.unit || 'UN';
  const prodCode = prodDefaults?.codProduto || item.sku || '';
  const prodCost = prodDefaults?.cost || '0.00';
  const prodPeso = prodDefaults?.peso || '0.00';
  const prodPesoLiq = prodDefaults?.pesoLiq || prodPeso;
  const prodIpi = prodDefaults?.ipi || '0.00';
  const prodIcms = prodDefaults?.icms || '0.00';

  const docFullEnriched: Record<string, unknown> = {
    ...(prodIdNum !== undefined ? { id_produto: prodIdNum } : {}),
    desc_produto: item.productName,
    unidade_produto: prodUnit,
    qtde_produto: safeQty.toFixed(2),
    desconto_produto: '0.00',
    ipi_produto: prodIpi,
    icms_produto: prodIcms,
    valor_unit_produto: safeUnitPrice.toFixed(2),
    valor_custo_produto: prodCost,
    peso_produto: prodPeso,
    peso_liq_produto: prodPesoLiq,
  };

  const docFullWithIdPedAndTotal: Record<string, unknown> = {
    id_ped: idPedVal,
    ...docFullEnriched,
    ...(prodCode ? { cod_produto: prodCode } : {}),
    valor_total_produto: safeTotal.toFixed(2),
  };

  const docPrecision46: Record<string, unknown> = {
    ...(prodIdNum !== undefined ? { id_produto: prodIdNum } : {}),
    desc_produto: item.productName,
    qtde_produto: safeQty.toFixed(4),
    valor_unit_produto: safeUnitPrice.toFixed(6),
    valor_custo_produto: toFixedDecimalString(prodCost, '0.000000', 6),
    valor_total_produto: Number(safeTotal.toFixed(2)),
    desconto_produto: '0.00',
  };

  const docFullNum: Record<string, unknown> = {
    ...(prodIdNum !== undefined ? { id_produto: prodIdNum } : {}),
    desc_produto: item.productName,
    unidade_produto: prodUnit,
    qtde_produto: safeQty,
    desconto_produto: 0,
    ipi_produto: parseFloat(prodIpi) || 0,
    icms_produto: parseFloat(prodIcms) || 0,
    valor_unit_produto: Number(safeUnitPrice.toFixed(2)),
    valor_custo_produto: parseFloat(prodCost) || 0,
    peso_produto: parseFloat(prodPeso) || 0,
    peso_liq_produto: parseFloat(prodPesoLiq) || 0,
    valor_total_produto: Number(safeTotal.toFixed(2)),
  };

  const candidates: Array<{ key: string; method: 'POST' | 'PUT'; endpoint: string; body: unknown }> = [
    {
      key: 'doc_full_enriched',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: docFullEnriched,
    },
    {
      key: 'doc_full_with_id_ped_total',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: docFullWithIdPedAndTotal,
    },
    {
      key: 'doc_precision_4_6',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: docPrecision46,
    },
    {
      key: 'doc_full_num',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: docFullNum,
    },
    ...(prodIdStr
      ? [
          {
            key: 'doc_id_string',
            method: 'POST' as const,
            endpoint: `/pedidos/${safeId}/produtos`,
            body: { ...docFullEnriched, id_produto: prodIdStr },
          },
        ]
      : []),
    {
      key: 'wrapped_array',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: [docFullEnriched],
    },
    {
      key: 'wrapped_produtos_obj',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: { produtos: [docFullEnriched] },
    },
    ...(safeNum
      ? [
          {
            key: 'by_order_number_full',
            method: 'POST' as const,
            endpoint: `/pedidos/${safeNum}/produtos`,
            body: docFullEnriched,
          },
        ]
      : []),
    {
      key: 'singular_produto_ep',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produto`,
      body: docFullEnriched,
    },
    {
      key: 'itens_ep',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/itens`,
      body: docFullEnriched,
    },
    ...(prodIdStr
      ? [
          {
            key: 'put_with_prod_id',
            method: 'PUT' as const,
            endpoint: `/pedidos/${safeId}/produtos/${encodeURIComponent(prodIdStr)}`,
            body: docFullEnriched,
          },
        ]
      : []),
  ];

  const idReg = prodDefaults?.idRegistro ?? '';
  if (idReg && idReg !== prodIdStr && Number(idReg) > 0) {
    candidates.push({
      key: 'doc_with_id_registro',
      method: 'POST',
      endpoint: `/pedidos/${safeId}/produtos`,
      body: { ...docFullEnriched, id_produto: Number(idReg) || idReg },
    });
  }

  return candidates;
}

async function runSanitizedOrderItemProbe(params: {
  vhsysOrderId: string;
  vhsysOrderNumber: string;
  firstProdId: string;
  firstProdDefaults: VhsysProductDefaults | null;
}): Promise<Record<string, unknown>> {
  const safeId = encodeURIComponent(params.vhsysOrderId);
  const [targetOrderRes, targetItemsRes] = await Promise.all([
    vhsysRequest<unknown>('GET', `/pedidos/${safeId}`),
    vhsysRequest<unknown>('GET', `/pedidos/${safeId}/produtos`),
  ]);
  const targetOrderObj = targetOrderRes.ok ? unwrapVhsysEntity(targetOrderRes.data) : null;

  let targetByNum: Record<string, unknown> | null = null;
  if (params.vhsysOrderNumber && params.vhsysOrderNumber !== params.vhsysOrderId) {
    const byNumRes = await vhsysRequest<unknown>(
      'GET',
      `/pedidos/${encodeURIComponent(params.vhsysOrderNumber)}/produtos`
    );
    targetByNum = {
      status: byNumRes.status,
      httpStatus: byNumRes.httpStatus,
      count: byNumRes.ok && Array.isArray(byNumRes.data) ? byNumRes.data.length : null,
    };
  }

  // Inspect a real existing order with value > 0 to learn exact item schema (keys & types only, zero PII)
  let existingSample: Record<string, unknown> | null = null;
  const recentOrdersRes = await vhsysRequest<unknown>('GET', '/pedidos', { params: { limit: 15, offset: 0 } });
  if (recentOrdersRes.ok && Array.isArray(recentOrdersRes.data)) {
    for (const row of recentOrdersRes.data) {
      if (!row || typeof row !== 'object') continue;
      const obj = row as Record<string, unknown>;
      const total = parseFloat(String(obj['valor_total_nota'] ?? '0'));
      const candidateIdPed = String(obj['id_ped'] ?? '').trim();
      if (!candidateIdPed || candidateIdPed === params.vhsysOrderId || !(total > 0)) continue;

      const sampleItemsRes = await vhsysRequest<unknown>(
        'GET',
        `/pedidos/${encodeURIComponent(candidateIdPed)}/produtos`
      );
      if (sampleItemsRes.ok && Array.isArray(sampleItemsRes.data) && sampleItemsRes.data.length > 0) {
        const firstItem = sampleItemsRes.data[0] as Record<string, unknown>;
        const fieldFormats: Record<string, string> = {};
        for (const [k, v] of Object.entries(firstItem)) {
          fieldFormats[k] = describeFieldFormat(v);
        }
        existingSample = {
          status: sampleItemsRes.status,
          httpStatus: sampleItemsRes.httpStatus,
          count: sampleItemsRes.data.length,
          keys: Object.keys(firstItem).slice(0, 35),
          fieldFormats,
        };
        break;
      }
      if (!existingSample) {
        existingSample = {
          status: sampleItemsRes.status,
          httpStatus: sampleItemsRes.httpStatus,
          count: sampleItemsRes.ok && Array.isArray(sampleItemsRes.data) ? sampleItemsRes.data.length : null,
        };
      }
    }
  }

  const pRaw = params.firstProdDefaults?.raw ?? null;
  const productSample = params.firstProdId
    ? {
        status: params.firstProdDefaults?.status ?? 0,
        httpStatus: params.firstProdDefaults?.httpStatus ?? 0,
        exists: Boolean(pRaw),
        keys: pRaw ? Object.keys(pRaw).slice(0, 35) : [],
        hasUnit: Boolean(pRaw?.['unidade_produto']),
        hasCost: pRaw ? parseFloat(String(pRaw['valor_custo_produto'] ?? '0')) > 0 : false,
        hasPeso: pRaw ? parseFloat(String(pRaw['peso_produto'] ?? '0')) > 0 : false,
        hasNcm: Boolean(pRaw?.['ncm_produto']),
        tipoProduto: pRaw ? String(pRaw['tipo_produto'] ?? '') : null,
        kitProduto: pRaw ? String(pRaw['kit_produto'] ?? '') : null,
        produtoVariado: pRaw ? String(pRaw['produto_variado'] ?? '') : null,
        hasIdRegistroDiff:
          Boolean(params.firstProdDefaults?.idRegistro) &&
          params.firstProdDefaults?.idRegistro !== params.firstProdId,
      }
    : null;

  return {
    targetGet: {
      orderStatus: targetOrderRes.status,
      orderHttpStatus: targetOrderRes.httpStatus,
      itemsStatus: targetItemsRes.status,
      itemsHttpStatus: targetItemsRes.httpStatus,
      itemsCount: targetItemsRes.ok && Array.isArray(targetItemsRes.data) ? targetItemsRes.data.length : null,
      orderStatusText: targetOrderObj ? String(targetOrderObj['status_pedido'] ?? '') : null,
      orderTotalPositive: targetOrderObj
        ? parseFloat(String(targetOrderObj['valor_total_nota'] ?? '0')) > 0
        : null,
    },
    ...(targetByNum ? { targetByNum } : {}),
    existingSample,
    productSample,
  };
}

async function ensureVhsysOrderItemsSynced(
  vhsysOrderId: string,
  items: VhsysOrderItemInput[],
  options?: {
    vhsysOrderNumber?: string | null;
    vhsysCustomerId?: string | null;
    customerName?: string;
    subtotal?: string;
    total?: string;
  }
): Promise<{
  ok: boolean;
  syncedCount: number;
  error?: string;
  attempts?: VhsysItemAttemptLog[];
  probe?: Record<string, unknown>;
}> {
  if (items.length === 0) {
    return { ok: true, syncedCount: 0 };
  }

  const safeId = encodeURIComponent(vhsysOrderId);
  const vhsysOrderNumber = (options?.vhsysOrderNumber ?? '').trim();
  const existingRes = await vhsysRequest<unknown>('GET', `/pedidos/${safeId}/produtos`);
  const existingList = existingRes.ok && Array.isArray(existingRes.data) ? existingRes.data : [];

  if (existingList.length >= items.length) {
    return { ok: true, syncedCount: existingList.length };
  }

  const fetchCurrentCount = async (): Promise<number | null> => {
    const res = await vhsysRequest<unknown>('GET', `/pedidos/${safeId}/produtos`);
    return res.ok && Array.isArray(res.data) ? res.data.length : null;
  };

  let syncedCount = existingList.length;
  const existingProductIds = new Set(
    existingList
      .map((row) => String((row as Record<string, unknown>)['id_produto'] ?? '').trim())
      .filter(Boolean)
  );
  const existingDescs = new Set(
    existingList
      .map((row) => String((row as Record<string, unknown>)['desc_produto'] ?? '').trim().toLowerCase())
      .filter(Boolean)
  );

  const productCache = new Map<string, VhsysProductDefaults>();
  const itemAttempts: VhsysItemAttemptLog[] = [];
  let winningKey: string | null = null;

  for (const item of items) {
    const prodIdStr = item.vhsysProductId ? String(item.vhsysProductId).trim() : '';
    const descLower = item.productName.trim().toLowerCase();
    if ((prodIdStr && existingProductIds.has(prodIdStr)) || existingDescs.has(descLower)) {
      continue;
    }

    const prodDefaults = await fetchVhsysProductDefaults(prodIdStr, productCache);
    const candidates = buildItemCandidateList({
      vhsysOrderId,
      vhsysOrderNumber,
      item,
      prodDefaults,
    });

    const activeWinningKey: string | null = winningKey;
    const orderedCandidates: Array<{
      key: string;
      method: 'POST' | 'PUT';
      endpoint: string;
      body: unknown;
    }> = activeWinningKey
      ? [
          ...candidates.filter((c) => c.key === activeWinningKey),
          ...candidates.filter((c) => c.key !== activeWinningKey),
        ]
      : candidates;

    let added = false;
    let lastErr = '';
    let prevStatus = 0;

    for (let cIdx = 0; cIdx < orderedCandidates.length; cIdx++) {
      const candidate = orderedCandidates[cIdx];

      // Avoid duplicates if a prior non-validation call may have silently persisted the item
      if (cIdx > 0 && prevStatus !== 400 && prevStatus !== 403 && prevStatus !== 422 && prevStatus !== 404) {
        const curCount = await fetchCurrentCount();
        if (curCount !== null && curCount > syncedCount) {
          syncedCount = curCount;
          added = true;
          break;
        }
      }

      const addRes = await vhsysRequest<unknown>(candidate.method, candidate.endpoint, {
        body: candidate.body,
      });
      prevStatus = addRes.status;
      const rawCodeVal = (addRes.raw as Record<string, unknown> | undefined)?.['code'];

      let verified = false;
      if (addRes.ok) {
        const entity = unwrapVhsysEntity(addRes.data);
        const hasItemPk = Boolean(entity?.['id_ped_produto'] ?? entity?.['id_ped_prod']);
        const afterCount = hasItemPk ? null : await fetchCurrentCount();
        if (hasItemPk || (afterCount !== null && afterCount > syncedCount)) {
          verified = true;
        }
      }

      itemAttempts.push({
        mode: candidate.key,
        method: candidate.method,
        endpoint: candidate.endpoint,
        status: addRes.status,
        httpStatus: addRes.httpStatus,
        ...(rawCodeVal !== undefined ? { rawCode: String(rawCodeVal) } : {}),
        ...(addRes.ok ? { verified } : { error: addRes.error }),
      });

      if (addRes.ok && verified) {
        winningKey = candidate.key;
        added = true;
        break;
      }

      lastErr = addRes.ok
        ? 'API respondeu 200 sem confirmar inclusão do item no pedido.'
        : addRes.error || lastErr;

      if (addRes.status === 0 || addRes.status === 401) {
        break;
      }
    }

    if (!added) {
      // Last-resort batch fallback: PUT /pedidos/{id_ped} with enriched produtos array
      if (options?.vhsysCustomerId && options?.customerName) {
        const enrichedBatch = await Promise.all(
          items.map(async (it) => {
            const pid = it.vhsysProductId ? String(it.vhsysProductId).trim() : '';
            const pDef = await fetchVhsysProductDefaults(pid, productCache);
            const qty = Number(it.quantity) > 0 ? Number(it.quantity) : 1;
            const unitPrice = parseFloat(it.unitPrice) || 0;
            const total = parseFloat(it.subtotal) || qty * unitPrice;
            return {
              ...(pid ? { id_produto: Number(pid) || pid } : {}),
              desc_produto: it.productName,
              unidade_produto: pDef?.unit || it.unit || 'UN',
              qtde_produto: qty.toFixed(2),
              desconto_produto: '0.00',
              ipi_produto: pDef?.ipi || '0.00',
              icms_produto: pDef?.icms || '0.00',
              valor_unit_produto: unitPrice.toFixed(2),
              valor_custo_produto: pDef?.cost || '0.00',
              peso_produto: pDef?.peso || '0.00',
              peso_liq_produto: pDef?.pesoLiq || '0.00',
              valor_total_produto: total.toFixed(2),
            };
          })
        );

        const putBody = {
          id_cliente: Number(options.vhsysCustomerId) || options.vhsysCustomerId,
          nome_cliente: options.customerName,
          status_pedido: 'Em Aberto',
          ...(options.subtotal ? { valor_total_produtos: parseFloat(options.subtotal).toFixed(2) } : {}),
          desconto_pedido: '0.00',
          frete_pedido: '0.00',
          ...(options.total ? { valor_total_nota: parseFloat(options.total).toFixed(2) } : {}),
          produtos: enrichedBatch,
        };
        const putRes = await vhsysRequest<unknown>('PUT', `/pedidos/${safeId}`, { body: putBody });
        const afterPutCount = await fetchCurrentCount();
        const putVerified = afterPutCount !== null && afterPutCount >= items.length;
        const putRawCode = (putRes.raw as Record<string, unknown> | undefined)?.['code'];
        itemAttempts.push({
          mode: 'batch_put_order_produtos',
          method: 'PUT',
          endpoint: `/pedidos/${safeId}`,
          status: putRes.status,
          httpStatus: putRes.httpStatus,
          ...(putRawCode !== undefined ? { rawCode: String(putRawCode) } : {}),
          verified: putVerified,
          ...(putRes.ok ? {} : { error: putRes.error }),
        });
        if (putVerified && afterPutCount !== null) {
          return { ok: true, syncedCount: afterPutCount };
        }
      }

      const firstProdId = items.find((i) => i.vhsysProductId)?.vhsysProductId?.trim() ?? '';
      const firstProdDefaults = firstProdId ? productCache.get(firstProdId) ?? null : null;
      const probe = await runSanitizedOrderItemProbe({
        vhsysOrderId,
        vhsysOrderNumber,
        firstProdId,
        firstProdDefaults,
      });

      return {
        ok: false,
        syncedCount,
        error: `Falha ao incluir item "${item.productName}" no pedido #${vhsysOrderId}: ${lastErr || 'erro desconhecido'}`,
        attempts: itemAttempts.slice(0, 25),
        probe,
      };
    }

    syncedCount++;
  }

  // Verify persisted item count in VHSYS
  const verifiedCount = await fetchCurrentCount();
  if (verifiedCount !== null && verifiedCount < items.length) {
    return {
      ok: false,
      syncedCount: verifiedCount,
      error: `VHSYS confirmou apenas ${verifiedCount} de ${items.length} item(ns) no pedido #${vhsysOrderId}.`,
      attempts: itemAttempts.slice(0, 25),
    };
  }

  return { ok: true, syncedCount: verifiedCount ?? syncedCount };
}

async function ensureVhsysOrderInstallmentsSynced(
  vhsysOrderId: string,
  parcelas: Array<{
    data_parcela: string;
    valor_parcela: string;
    forma_pagamento: string;
  }>,
  extraFormaCandidates: string[] = []
): Promise<{ ok: boolean; syncedCount: number; warning?: string }> {
  if (parcelas.length === 0) {
    return { ok: true, syncedCount: 0 };
  }

  const safeId = encodeURIComponent(vhsysOrderId);
  const existingRes = await vhsysRequest<unknown>('GET', `/pedidos/${safeId}/parcelas`);
  const existingList = existingRes.ok && Array.isArray(existingRes.data) ? existingRes.data : [];

  if (existingList.length >= parcelas.length) {
    return { ok: true, syncedCount: existingList.length };
  }

  let syncedCount = existingList.length;
  for (let idx = existingList.length; idx < parcelas.length; idx++) {
    const p = parcelas[idx];
    const formaList = [
      ...new Set(
        [p.forma_pagamento, ...extraFormaCandidates, 'Boleto', 'Boleto Bancário', 'Outros'].filter(Boolean)
      ),
    ];
    const candidates: Array<Record<string, unknown>> = [
      ...formaList.map((forma) => ({
        data_parcela: p.data_parcela,
        valor_parcela: p.valor_parcela,
        forma_pagamento: forma,
      })),
      { data_parcela: p.data_parcela, valor_parcela: p.valor_parcela },
    ];

    let registered = false;
    let lastError = '';
    const tried = new Set<string>();

    for (const candidateBody of candidates) {
      const sig = JSON.stringify(candidateBody);
      if (tried.has(sig)) continue;
      tried.add(sig);

      const res = await vhsysRequest<Record<string, unknown>>('POST', `/pedidos/${safeId}/parcelas`, {
        body: candidateBody,
      });
      if (res.ok) {
        registered = true;
        break;
      }
      lastError = res.error || lastError;
      if (res.status === 0 || res.status === 401) {
        break;
      }
      const lower = lastError.toLowerCase();
      if (!lower.includes('forma_pagamento') && res.status !== 404) {
        break;
      }
    }

    if (!registered) {
      return {
        ok: false,
        syncedCount,
        warning: `Parcela ${idx + 1} não registrada automaticamente: ${lastError || 'verifique no ERP'}.`,
      };
    }
    syncedCount++;
  }

  return { ok: true, syncedCount };
}

interface FormaDiscoveryProbeMeta {
  formasEpStatus: Record<string, number>;
  pedidosStatus: number;
  pedidosCount: number;
  samplePedidoKeys: string[];
}

let cachedDiscoveredFormas: string[] = [];
let cachedProbeMeta: FormaDiscoveryProbeMeta = {
  formasEpStatus: {},
  pedidosStatus: 0,
  pedidosCount: 0,
  samplePedidoKeys: [],
};
let lastFormaDiscoveryAt = 0;
const FORMA_DISCOVERY_TTL_MS = 10 * 60 * 1000;
const FORMA_EMPTY_TTL_MS = 60 * 1000;

async function discoverVhsysFormaPagamentoCandidates(preferred: string): Promise<{
  discovered: string[];
  candidates: string[];
  probeMeta: FormaDiscoveryProbeMeta;
}> {
  const ttl = cachedDiscoveredFormas.length > 0 ? FORMA_DISCOVERY_TTL_MS : FORMA_EMPTY_TTL_MS;
  if (Date.now() - lastFormaDiscoveryAt > ttl) {
    lastFormaDiscoveryAt = Date.now();
    const found = new Set<string>();
    const formasEpStatus: Record<string, number> = {};

    // 1. Probe dedicated payment method endpoints if enabled on account
    for (const ep of ['/formas-pagamento', '/meios-pagamento']) {
      const epRes = await vhsysRequest<unknown>('GET', ep, { params: { limit: 50, offset: 0 } });
      formasEpStatus[ep] = epRes.status;
      if (epRes.ok && Array.isArray(epRes.data)) {
        for (const item of epRes.data) {
          if (item && typeof item === 'object') {
            const obj = item as Record<string, unknown>;
            const val = String(
              obj['forma_pagamento'] ?? obj['nome'] ?? obj['descricao'] ?? obj['desc_forma'] ?? ''
            ).trim();
            if (val && val.length <= 60) found.add(val);
          }
        }
      }
    }

    // 2. Inspect existing orders' parcelas in the user's real VHSYS account (read-only)
    const ordersRes = await vhsysRequest<unknown>('GET', '/pedidos', { params: { limit: 15, offset: 0 } });
    let pedidosCount = 0;
    let samplePedidoKeys: string[] = [];
    if (ordersRes.ok && Array.isArray(ordersRes.data)) {
      pedidosCount = ordersRes.data.length;
      const firstRow = ordersRes.data[0];
      if (firstRow && typeof firstRow === 'object') {
        samplePedidoKeys = Object.keys(firstRow as Record<string, unknown>).slice(0, 30);
      }

      const orderIds: string[] = [];
      for (const row of ordersRes.data) {
        if (!row || typeof row !== 'object') continue;
        const obj = row as Record<string, unknown>;
        const fp = String(obj['forma_pagamento'] ?? '').trim();
        if (fp && fp.length <= 60) found.add(fp);
        const oid = String(obj['id_ped'] ?? '').trim();
        if (oid && orderIds.length < 8) orderIds.push(oid);
      }

      for (const oid of orderIds) {
        const pRes = await vhsysRequest<unknown>('GET', `/pedidos/${encodeURIComponent(oid)}/parcelas`);
        if (pRes.ok && Array.isArray(pRes.data)) {
          for (const p of pRes.data) {
            if (!p || typeof p !== 'object') continue;
            const fp = String((p as Record<string, unknown>)['forma_pagamento'] ?? '').trim();
            if (fp && fp.length <= 60) found.add(fp);
          }
        }
        if (found.size >= 5) break;
      }
    }

    cachedDiscoveredFormas = [...found];
    cachedProbeMeta = {
      formasEpStatus,
      pedidosStatus: ordersRes.status,
      pedidosCount,
      samplePedidoKeys,
    };
  }

  const prefNorm = preferred
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  // Prioritize real account values matching the preferred category first
  const matchingDiscovered = cachedDiscoveredFormas.filter((f) => {
    const fn = f.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return fn === prefNorm || fn.includes(prefNorm) || prefNorm.includes(fn);
  });

  const standardFallbacks = [
    preferred,
    'Boleto Bancário',
    'Boleto bancário',
    'Boleto',
    'Boleto bancario',
    'Dinheiro',
    'Pix',
    'PIX',
    'Cartão de Crédito',
    'Cartão de crédito',
    'Cartão de Débito',
    'Transferência Bancária',
    'Transferência bancária',
    'Transferência',
    'Depósito Bancário',
    'Depósito bancário',
    'Cheque',
    'Outros',
    'Sem pagamento',
    'Duplicata Mercantil',
  ];

  const ordered = [
    ...new Set([...matchingDiscovered, ...cachedDiscoveredFormas, ...standardFallbacks].filter(Boolean)),
  ];

  return { discovered: cachedDiscoveredFormas, candidates: ordered, probeMeta: cachedProbeMeta };
}

export async function pushOrderToVhsys(orderId: number): Promise<{
  ok: boolean;
  erpSyncStatus: 'synced' | 'pending_erp' | 'failed';
  vhsysOrderId: string | null;
  vhsysOrderNumber: string | null;
  status: string;
  error?: string;
}> {
  if (inFlightOrderPushes.has(orderId)) {
    const current = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
    return {
      ok: current?.erpSyncStatus === 'synced',
      erpSyncStatus: (current?.erpSyncStatus as 'synced' | 'pending_erp' | 'failed') ?? 'pending_erp',
      vhsysOrderId: current?.vhsysOrderId ?? null,
      vhsysOrderNumber: current?.vhsysOrderNumber ?? null,
      status: current?.status ?? 'Pedido recebido',
      error: 'Sincronização deste pedido já está em andamento.',
    };
  }

  inFlightOrderPushes.add(orderId);
  try {
    const orderRow = await db.query.orders.findFirst({
      where: eq(orders.id, orderId),
    });
    if (!orderRow) {
      return {
        ok: false,
        erpSyncStatus: 'failed',
        vhsysOrderId: null,
        vhsysOrderNumber: null,
        status: 'Pedido recebido',
        error: 'Pedido não encontrado.',
      };
    }

    // Idempotency protection: never duplicate already synced order in VHSYS
    if (orderRow.vhsysOrderId && orderRow.erpSyncStatus === 'synced') {
      return {
        ok: true,
        erpSyncStatus: 'synced',
        vhsysOrderId: orderRow.vhsysOrderId,
        vhsysOrderNumber: orderRow.vhsysOrderNumber,
        status: orderRow.status,
      };
    }

    const cfg = getVhsysConfigState();
    if (!cfg.configured) {
      return {
        ok: false,
        erpSyncStatus: 'pending_erp',
        vhsysOrderId: null,
        vhsysOrderNumber: null,
        status: 'Pedido recebido',
        error: 'Aguardando configuração das credenciais VHSYS para transmissão automática ao ERP.',
      };
    }

    const customer = await db.query.customers.findFirst({
      where: eq(customers.id, orderRow.customerId),
    });
    if (!customer) {
      return {
        ok: false,
        erpSyncStatus: 'failed',
        vhsysOrderId: null,
        vhsysOrderNumber: null,
        status: orderRow.status,
        error: 'Cliente do pedido não encontrado.',
      };
    }

    // Ensure customer exists in VHSYS before pushing sales order
    let vhsysCustomerId = customer.vhsysId;
    if (!vhsysCustomerId) {
      const syncCust = await findOrCreateVhsysCustomer(customer);
      vhsysCustomerId = syncCust.vhsysId;
      if (!vhsysCustomerId) {
        const custErr = `Não foi possível vincular o cliente no VHSYS antes do pedido: ${syncCust.message}`;
        await db
          .update(orders)
          .set({ erpSyncStatus: 'failed', erpError: custErr, updatedAt: new Date() })
          .where(eq(orders.id, orderId));
        await recordSyncLog({
          module: 'pedidos',
          direction: 'push',
          status: 'error',
          recordsProcessed: 0,
          message: `Falha no envio do pedido ${orderRow.orderNumber}: ${custErr}`,
        });
        return {
          ok: false,
          erpSyncStatus: 'failed',
          vhsysOrderId: null,
          vhsysOrderNumber: null,
          status: orderRow.status,
          error: custErr,
        };
      }
    }

    const items = await db.query.orderItems.findMany({
      where: (oi, { eq: eqFn }) => eqFn(oi.orderId, orderId),
    });

    const cond = orderRow.paymentConditionId
      ? await db.query.paymentConditions.findFirst({
          where: eq(paymentConditions.id, orderRow.paymentConditionId),
        })
      : null;

    // Build installments schedule matching VHSYS /pedidos schema & payment condition due days
    const totalNum = parseFloat(orderRow.total);
    const dueDaysSchedule = parsePaymentConditionDueDays(
      orderRow.paymentConditionName,
      orderRow.installments || cond?.installments || 1,
      cond?.firstDueDays ?? 0,
      cond?.daysInterval ?? 30
    );
    const numParcelas = dueDaysSchedule.length;
    const baseVal = Number((totalNum / numParcelas).toFixed(2));
    const vhsysFormaPagamento = mapPaymentConditionToVhsysFormaPagamento(orderRow.paymentConditionName);
    const parcelas = dueDaysSchedule.map((daysOffset, idx) => {
      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + daysOffset);
      const val =
        idx === numParcelas - 1
          ? Number((totalNum - baseVal * (numParcelas - 1)).toFixed(2))
          : baseVal;
      return {
        data_parcela: getBrazilDateIso(dueDate),
        valor_parcela: val.toFixed(2),
        forma_pagamento: vhsysFormaPagamento,
      };
    });

    let vhsysOrderId = orderRow.vhsysOrderId || '';
    let vhsysOrderNumber = orderRow.vhsysOrderNumber || '';
    let realStatus = orderRow.status || 'Pedido recebido';
    let lastRawResponse: Record<string, unknown> | null =
      (orderRow.erpResponse as Record<string, unknown> | null) ?? null;

    // Discover real forma_pagamento values accepted by this VHSYS account first
    const { discovered, candidates: formaCandidates, probeMeta } =
      await discoverVhsysFormaPagamentoCandidates(vhsysFormaPagamento);
    const initialForma = formaCandidates[0] || vhsysFormaPagamento;

    // Step 1: Create order header in VHSYS if not yet created (prevents duplicate headers on retry)
    if (!vhsysOrderId) {
      // Check if a previous attempt already created this exact order number in VHSYS
      const existingMatch = await findExistingVhsysOrderByTag(orderRow.orderNumber, vhsysCustomerId);
      if (existingMatch) {
        vhsysOrderId = existingMatch.idPed;
        vhsysOrderNumber = existingMatch.idPedido;
        realStatus = mapVhsysOrderStatus(existingMatch.statusPedido);
        lastRawResponse = existingMatch.raw;
        await db
          .update(orders)
          .set({
            vhsysOrderId,
            vhsysOrderNumber: vhsysOrderNumber || vhsysOrderId,
            status: realStatus,
            erpResponse: lastRawResponse,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId));
      }
    }

    if (!vhsysOrderId) {
      const orderDate = getBrazilDateIso(orderRow.createdAt ? new Date(orderRow.createdAt) : new Date());
      const customerIdNum = Number(vhsysCustomerId) || vhsysCustomerId;
      const condIdNum = cond?.vhsysId ? Number(cond.vhsysId) || cond.vhsysId : undefined;
      const subtotalStr = parseFloat(orderRow.subtotal || orderRow.total).toFixed(2);
      const totalStr = totalNum.toFixed(2);
      const obsPedido = [
        `Pedido Catálogo B2B #${orderRow.orderNumber}`,
        orderRow.notes ? `Obs: ${orderRow.notes}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const minimalItems = items.map((item) => ({
        ...(item.vhsysProductId ? { id_produto: Number(item.vhsysProductId) || item.vhsysProductId } : {}),
        desc_produto: item.productName,
        qtde_produto: Number(item.quantity).toFixed(2),
        valor_unit_produto: parseFloat(item.unitPrice).toFixed(2),
      }));

      const attemptLog: Array<{ mode: string; status: number; rawCode?: string; error?: string }> = [];
      let res: VhsysApiResult<Record<string, unknown>> = {
        ok: false,
        status: 0,
        error: 'Falha ao enviar pedido para o ERP VHSYS.',
      };

      // Always send mandatory nome_cliente + status_pedido and create clean header FIRST,
      // then attach items via POST /pedidos/{id_ped}/produtos (avoids VHSYS inline-array 404).
      const variants: Array<{
        mode: string;
        body: Record<string, unknown>;
        allowFormaRetry?: boolean;
      }> = [
        {
          mode: 'header_clean_with_cond',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            data_pedido: orderDate,
            referencia_pedido: orderRow.orderNumber,
            obs_pedido: obsPedido,
            ...(condIdNum !== undefined
              ? {
                  condicao_pagamento_id: condIdNum,
                  condicao_pagamento: orderRow.paymentConditionName,
                }
              : {}),
          },
        },
        {
          mode: 'header_clean_no_cond',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            data_pedido: orderDate,
            referencia_pedido: orderRow.orderNumber,
            obs_pedido: obsPedido,
          },
        },
        {
          mode: 'header_minimal_dated',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            data_pedido: orderDate,
            obs_pedido: obsPedido,
          },
        },
        {
          mode: 'header_minimal_bare',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            obs_pedido: obsPedido,
          },
        },
        {
          mode: 'header_only_required',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
          },
        },
        {
          mode: 'full_with_nome_and_totals',
          body: {
            id_cliente: customerIdNum,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            data_pedido: orderDate,
            referencia_pedido: orderRow.orderNumber,
            valor_total_produtos: subtotalStr,
            desconto_pedido: '0.00',
            frete_pedido: '0.00',
            valor_total_nota: totalStr,
            obs_pedido: obsPedido,
            produtos: minimalItems,
          },
        },
      ];

      for (let vIdx = 0; vIdx < variants.length; vIdx++) {
        const variant = variants[vIdx];

        // On retries after non-validation failures (e.g. 404/5xx), verify VHSYS did not silently create the header
        if (vIdx > 0 && res.status !== 403 && res.status !== 400 && res.status !== 422) {
          const checkCreated = await findExistingVhsysOrderByTag(orderRow.orderNumber, vhsysCustomerId);
          if (checkCreated) {
            res = {
              ok: true,
              status: 200,
              data: checkCreated.raw,
              raw: checkCreated.raw,
            };
            lastRawResponse = checkCreated.raw;
            attemptLog.push({ mode: `recovered_existing:${checkCreated.idPed}`, status: 200 });
            break;
          }
        }

        res = await vhsysRequest<Record<string, unknown>>('POST', '/pedidos', { body: variant.body });
        lastRawResponse = (res.raw as Record<string, unknown>) ?? null;
        const rawCodeVal = lastRawResponse?.['code'];
        attemptLog.push({
          mode: variant.mode,
          status: res.status,
          ...(rawCodeVal !== undefined ? { rawCode: String(rawCodeVal) } : {}),
          ...(res.ok ? {} : { error: res.error }),
        });

        if (res.ok) {
          break;
        }
        // Hard stop on network failure or authentication error
        if (res.status === 0 || res.status === 401) {
          break;
        }

        // If VHSYS explicitly rejected forma_pagamento value, cycle discovered/standard alternatives
        if (variant.allowFormaRetry && (res.error || '').toLowerCase().includes('forma_pagamento')) {
          let resolvedViaForma = false;
          for (const candidateForma of formaCandidates.slice(1)) {
            const retryBody: Record<string, unknown> = {
              ...variant.body,
              parcelas: parcelas.map((p) => ({
                ...p,
                forma_pagamento: candidateForma,
              })),
            };
            res = await vhsysRequest<Record<string, unknown>>('POST', '/pedidos', { body: retryBody });
            lastRawResponse = (res.raw as Record<string, unknown>) ?? null;
            const retryCodeVal = lastRawResponse?.['code'];
            attemptLog.push({
              mode: `forma:${candidateForma}`,
              status: res.status,
              ...(retryCodeVal !== undefined ? { rawCode: String(retryCodeVal) } : {}),
              ...(res.ok ? {} : { error: res.error }),
            });
            if (res.ok) {
              resolvedViaForma = true;
              break;
            }
            if (res.status === 0 || res.status === 401) {
              break;
            }
            if (!(res.error || '').toLowerCase().includes('forma_pagamento')) {
              break;
            }
          }
          if (resolvedViaForma || res.status === 0 || res.status === 401) {
            break;
          }
        }
      }

      const createdOrderObj = res.ok ? unwrapVhsysEntity(res.data) : null;
      if (!res.ok || !createdOrderObj) {
        const errMsg = res.error || extractVhsysErrorMessage(lastRawResponse, res.status);

        // Sanitized read-only diagnostic probe (status codes & keys only; zero PII/secrets)
        const clienteProbe = await vhsysRequest<unknown>(
          'GET',
          `/clientes/${encodeURIComponent(String(vhsysCustomerId))}`
        );
        const firstVhsysProdId = items.find((i) => i.vhsysProductId)?.vhsysProductId ?? '';
        const produtoProbe = firstVhsysProdId
          ? await vhsysRequest<unknown>('GET', `/produtos/${encodeURIComponent(String(firstVhsysProdId))}`)
          : null;

        await db
          .update(orders)
          .set({
            erpSyncStatus: 'failed',
            erpResponse: lastRawResponse,
            erpError: errMsg,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId));

        await recordSyncLog({
          module: 'pedidos',
          direction: 'push',
          status: 'error',
          recordsProcessed: 0,
          message: `Falha no envio do pedido ${orderRow.orderNumber}: ${errMsg}`,
          details: {
            discoveredFormas: discovered,
            attempts: attemptLog.slice(0, 30),
            probe: {
              ...probeMeta,
              clienteStatus: clienteProbe.status,
              clienteExists: clienteProbe.ok && Boolean(clienteProbe.data),
              produtoStatus: produtoProbe ? produtoProbe.status : null,
              produtoExists: produtoProbe ? produtoProbe.ok && Boolean(produtoProbe.data) : null,
            },
          },
        });

        return {
          ok: false,
          erpSyncStatus: 'failed',
          vhsysOrderId: null,
          vhsysOrderNumber: null,
          status: orderRow.status,
          error: errMsg,
        };
      }

      vhsysOrderId = String(createdOrderObj['id_ped'] ?? createdOrderObj['id_pedido'] ?? createdOrderObj['id'] ?? '').trim();
      vhsysOrderNumber = String(createdOrderObj['id_pedido'] ?? createdOrderObj['numero_pedido'] ?? vhsysOrderId).trim();
      realStatus = mapVhsysOrderStatus(createdOrderObj['status_pedido'] ?? 'Em Aberto');

      if (!vhsysOrderId) {
        const errMsg = 'VHSYS respondeu sucesso, mas não retornou o identificador do pedido (id_ped).';
        await db
          .update(orders)
          .set({
            erpSyncStatus: 'failed',
            erpResponse: lastRawResponse ?? { data: createdOrderObj },
            erpError: errMsg,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, orderId));

        await recordSyncLog({
          module: 'pedidos',
          direction: 'push',
          status: 'error',
          recordsProcessed: 0,
          message: `Falha no envio do pedido ${orderRow.orderNumber}: ${errMsg}`,
          details: {
            discoveredFormas: discovered,
            attempts: attemptLog.slice(0, 30),
            responseKeys: Object.keys(createdOrderObj).slice(0, 20),
          },
        });

        return {
          ok: false,
          erpSyncStatus: 'failed',
          vhsysOrderId: null,
          vhsysOrderNumber: null,
          status: orderRow.status,
          error: errMsg,
        };
      }

      // Persist vhsysOrderId immediately so retries never duplicate the order header in VHSYS
      await db
        .update(orders)
        .set({
          vhsysOrderId,
          vhsysOrderNumber: vhsysOrderNumber || vhsysOrderId,
          status: realStatus,
          erpResponse: lastRawResponse ?? { data: createdOrderObj },
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));
    }

    // Step 2: Guarantee order items are persisted in VHSYS (/pedidos/{id_ped}/produtos)
    const itemsSync = await ensureVhsysOrderItemsSynced(vhsysOrderId, items, {
      vhsysOrderNumber: vhsysOrderNumber || null,
      vhsysCustomerId,
      customerName: customer.legalName,
      subtotal: orderRow.subtotal || orderRow.total,
      total: orderRow.total,
    });
    if (!itemsSync.ok) {
      const errMsg = itemsSync.error || 'Pedido criado no VHSYS, mas houve falha ao incluir os itens.';
      await db
        .update(orders)
        .set({
          erpSyncStatus: 'failed',
          erpError: errMsg,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));

      const logDetails: Record<string, unknown> = {};
      if (itemsSync.attempts) logDetails['itemAttempts'] = itemsSync.attempts;
      if (itemsSync.probe) logDetails['itemProbe'] = itemsSync.probe;

      await recordSyncLog({
        module: 'pedidos',
        direction: 'push',
        status: 'error',
        recordsProcessed: 0,
        message: `Pedido ${orderRow.orderNumber} (#${vhsysOrderNumber || vhsysOrderId}) parcial: ${errMsg}`,
        details: Object.keys(logDetails).length > 0 ? logDetails : undefined,
      });

      return {
        ok: false,
        erpSyncStatus: 'failed',
        vhsysOrderId,
        vhsysOrderNumber: vhsysOrderNumber || vhsysOrderId,
        status: realStatus,
        error: errMsg,
      };
    }

    // Step 2.5: Ensure VHSYS order totals match items if VHSYS left header total at 0
    if (totalNum > 0) {
      const checkOrderRes = await vhsysRequest<unknown>(
        'GET',
        `/pedidos/${encodeURIComponent(vhsysOrderId)}`
      );
      const currentOrderObj = checkOrderRes.ok ? unwrapVhsysEntity(checkOrderRes.data) : null;
      const currentTotal = currentOrderObj
        ? parseFloat(String(currentOrderObj['valor_total_nota'] ?? '0'))
        : NaN;
      if (Number.isFinite(currentTotal) && currentTotal <= 0) {
        const subtotalStr = parseFloat(orderRow.subtotal || orderRow.total).toFixed(2);
        const totalStr = totalNum.toFixed(2);
        await vhsysRequest('PUT', `/pedidos/${encodeURIComponent(vhsysOrderId)}`, {
          body: {
            id_cliente: Number(vhsysCustomerId) || vhsysCustomerId,
            nome_cliente: customer.legalName,
            status_pedido: 'Em Aberto',
            valor_total_produtos: subtotalStr,
            desconto_pedido: '0.00',
            frete_pedido: '0.00',
            valor_total_nota: totalStr,
          },
        });
      }
    }

    // Step 3: Guarantee installments are registered in VHSYS (/pedidos/{id_ped}/parcelas)
    const parcelasSync = await ensureVhsysOrderInstallmentsSynced(vhsysOrderId, parcelas, formaCandidates);
    if (!parcelasSync.ok && parcelasSync.warning) {
      await recordSyncLog({
        module: 'pedidos',
        direction: 'push',
        status: 'warning',
        recordsProcessed: 0,
        message: `Pedido ${orderRow.orderNumber} (#${vhsysOrderNumber || vhsysOrderId}): ${parcelasSync.warning}`,
      });
    }

    await db
      .update(orders)
      .set({
        vhsysOrderId,
        vhsysOrderNumber: vhsysOrderNumber || vhsysOrderId,
        status: realStatus,
        erpSyncStatus: 'synced',
        erpResponse: lastRawResponse,
        erpError: null,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    await recordSyncLog({
      module: 'pedidos',
      direction: 'push',
      status: 'success',
      recordsProcessed: 1,
      message: `Pedido ${orderRow.orderNumber} registrado no VHSYS (#${vhsysOrderNumber || vhsysOrderId}) com ${itemsSync.syncedCount} item(ns) e ${parcelasSync.syncedCount} parcela(s).`,
    });

    return {
      ok: true,
      erpSyncStatus: 'synced',
      vhsysOrderId,
      vhsysOrderNumber: vhsysOrderNumber || vhsysOrderId,
      status: realStatus,
    };
  } finally {
    inFlightOrderPushes.delete(orderId);
  }
}

export async function syncPendingOrdersToVhsys(): Promise<{
  total: number;
  synced: number;
  failed: number;
  results: Array<{ orderId: number; orderNumber: string; ok: boolean; vhsysOrderNumber: string | null; error?: string }>;
}> {
  const pendingRows = await db
    .select({ id: orders.id, orderNumber: orders.orderNumber })
    .from(orders)
    .where(ne(orders.erpSyncStatus, 'synced'));

  const results: Array<{
    orderId: number;
    orderNumber: string;
    ok: boolean;
    vhsysOrderNumber: string | null;
    error?: string;
  }> = [];
  let synced = 0;
  let failed = 0;

  for (const row of pendingRows) {
    const res = await pushOrderToVhsys(row.id);
    results.push({
      orderId: row.id,
      orderNumber: row.orderNumber,
      ok: res.ok,
      vhsysOrderNumber: res.vhsysOrderNumber,
      ...(res.error ? { error: res.error } : {}),
    });
    if (res.ok) synced++;
    else failed++;
  }

  return {
    total: pendingRows.length,
    synced,
    failed,
    results,
  };
}

export async function refreshOrderStatusFromVhsys(orderId: number): Promise<{
  ok: boolean;
  status: string;
  message: string;
}> {
  const orderRow = await db.query.orders.findFirst({ where: eq(orders.id, orderId) });
  if (!orderRow) {
    return { ok: false, status: 'Pedido recebido', message: 'Pedido não encontrado.' };
  }
  if (!orderRow.vhsysOrderId) {
    return {
      ok: false,
      status: orderRow.status,
      message: 'Pedido ainda não possui ID sincronizado no ERP VHSYS.',
    };
  }

  const res = await vhsysRequest<unknown>('GET', `/pedidos/${encodeURIComponent(orderRow.vhsysOrderId)}`);
  const orderObj = res.ok ? unwrapVhsysEntity(res.data) : null;
  if (!res.ok || !orderObj) {
    return {
      ok: false,
      status: orderRow.status,
      message: res.error || 'Não foi possível consultar o status real no VHSYS.',
    };
  }

  const realStatus = mapVhsysOrderStatus(orderObj['status_pedido']);
  await db
    .update(orders)
    .set({
      status: realStatus,
      erpResponse: (res.raw as Record<string, unknown>) ?? orderRow.erpResponse,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, orderId));

  return {
    ok: true,
    status: realStatus,
    message: `Status sincronizado com o VHSYS: ${realStatus}.`,
  };
}
