import {
  boolean,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// Firebase Auth users table (atomic upsert on uid)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('customer'), // 'admin' | 'customer'
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Supplier company info & commercial/ERP settings (singleton row id = 1)
export const supplierSettings = pgTable('supplier_settings', {
  id: serial('id').primaryKey(),
  companyName: text('company_name').notNull().default('Vértice Distribuidora B2B'),
  legalName: text('legal_name').notNull().default('Vértice Comércio e Distribuição Industrial Ltda'),
  cnpj: text('cnpj').notNull().default('12.345.678/0001-95'),
  logoUrl: text('logo_url'),
  phone: text('phone').notNull().default('(11) 3542-8900'),
  whatsapp: text('whatsapp').notNull().default('5511987654321'),
  email: text('email').notNull().default('comercial@verticeb2b.com.br'),
  address: text('address').notNull().default('Av. das Nações Industriais, 1450 - Galpão 4, Barueri - SP'),
  website: text('website').notNull().default('https://verticeb2b.com.br'),
  aboutText: text('about_text')
    .notNull()
    .default(
      'Fornecedor atacadista B2B especializado em suprimentos industriais, embalagens, EPIs e iluminação técnica, com faturamento integrado em tempo real ao ERP VHSYS.'
    ),
  socialLinks: jsonb('social_links')
    .$type<{ instagram?: string; linkedin?: string; facebook?: string }>()
    .notNull()
    .default({}),
  defaultPriceTableId: text('default_price_table_id').notNull().default('padrao'),
  autoApproveCustomers: boolean('auto_approve_customers').notNull().default(false),
  priceVisibility: text('price_visibility').notNull().default('public'), // 'public' | 'authenticated' | 'approved_only'
  minOrderQty: integer('min_order_qty').notNull().default(1),
  showStock: boolean('show_stock').notNull().default(true),
  syncFrequencyMinutes: integer('sync_frequency_minutes').notNull().default(30),
  lastSyncAt: timestamp('last_sync_at'),
  vhsysStatus: text('vhsys_status').notNull().default('awaiting_credentials'), // 'connected' | 'awaiting_credentials' | 'error'
  privacyPolicyText: text('privacy_policy_text')
    .notNull()
    .default(
      'Em conformidade com a Lei Geral de Proteção de Dados (LGPD - Lei nº 13.709/2018), os dados cadastrais empresariais (CNPJ, Razão Social, contato comercial e endereço de entrega) são tratados exclusivamente para validação cadastral, emissão de pedidos de venda e integração com o ERP VHSYS. Você pode solicitar atualização ou exclusão de seus dados a qualquer momento pela Área do Cliente, observadas as obrigações fiscais legais.'
    ),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Uploaded media assets (logos & banners) stored safely in PostgreSQL
export const mediaAssets = pgTable('media_assets', {
  id: text('id').primaryKey(),
  mimeType: text('mime_type').notNull(),
  dataBase64: text('data_base64').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Promotional banners managed by Admin
export const banners = pgTable('banners', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  imageUrl: text('image_url').notNull(),
  linkType: text('link_type').notNull().default('category'), // 'category' | 'product' | 'external' | 'none'
  linkTarget: text('link_target').notNull().default(''),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Product categories (synced with VHSYS /categorias)
export const categories = pgTable('categories', {
  id: serial('id').primaryKey(),
  vhsysId: text('vhsys_id').unique(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  active: boolean('active').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

// Commercial price tables (linked to VHSYS price lists / customer tiers)
export const priceTables = pgTable('price_tables', {
  id: text('id').primaryKey(),
  vhsysId: text('vhsys_id'),
  name: text('name').notNull(),
  discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }).notNull().default('0.00'),
  active: boolean('active').notNull().default(true),
  source: text('source').notNull().default('local'), // 'vhsys' | 'local'
});

// Products synced from VHSYS /produtos
export const products = pgTable('products', {
  id: serial('id').primaryKey(),
  vhsysId: text('vhsys_id').unique(),
  sku: text('sku').notNull(),
  reference: text('reference').notNull().default(''),
  name: text('name').notNull(),
  shortDescription: text('short_description').notNull().default(''),
  fullDescription: text('full_description').notNull().default(''),
  categoryId: integer('category_id').references(() => categories.id, { onDelete: 'set null' }),
  basePrice: numeric('base_price', { precision: 12, scale: 2 }).notNull(),
  tablePrices: jsonb('table_prices').$type<Record<string, number>>().notNull().default({}),
  unit: text('unit').notNull().default('UN'),
  packInfo: text('pack_info').notNull().default('Unidade'),
  stockQty: integer('stock_qty'),
  hasReliableStock: boolean('has_reliable_stock').notNull().default(false),
  imageUrl: text('image_url'),
  galleryUrls: jsonb('gallery_urls').$type<string[]>().notNull().default([]),
  active: boolean('active').notNull().default(true),
  minQty: integer('min_qty').notNull().default(1),
  syncedAt: timestamp('synced_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// Payment conditions synced from VHSYS
export const paymentConditions = pgTable('payment_conditions', {
  id: text('id').primaryKey(),
  vhsysId: text('vhsys_id'),
  name: text('name').notNull(),
  type: text('type').notNull().default('avista'), // 'avista' | 'aprazo' | 'parcelado'
  installments: integer('installments').notNull().default(1),
  daysInterval: integer('days_interval').notNull().default(0),
  firstDueDays: integer('first_due_days').notNull().default(0),
  active: boolean('active').notNull().default(true),
  source: text('source').notNull().default('erp_default'), // 'vhsys' | 'erp_default'
});

// B2B Customers (linked to VHSYS /clientes by vhsysId and CNPJ)
export const customers = pgTable('customers', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  vhsysId: text('vhsys_id'),
  cnpj: text('cnpj').notNull().unique(),
  legalName: text('legal_name').notNull(),
  tradeName: text('trade_name').notNull(),
  email: text('email').notNull().unique(),
  phone: text('phone').notNull(),
  contactName: text('contact_name').notNull().default(''),
  cep: text('cep').notNull().default(''),
  street: text('street').notNull().default(''),
  number: text('number').notNull().default(''),
  complement: text('complement').notNull().default(''),
  neighborhood: text('neighborhood').notNull().default(''),
  city: text('city').notNull().default(''),
  state: text('state').notNull().default(''),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'blocked'
  priceTableId: text('price_table_id')
    .references(() => priceTables.id, { onDelete: 'set null' })
    .default('padrao'),
  allowedPaymentConditionIds: jsonb('allowed_payment_condition_ids').$type<string[] | null>().default(null),
  lgpdConsentAt: timestamp('lgpd_consent_at').defaultNow().notNull(),
  lgpdDeletionRequestedAt: timestamp('lgpd_deletion_requested_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// B2B Sales Orders synced with VHSYS /pedidos
export const orders = pgTable('orders', {
  id: serial('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  orderNumber: text('order_number').notNull().unique(),
  vhsysOrderId: text('vhsys_order_id'),
  vhsysOrderNumber: text('vhsys_order_number'),
  customerId: integer('customer_id')
    .references(() => customers.id, { onDelete: 'restrict' })
    .notNull(),
  paymentConditionId: text('payment_condition_id').references(() => paymentConditions.id, {
    onDelete: 'set null',
  }),
  paymentConditionName: text('payment_condition_name').notNull(),
  installments: integer('installments').notNull().default(1),
  subtotal: numeric('subtotal', { precision: 12, scale: 2 }).notNull(),
  total: numeric('total', { precision: 12, scale: 2 }).notNull(),
  notes: text('notes').notNull().default(''),
  status: text('status').notNull().default('Pedido recebido'),
  erpSyncStatus: text('erp_sync_status').notNull().default('pending_erp'), // 'synced' | 'pending_erp' | 'failed'
  erpResponse: jsonb('erp_response').$type<Record<string, unknown> | null>().default(null),
  erpError: text('erp_error'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const orderItems = pgTable('order_items', {
  id: serial('id').primaryKey(),
  orderId: integer('order_id')
    .references(() => orders.id, { onDelete: 'cascade' })
    .notNull(),
  productId: integer('product_id').references(() => products.id, { onDelete: 'set null' }),
  vhsysProductId: text('vhsys_product_id'),
  sku: text('sku').notNull(),
  productName: text('product_name').notNull(),
  unit: text('unit').notNull().default('UN'),
  quantity: integer('quantity').notNull(),
  unitPrice: numeric('unit_price', { precision: 12, scale: 2 }).notNull(),
  subtotal: numeric('subtotal', { precision: 12, scale: 2 }).notNull(),
});

// VHSYS synchronization logs
export const syncLogs = pgTable('sync_logs', {
  id: serial('id').primaryKey(),
  module: text('module').notNull(), // 'produtos' | 'categorias' | 'clientes' | 'pedidos' | 'condicoes' | 'geral'
  direction: text('direction').notNull().default('pull'), // 'pull' | 'push'
  status: text('status').notNull(), // 'success' | 'warning' | 'error'
  recordsProcessed: integer('records_processed').notNull().default(0),
  message: text('message').notNull(),
  details: jsonb('details').$type<Record<string, unknown> | null>().default(null),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Administrative & LGPD audit trail
export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  actorEmail: text('actor_email').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull().default(''),
  details: jsonb('details').$type<Record<string, unknown> | null>().default(null),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Password recovery requests
export const passwordResets = pgTable('password_resets', {
  id: serial('id').primaryKey(),
  customerId: integer('customer_id')
    .references(() => customers.id, { onDelete: 'cascade' })
    .notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});
