export interface SupplierSettings {
  id: number;
  companyName: string;
  legalName: string;
  cnpj: string;
  logoUrl: string | null;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  website: string;
  aboutText: string;
  socialLinks: {
    instagram?: string;
    linkedin?: string;
    facebook?: string;
  };
  defaultPriceTableId: string;
  autoApproveCustomers: boolean;
  priceVisibility: 'public' | 'authenticated' | 'approved_only';
  minOrderQty: number;
  showStock: boolean;
  syncFrequencyMinutes: number;
  lastSyncAt: string | null;
  vhsysStatus: 'connected' | 'awaiting_credentials' | 'error';
  privacyPolicyText: string;
}

export interface Banner {
  id: number;
  title: string;
  description: string;
  imageUrl: string;
  linkType: 'category' | 'product' | 'external' | 'none';
  linkTarget: string;
  active: boolean;
  sortOrder: number;
}

export interface Category {
  id: number;
  vhsysId: string | null;
  name: string;
  slug: string;
  active: boolean;
  sortOrder: number;
}

export interface PriceTable {
  id: string;
  vhsysId: string | null;
  name: string;
  discountPercent: string;
  active: boolean;
  source: string;
}

export interface PaymentCondition {
  id: string;
  vhsysId: string | null;
  name: string;
  type: 'avista' | 'aprazo' | 'parcelado';
  installments: number;
  daysInterval: number;
  firstDueDays: number;
  active: boolean;
  source: string;
}

export interface CatalogProduct {
  id: number;
  vhsysId: string | null;
  sku: string;
  reference: string;
  name: string;
  shortDescription: string;
  fullDescription: string;
  categoryId: number | null;
  categoryName: string | null;
  unitPrice: number | null; // null when hidden by priceVisibility policy
  priceTableName: string | null;
  unit: string;
  packInfo: string;
  stockQty: number | null;
  hasReliableStock: boolean;
  imageUrl: string | null;
  galleryUrls: string[];
  active: boolean;
  minQty: number;
}

export interface CustomerProfile {
  id: number;
  vhsysId: string | null;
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
  status: 'pending' | 'approved' | 'blocked';
  priceTableId: string | null;
  priceTableName?: string | null;
  allowedPaymentConditionIds: string[] | null;
  lgpdConsentAt: string;
  lgpdDeletionRequestedAt: string | null;
  createdAt: string;
}

export interface CartItem {
  product: CatalogProduct;
  quantity: number;
}

export interface OrderItemDTO {
  id: number;
  productId: number | null;
  vhsysProductId: string | null;
  sku: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: string;
  subtotal: string;
}

export interface OrderDTO {
  id: number;
  orderNumber: string;
  vhsysOrderId: string | null;
  vhsysOrderNumber: string | null;
  customerId: number;
  customerName?: string;
  customerCnpj?: string;
  paymentConditionId: string | null;
  paymentConditionName: string;
  installments: number;
  subtotal: string;
  total: string;
  notes: string;
  status: string;
  erpSyncStatus: 'synced' | 'pending_erp' | 'failed';
  erpResponse?: Record<string, unknown> | null;
  erpError: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDTO[];
}

export interface SyncLogDTO {
  id: number;
  module: string;
  direction: string;
  status: 'success' | 'warning' | 'error';
  recordsProcessed: number;
  message: string;
  createdAt: string;
}

export interface AuditLogDTO {
  id: number;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface BootstrapPayload {
  supplier: SupplierSettings;
  banners: Banner[];
  categories: Category[];
  priceTables: PriceTable[];
  paymentConditions: PaymentCondition[];
  actor: {
    authenticated: boolean;
    role: 'admin' | 'customer' | null;
    email: string | null;
    customer: CustomerProfile | null;
  };
  vhsysConfigured: boolean;
}
