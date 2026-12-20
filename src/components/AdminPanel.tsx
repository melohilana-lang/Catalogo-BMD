import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  LayoutDashboard,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShoppingBag,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/apiClient.ts';
import { signInWithGoogle } from '../lib/firebase.ts';
import { formatBRL } from '../lib/validators.ts';
import type {
  AuditLogDTO,
  Banner,
  Category,
  CustomerProfile,
  OrderDTO,
  PaymentCondition,
  PriceTable,
  SupplierSettings,
  SyncLogDTO,
} from '../types.ts';
import { SafeImage } from './SafeImage.tsx';

interface AdminPanelProps {
  isAdmin: boolean;
  actorEmail: string | null;
  categories: Category[];
  onBackToCatalog: () => void;
  onRefreshBootstrap: () => Promise<void>;
  onLogout: () => void;
}

type AdminSection = 'dashboard' | 'company' | 'banners' | 'customers' | 'orders' | 'commercial';

interface DashboardData {
  kpis: {
    totalCustomers: number;
    newCustomers7d: number;
    pendingCustomers: number;
    totalOrders: number;
    pendingOrders: number;
    approvedOrders: number;
    totalOrderValue: number;
    lastSyncAt: string | null;
    vhsysStatus: string;
    vhsysConfigured: boolean;
  };
  syncLogs: SyncLogDTO[];
  auditLogs: AuditLogDTO[];
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  isAdmin,
  actorEmail,
  categories,
  onBackToCatalog,
  onRefreshBootstrap,
  onLogout,
}) => {
  const [section, setSection] = useState<AdminSection>('dashboard');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Admin datasets
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [settings, setSettings] = useState<SupplierSettings | null>(null);
  const [priceTables, setPriceTables] = useState<PriceTable[]>([]);
  const [paymentConditions, setPaymentConditions] = useState<PaymentCondition[]>([]);
  const [banners, setBanners] = useState<Banner[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [orders, setOrders] = useState<OrderDTO[]>([]);

  // Filters
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerStatusFilter, setCustomerStatusFilter] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);

  // Banner editor state
  const [editingBannerId, setEditingBannerId] = useState<number | null>(null);
  const [bannerTitle, setBannerTitle] = useState('');
  const [bannerDesc, setBannerDesc] = useState('');
  const [bannerImage, setBannerImage] = useState('');
  const [bannerLinkType, setBannerLinkType] = useState<'category' | 'product' | 'external' | 'none'>('category');
  const [bannerLinkTarget, setBannerLinkTarget] = useState('');
  const [bannerSortOrder, setBannerSortOrder] = useState(1);
  const [bannerActive, setBannerActive] = useState(true);

  // New price table state
  const [newTableName, setNewTableName] = useState('');
  const [newTableDiscount, setNewTableDiscount] = useState('5');
  const [syncRunning, setSyncRunning] = useState(false);

  const loadSectionData = async (target: AdminSection) => {
    setLoading(true);
    setError(null);
    try {
      if (target === 'dashboard') {
        const data = await apiRequest<DashboardData>('/api/admin/dashboard');
        setDashboard(data);
      } else if (target === 'company' || target === 'commercial') {
        const data = await apiRequest<{
          supplier: SupplierSettings;
          priceTables: PriceTable[];
          paymentConditions: PaymentCondition[];
        }>('/api/admin/settings');
        setSettings(data.supplier);
        setPriceTables(data.priceTables);
        setPaymentConditions(data.paymentConditions);
      } else if (target === 'banners') {
        const data = await apiRequest<{ banners: Banner[] }>('/api/admin/banners');
        setBanners(data.banners);
      } else if (target === 'customers') {
        const [custRes, setRes] = await Promise.all([
          apiRequest<{ customers: CustomerProfile[] }>(
            `/api/admin/customers?q=${encodeURIComponent(customerSearch)}&status=${encodeURIComponent(customerStatusFilter)}`
          ),
          apiRequest<{ priceTables: PriceTable[]; paymentConditions: PaymentCondition[] }>('/api/admin/settings'),
        ]);
        setCustomers(custRes.customers);
        setPriceTables(setRes.priceTables);
        setPaymentConditions(setRes.paymentConditions);
      } else if (target === 'orders') {
        const data = await apiRequest<{ orders: OrderDTO[] }>(
          `/api/admin/orders?q=${encodeURIComponent(orderSearch)}`
        );
        setOrders(data.orders);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar dados do painel.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      loadSectionData(section);
    }
  }, [isAdmin, section]);

  const handleGoogleAdminLogin = async () => {
    setAuthError(null);
    setAuthLoading(true);
    try {
      setSessionToken(null);
      await signInWithGoogle();
      await onRefreshBootstrap();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Falha na autenticação Google.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleImageFileUpload = async (file: File, onUploaded: (url: string) => void) => {
    setError(null);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Envie apenas imagens PNG, JPG ou WEBP.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('A imagem deve ter no máximo 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const res = await apiRequest<{ url: string }>('/api/admin/media', {
          method: 'POST',
          body: JSON.stringify({ dataUrl: String(reader.result) }),
        });
        onUploaded(res.url);
        setNotice('Imagem enviada com sucesso.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro no upload da imagem.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ supplier: SupplierSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(res.supplier);
      await onRefreshBootstrap();
      setNotice('Configurações salvas e aplicadas ao catálogo.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    }
  };

  const resetBannerForm = () => {
    setEditingBannerId(null);
    setBannerTitle('');
    setBannerDesc('');
    setBannerImage('');
    setBannerLinkType('category');
    setBannerLinkTarget('');
    setBannerSortOrder(banners.length + 1);
    setBannerActive(true);
  };

  const handleSaveBanner = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const payload = {
        title: bannerTitle,
        description: bannerDesc,
        imageUrl: bannerImage,
        linkType: bannerLinkType,
        linkTarget: bannerLinkTarget,
        sortOrder: bannerSortOrder,
        active: bannerActive,
      };
      if (editingBannerId) {
        await apiRequest(`/api/admin/banners/${editingBannerId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setNotice('Banner atualizado com sucesso.');
      } else {
        await apiRequest('/api/admin/banners', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setNotice('Banner criado com sucesso.');
      }
      resetBannerForm();
      await loadSectionData('banners');
      await onRefreshBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar banner.');
    }
  };

  const handleDeleteBanner = async (id: number) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/banners/${id}`, { method: 'DELETE' });
      await loadSectionData('banners');
      await onRefreshBootstrap();
      setNotice('Banner removido.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir banner.');
    }
  };

  const handleToggleBanner = async (banner: Banner) => {
    try {
      await apiRequest(`/api/admin/banners/${banner.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !banner.active }),
      });
      await loadSectionData('banners');
      await onRefreshBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar banner.');
    }
  };

  const handleUpdateCustomer = async (
    id: number,
    patch: Partial<{ status: string; priceTableId: string }>
  ) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/admin/customers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setNotice('Cadastro do cliente atualizado.');
      await loadSectionData('customers');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar cliente.');
    }
  };

  const handleSyncCustomerVhsys = async (id: number) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/customers/${id}/sync-vhsys`, {
        method: 'POST',
      });
      setNotice(res.message);
      await loadSectionData('customers');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na sincronização com VHSYS.');
    }
  };

  const handleReprocessOrder = async (orderId: number) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; error?: string; vhsysOrderNumber?: string }>(
        `/api/admin/orders/${orderId}/reprocess`,
        { method: 'POST' }
      );
      if (res.ok) {
        setNotice(`Pedido transmitido ao VHSYS (${res.vhsysOrderNumber || 'OK'}).`);
      } else {
        setError(res.error || 'Não foi possível transmitir o pedido ao VHSYS.');
      }
      await loadSectionData('orders');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao reprocessar pedido.');
    }
  };

  const handleSyncPendingOrders = async () => {
    setSyncRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        total: number;
        synced: number;
        failed: number;
        results: Array<{ orderNumber: string; ok: boolean; error?: string }>;
      }>('/api/admin/orders/sync-pending', { method: 'POST' });
      if (res.total === 0) {
        setNotice('Todos os pedidos já estão sincronizados com o ERP VHSYS.');
      } else if (res.failed === 0) {
        setNotice(`${res.synced} pedido(s) sincronizado(s) com sucesso no ERP VHSYS.`);
      } else {
        const firstErr = res.results.find((r) => !r.ok)?.error;
        setError(
          `${res.synced} sincronizado(s), ${res.failed} com falha.${firstErr ? ` Detalhe: ${firstErr}` : ''}`
        );
      }
      await loadSectionData('orders');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao sincronizar pedidos pendentes.');
    } finally {
      setSyncRunning(false);
    }
  };

  const handleSyncOrderStatus = async (orderId: number) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/orders/${orderId}/sync-status`, {
        method: 'POST',
      });
      setNotice(res.message);
      await loadSectionData('orders');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status no VHSYS.');
    }
  };

  const handleTestVhsys = async () => {
    setSyncRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ connected: boolean; message: string }>('/api/admin/sync/test', {
        method: 'POST',
      });
      if (res.connected) setNotice(res.message);
      else setError(res.message);
      await loadSectionData('dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao testar conexão VHSYS.');
    } finally {
      setSyncRunning(false);
    }
  };

  const handleRunSync = async () => {
    setSyncRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/admin/sync/run', {
        method: 'POST',
      });
      if (res.ok) setNotice(res.message);
      else setError(res.message);
      await loadSectionData('dashboard');
      await onRefreshBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na sincronização manual.');
    } finally {
      setSyncRunning(false);
    }
  };

  const handleSyncImages = async () => {
    setSyncRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/admin/sync/images', {
        method: 'POST',
      });
      if (res.ok) setNotice(res.message);
      else setError(res.message);
      await loadSectionData('dashboard');
      await onRefreshBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao sincronizar imagens do ERP.');
    } finally {
      setSyncRunning(false);
    }
  };

  const handleCreatePriceTable = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/admin/price-tables', {
        method: 'POST',
        body: JSON.stringify({ name: newTableName, discountPercent: Number(newTableDiscount) || 0 }),
      });
      setNewTableName('');
      setNewTableDiscount('5');
      setNotice('Tabela de preços criada.');
      await loadSectionData('commercial');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar tabela.');
    }
  };

  const handleTogglePaymentCondition = async (cond: PaymentCondition) => {
    try {
      await apiRequest(`/api/admin/payment-conditions/${cond.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !cond.active }),
      });
      await loadSectionData('commercial');
      await onRefreshBootstrap();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar condição de pagamento.');
    }
  };

  // Protected Login Gate when not authenticated as Admin
  if (!isAdmin) {
    return (
      <div className="min-h-screen bg-[#F4F6F8] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
          <div className="bg-[#102A43] px-6 py-5 text-white flex items-center justify-between">
            <div>
              <h1 className="text-lg font-bold">Painel Administrativo</h1>
              <p className="text-xs text-slate-300 mt-0.5">Gestão do catálogo B2B e integração VHSYS</p>
            </div>
            <Lock className="w-5 h-5 text-[#F59E0B]" />
          </div>

          <div className="p-6 space-y-5">
            {authError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
                {authError}
              </div>
            )}

            <p className="text-sm text-slate-600 leading-relaxed">
              Acesse com sua conta Google administradora autorizada para gerenciar banners, empresa, clientes, pedidos e sincronização com o ERP VHSYS.
            </p>

            <button
              type="button"
              onClick={handleGoogleAdminLogin}
              disabled={authLoading}
              className="w-full min-h-[48px] rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] transition-colors cursor-pointer"
            >
              {authLoading ? 'Autenticando...' : 'Entrar com Google (Administrador)'}
            </button>

            <button
              type="button"
              onClick={onBackToCatalog}
              className="w-full min-h-[40px] text-xs font-medium text-slate-600 hover:text-[#102A43] inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Voltar ao catálogo público</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AdminSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'company', label: 'Empresa', icon: Building2 },
    { id: 'banners', label: 'Banners', icon: ImageIcon },
    { id: 'customers', label: 'Clientes', icon: Users },
    { id: 'orders', label: 'Pedidos', icon: ShoppingBag },
    { id: 'commercial', label: 'Comercial & VHSYS', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#F4F6F8] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="lg:w-64 bg-[#102A43] text-white shrink-0 flex flex-col">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight truncate">Painel Administrativo</div>
            <div className="text-[11px] text-slate-300 truncate">{actorEmail || 'Administrador'}</div>
          </div>
          <button
            type="button"
            onClick={onBackToCatalog}
            className="min-h-[36px] px-2.5 rounded-lg bg-white/10 text-xs font-medium hover:bg-white/20 whitespace-nowrap cursor-pointer"
          >
            Catálogo
          </button>
        </div>

        <nav className="p-2.5 flex lg:flex-col gap-1 overflow-x-auto no-scrollbar flex-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setNotice(null);
                  setError(null);
                }}
                className={`min-h-[44px] px-3.5 rounded-xl text-sm font-medium inline-flex items-center gap-2.5 whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#F59E0B] text-[#102A43] font-bold'
                    : 'text-slate-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block p-3 border-t border-white/10">
          <button
            type="button"
            onClick={onLogout}
            className="w-full min-h-[42px] px-3.5 rounded-xl text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white inline-flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Encerrar sessão admin</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-6xl">
        {notice && (
          <div className="mb-5 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div className="mb-5 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        )}

        {/* 1. DASHBOARD */}
        {section === 'dashboard' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold text-[#102A43]">Visão Geral & ERP VHSYS</h1>
                <p className="text-sm text-slate-600">
                  Indicadores comerciais e situação da integração oficial v2.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleTestVhsys}
                  disabled={syncRunning}
                  className="min-h-[44px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-[#102A43] hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Testar conexão ERP
                </button>
                <button
                  type="button"
                  onClick={handleSyncImages}
                  disabled={syncRunning}
                  className="min-h-[44px] px-4 rounded-xl border border-[#102A43]/25 bg-white text-sm font-semibold text-[#102A43] hover:bg-slate-50 inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <ImageIcon className="w-4 h-4" />
                  <span>Sincronizar Imagens</span>
                </button>
                <button
                  type="button"
                  onClick={handleRunSync}
                  disabled={syncRunning}
                  className="min-h-[44px] px-4 rounded-xl bg-[#F59E0B] text-[#102A43] text-sm font-bold hover:bg-[#D97706] inline-flex items-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className={`w-4 h-4 ${syncRunning ? 'animate-spin' : ''}`} />
                  <span>{syncRunning ? 'Sincronizando...' : 'Sincronizar VHSYS'}</span>
                </button>
              </div>
            </div>

            {dashboard && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  {[
                    {
                      label: 'Clientes Cadastrados',
                      value: String(dashboard.kpis.totalCustomers),
                      sub: `+${dashboard.kpis.newCustomers7d} nos últimos 7 dias · ${dashboard.kpis.pendingCustomers} pendentes`,
                    },
                    {
                      label: 'Pedidos Recebidos',
                      value: String(dashboard.kpis.totalOrders),
                      sub: `${dashboard.kpis.pendingOrders} pendentes · ${dashboard.kpis.approvedOrders} aprovados`,
                    },
                    {
                      label: 'Volume Total de Pedidos',
                      value: formatBRL(dashboard.kpis.totalOrderValue),
                      sub: 'Soma consolidada no banco',
                    },
                    {
                      label: 'Conexão ERP VHSYS',
                      value:
                        dashboard.kpis.vhsysStatus === 'connected'
                          ? 'Conectado'
                          : dashboard.kpis.vhsysConfigured
                            ? 'Falha'
                            : 'Aguardando chaves',
                      sub: dashboard.kpis.lastSyncAt
                        ? `Última sync: ${new Date(dashboard.kpis.lastSyncAt).toLocaleString('pt-BR')}`
                        : 'Configure VHSYS_ACCESS_TOKEN nos Secrets',
                    },
                  ].map((kpi) => (
                    <div key={kpi.label} className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5">
                      <div className="text-xs font-medium text-slate-500">{kpi.label}</div>
                      <div className="mt-2 text-2xl font-bold text-[#102A43] font-mono-num">
                        {kpi.value}
                      </div>
                      <div className="mt-1.5 text-xs text-slate-500">{kpi.sub}</div>
                    </div>
                  ))}
                </div>

                {/* Sync Logs */}
                <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-base font-bold text-[#102A43]">Logs de Sincronização VHSYS</h2>
                    <span className="text-xs text-slate-500 font-mono-num">Últimos {dashboard.syncLogs.length} eventos</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#F4F6F8] text-xs text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-4 font-semibold">Data / Hora</th>
                          <th className="py-2.5 px-4 font-semibold">Módulo</th>
                          <th className="py-2.5 px-4 font-semibold">Status</th>
                          <th className="py-2.5 px-4 font-semibold text-right">Registros</th>
                          <th className="py-2.5 px-4 font-semibold">Mensagem</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {dashboard.syncLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-[#F4F6F8]/50">
                            <td className="py-3 px-4 font-mono-num text-xs text-slate-500 whitespace-nowrap">
                              {new Date(log.createdAt).toLocaleString('pt-BR')}
                            </td>
                            <td className="py-3 px-4 text-xs font-semibold text-[#102A43] capitalize">
                              {log.module}
                            </td>
                            <td className="py-3 px-4 text-xs font-semibold">
                              <span
                                className={
                                  log.status === 'success'
                                    ? 'text-emerald-700'
                                    : log.status === 'warning'
                                      ? 'text-amber-700'
                                      : 'text-red-700'
                                }
                              >
                                {log.status === 'success'
                                  ? 'Sucesso'
                                  : log.status === 'warning'
                                    ? 'Aviso'
                                    : 'Erro'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right font-mono-num text-xs">
                              {log.recordsProcessed}
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-600">{log.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 2. COMPANY PROFILE */}
        {section === 'company' && settings && (
          <form onSubmit={handleSaveSettings} className="space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-[#102A43]">Empresa Fornecedora</h1>
              <p className="text-sm text-slate-600">
                Logomarca e dados institucionais exibidos no cabeçalho e rodapé do catálogo.
              </p>
            </div>

            <div className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 pb-5 border-b border-slate-200">
                <div className="w-20 h-20 rounded-2xl bg-[#102A43] flex items-center justify-center overflow-hidden shrink-0 border border-slate-200">
                  {settings.logoUrl ? (
                    <img src={settings.logoUrl} alt="Logo" className="w-full h-full object-contain p-2 bg-white" />
                  ) : (
                    <span className="text-2xl font-extrabold text-[#F59E0B]">
                      {settings.companyName.slice(0, 1)}
                    </span>
                  )}
                </div>
                <div className="space-y-2">
                  <div className="text-sm font-semibold text-[#102A43]">Logomarca da Empresa</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="min-h-[40px] px-4 rounded-xl bg-[#102A43] text-white text-xs font-semibold hover:bg-[#1a3a5c] inline-flex items-center gap-2 cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>Enviar imagem (PNG/JPG/WEBP)</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            handleImageFileUpload(file, (url) => setSettings({ ...settings, logoUrl: url }));
                          }
                        }}
                      />
                    </label>
                    {settings.logoUrl && (
                      <button
                        type="button"
                        onClick={() => setSettings({ ...settings, logoUrl: null })}
                        className="min-h-[40px] px-3 rounded-xl border border-slate-300 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        Remover logo
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Nome Comercial</label>
                  <input
                    type="text"
                    required
                    value={settings.companyName}
                    onChange={(e) => setSettings({ ...settings, companyName: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Razão Social</label>
                  <input
                    type="text"
                    value={settings.legalName}
                    onChange={(e) => setSettings({ ...settings, legalName: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">CNPJ</label>
                  <input
                    type="text"
                    value={settings.cnpj}
                    onChange={(e) => setSettings({ ...settings, cnpj: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">E-mail Comercial</label>
                  <input
                    type="email"
                    value={settings.email}
                    onChange={(e) => setSettings({ ...settings, email: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Telefone</label>
                  <input
                    type="text"
                    value={settings.phone}
                    onChange={(e) => setSettings({ ...settings, phone: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">WhatsApp (com DDI 55)</label>
                  <input
                    type="text"
                    value={settings.whatsapp}
                    onChange={(e) => setSettings({ ...settings, whatsapp: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Endereço Completo</label>
                  <input
                    type="text"
                    value={settings.address}
                    onChange={(e) => setSettings({ ...settings, address: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Site Oficial</label>
                  <input
                    type="url"
                    value={settings.website}
                    onChange={(e) => setSettings({ ...settings, website: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Instagram (URL)</label>
                  <input
                    type="url"
                    value={settings.socialLinks?.instagram ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        socialLinks: { ...settings.socialLinks, instagram: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">LinkedIn (URL)</label>
                  <input
                    type="url"
                    value={settings.socialLinks?.linkedin ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        socialLinks: { ...settings.socialLinks, linkedin: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Facebook (URL)</label>
                  <input
                    type="url"
                    value={settings.socialLinks?.facebook ?? ''}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        socialLinks: { ...settings.socialLinks, facebook: e.target.value },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Texto Institucional</label>
                  <textarea
                    rows={3}
                    value={settings.aboutText}
                    onChange={(e) => setSettings({ ...settings, aboutText: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="min-h-[46px] px-6 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] cursor-pointer"
                >
                  Salvar dados da empresa
                </button>
              </div>
            </div>
          </form>
        )}

        {/* 3. BANNERS MANAGER */}
        {section === 'banners' && (
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-[#102A43]">Gerenciamento de Banners</h1>
              <p className="text-sm text-slate-600">
                Cadastre, ordene e direcione os banners clicáveis exibidos no carrossel principal.
              </p>
            </div>

            <form onSubmit={handleSaveBanner} className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4">
              <h2 className="text-base font-bold text-[#102A43]">
                {editingBannerId ? `Editando Banner #${editingBannerId}` : 'Adicionar Novo Banner'}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Título *</label>
                  <input
                    type="text"
                    required
                    value={bannerTitle}
                    onChange={(e) => setBannerTitle(e.target.value)}
                    placeholder="Ex: Condições especiais para pedidos no atacado"
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Ordem de exibição</label>
                  <input
                    type="number"
                    value={bannerSortOrder}
                    onChange={(e) => setBannerSortOrder(Number(e.target.value) || 0)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Descrição</label>
                  <input
                    type="text"
                    value={bannerDesc}
                    onChange={(e) => setBannerDesc(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div className="sm:col-span-2 flex flex-col sm:flex-row gap-3 items-start sm:items-end">
                  <div className="flex-1 w-full">
                    <label className="block text-xs font-semibold text-[#102A43] mb-1">URL da Imagem *</label>
                    <input
                      type="text"
                      required
                      value={bannerImage}
                      onChange={(e) => setBannerImage(e.target.value)}
                      placeholder="/api/media/... ou faça upload ao lado"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <label className="min-h-[44px] px-4 rounded-xl bg-[#102A43] text-white text-xs font-semibold hover:bg-[#1a3a5c] inline-flex items-center gap-2 cursor-pointer whitespace-nowrap">
                    <Upload className="w-4 h-4" />
                    <span>Upload imagem</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleImageFileUpload(file, setBannerImage);
                      }}
                    />
                  </label>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Destino do Clique</label>
                  <select
                    value={bannerLinkType}
                    onChange={(e) =>
                      setBannerLinkType(e.target.value as 'category' | 'product' | 'external' | 'none')
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm bg-white"
                  >
                    <option value="category">Categoria do catálogo</option>
                    <option value="product">Produto específico (ID)</option>
                    <option value="external">Link externo (https://)</option>
                    <option value="none">Sem link (apenas informativo)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">
                    {bannerLinkType === 'category'
                      ? 'Selecionar Categoria'
                      : bannerLinkType === 'product'
                        ? 'ID do Produto'
                        : 'URL de Destino'}
                  </label>
                  {bannerLinkType === 'category' ? (
                    <select
                      value={bannerLinkTarget}
                      onChange={(e) => setBannerLinkTarget(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm bg-white"
                    >
                      <option value="">Todas as categorias</option>
                      {categories.map((cat) => (
                        <option key={cat.id} value={String(cat.id)}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      disabled={bannerLinkType === 'none'}
                      value={bannerLinkTarget}
                      onChange={(e) => setBannerLinkTarget(e.target.value)}
                      placeholder={bannerLinkType === 'external' ? 'https://...' : 'Ex: 1'}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm disabled:bg-[#F4F6F8]"
                    />
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                <label className="inline-flex items-center gap-2 text-sm text-[#102A43] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bannerActive}
                    onChange={(e) => setBannerActive(e.target.checked)}
                    className="w-4 h-4 accent-[#102A43]"
                  />
                  <span>Banner ativo no catálogo</span>
                </label>
                <div className="flex items-center gap-2">
                  {editingBannerId && (
                    <button
                      type="button"
                      onClick={resetBannerForm}
                      className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-xs font-semibold text-slate-600 cursor-pointer"
                    >
                      Cancelar
                    </button>
                  )}
                  <button
                    type="submit"
                    className="min-h-[44px] px-5 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{editingBannerId ? 'Salvar alterações' : 'Adicionar banner'}</span>
                  </button>
                </div>
              </div>
            </form>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {banners.map((b) => (
                <div key={b.id} className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                  <div className="aspect-[16/9] bg-[#102A43]">
                    <SafeImage src={b.imageUrl} alt={b.title} className="w-full h-full object-cover" />
                  </div>
                  <div className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs text-slate-500 font-mono-num">
                          Ordem #{b.sortOrder} · {b.active ? 'Ativo' : 'Inativo'}
                        </div>
                        <h3 className="font-bold text-[#102A43]">{b.title}</h3>
                      </div>
                    </div>
                    {b.description && <p className="text-xs text-slate-600 line-clamp-2">{b.description}</p>}
                    <div className="pt-2 flex flex-wrap items-center gap-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBannerId(b.id);
                          setBannerTitle(b.title);
                          setBannerDesc(b.description);
                          setBannerImage(b.imageUrl);
                          setBannerLinkType(b.linkType);
                          setBannerLinkTarget(b.linkTarget);
                          setBannerSortOrder(b.sortOrder);
                          setBannerActive(b.active);
                        }}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-[#102A43] hover:bg-[#F4F6F8] cursor-pointer"
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleBanner(b)}
                        className="min-h-[38px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-[#102A43] hover:bg-[#F4F6F8] cursor-pointer"
                      >
                        {b.active ? 'Desativar' : 'Ativar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteBanner(b.id)}
                        className="min-h-[38px] px-3 rounded-lg text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1 cursor-pointer ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Excluir</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 4. CUSTOMERS */}
        {section === 'customers' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold text-[#102A43]">Clientes B2B</h1>
                <p className="text-sm text-slate-600">
                  Aprove cadastros, vincule tabelas de preços e consulte o código no VHSYS.
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  loadSectionData('customers');
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    placeholder="Buscar CNPJ, nome ou e-mail"
                    className="min-h-[42px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                </div>
                <select
                  value={customerStatusFilter}
                  onChange={(e) => {
                    setCustomerStatusFilter(e.target.value);
                  }}
                  className="min-h-[42px] px-3 rounded-xl border border-slate-300 bg-white text-sm"
                >
                  <option value="">Todos status</option>
                  <option value="pending">Pendentes</option>
                  <option value="approved">Aprovados</option>
                  <option value="blocked">Bloqueados</option>
                </select>
                <button
                  type="submit"
                  className="min-h-[42px] px-4 rounded-xl bg-[#102A43] text-white text-sm font-semibold cursor-pointer"
                >
                  Filtrar
                </button>
              </form>
            </div>

            {customers.length === 0 ? (
              <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
                Nenhum cliente encontrado com os filtros atuais.
              </div>
            ) : (
              <div className="space-y-3">
                {customers.map((c) => (
                  <div key={c.id} className="rounded-2xl bg-white border border-slate-200 p-4 sm:p-5">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-mono-num">
                          <span>CNPJ {c.cnpj}</span>
                          <span aria-hidden="true">·</span>
                          <span>VHSYS: {c.vhsysId ? `#${c.vhsysId}` : 'Não vinculado'}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              c.status === 'approved'
                                ? 'text-emerald-700'
                                : c.status === 'pending'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {c.status === 'approved'
                              ? 'Aprovado'
                              : c.status === 'pending'
                                ? 'Pendente'
                                : 'Bloqueado'}
                          </span>
                        </div>
                        <div className="text-base font-bold text-[#102A43]">{c.tradeName}</div>
                        <div className="text-xs text-slate-600">
                          {c.legalName} · {c.email} · {c.phone}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`Tabela de preço para ${c.tradeName}`}
                          value={c.priceTableId || 'padrao'}
                          onChange={(e) => handleUpdateCustomer(c.id, { priceTableId: e.target.value })}
                          className="min-h-[40px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-medium text-[#102A43]"
                        >
                          {priceTables.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>

                        {c.status !== 'approved' && (
                          <button
                            type="button"
                            onClick={() => handleUpdateCustomer(c.id, { status: 'approved' })}
                            className="min-h-[40px] px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 cursor-pointer"
                          >
                            Aprovar
                          </button>
                        )}
                        {c.status !== 'blocked' ? (
                          <button
                            type="button"
                            onClick={() => handleUpdateCustomer(c.id, { status: 'blocked' })}
                            className="min-h-[40px] px-3.5 rounded-xl border border-red-300 text-red-700 text-xs font-semibold hover:bg-red-50 cursor-pointer"
                          >
                            Bloquear
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleUpdateCustomer(c.id, { status: 'approved' })}
                            className="min-h-[40px] px-3.5 rounded-xl border border-emerald-300 text-emerald-700 text-xs font-semibold hover:bg-emerald-50 cursor-pointer"
                          >
                            Desbloquear
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleSyncCustomerVhsys(c.id)}
                          className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-[#102A43] text-xs font-semibold hover:bg-[#F4F6F8] cursor-pointer"
                        >
                          Sincronizar VHSYS
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5. ORDERS */}
        {section === 'orders' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="text-2xl font-bold text-[#102A43]">Pedidos Comerciais</h1>
                <p className="text-sm text-slate-600">
                  Consulte itens, retorno do ERP VHSYS e reprocesse envios sem duplicidade.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {orders.some((o) => o.erpSyncStatus !== 'synced') && (
                  <button
                    type="button"
                    onClick={handleSyncPendingOrders}
                    disabled={syncRunning}
                    className="min-h-[42px] px-4 rounded-xl bg-[#F59E0B] text-[#102A43] text-sm font-bold hover:bg-[#D97706] inline-flex items-center gap-2 cursor-pointer whitespace-nowrap disabled:opacity-60"
                  >
                    <RefreshCw className={`w-4 h-4 ${syncRunning ? 'animate-spin' : ''}`} />
                    <span>{syncRunning ? 'Sincronizando...' : 'Sincronizar pendentes'}</span>
                  </button>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadSectionData('orders');
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={orderSearch}
                    onChange={(e) => setOrderSearch(e.target.value)}
                    placeholder="Nº pedido, cliente ou CNPJ"
                    className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 bg-white text-sm"
                  />
                  <button
                    type="submit"
                    className="min-h-[42px] px-4 rounded-xl bg-[#102A43] text-white text-sm font-semibold cursor-pointer"
                  >
                    Buscar
                  </button>
                </form>
              </div>
            </div>

            {orders.length === 0 ? (
              <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
                Nenhum pedido recebido até o momento.
              </div>
            ) : (
              <div className="space-y-3">
                {orders.map((ord) => {
                  const expanded = expandedOrderId === ord.id;
                  return (
                    <div key={ord.id} className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                      <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-mono-num">
                            <span className="font-bold text-sm text-[#102A43]">{ord.orderNumber}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              VHSYS: {ord.vhsysOrderNumber || ord.vhsysOrderId || 'Pendente envio'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{new Date(ord.createdAt).toLocaleString('pt-BR')}</span>
                          </div>
                          <div className="text-sm font-semibold text-[#102A43]">
                            {ord.customerName} <span className="text-xs text-slate-500 font-mono-num">({ord.customerCnpj})</span>
                          </div>
                          <div className="text-xs text-slate-600">
                            Status: <strong className="text-[#102A43]">{ord.status}</strong> · {ord.paymentConditionName} ·{' '}
                            <span
                              className={
                                ord.erpSyncStatus === 'synced'
                                  ? 'text-emerald-700 font-semibold'
                                  : ord.erpSyncStatus === 'failed'
                                    ? 'text-red-700 font-semibold'
                                    : 'text-amber-700 font-semibold'
                              }
                            >
                              ERP: {ord.erpSyncStatus === 'synced' ? 'Integrado' : ord.erpSyncStatus === 'failed' ? 'Falha' : 'Pendente'}
                            </span>
                          </div>
                          {ord.erpSyncStatus === 'failed' && ord.erpError && (
                            <div className="text-xs text-red-700 mt-1 line-clamp-2">
                              {ord.erpError}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold text-[#102A43] font-mono-num mr-2">
                            {formatBRL(ord.total)}
                          </span>
                          {ord.erpSyncStatus !== 'synced' && (
                            <button
                              type="button"
                              onClick={() => handleReprocessOrder(ord.id)}
                              className="min-h-[40px] px-3.5 rounded-xl bg-[#F59E0B] text-[#102A43] text-xs font-bold hover:bg-[#D97706] cursor-pointer"
                            >
                              Reprocessar ERP
                            </button>
                          )}
                          {ord.vhsysOrderId && (
                            <button
                              type="button"
                              onClick={() => handleSyncOrderStatus(ord.id)}
                              className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 text-[#102A43] text-xs font-semibold hover:bg-[#F4F6F8] cursor-pointer"
                            >
                              Sincronizar status
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedOrderId(expanded ? null : ord.id)}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-200 text-xs font-semibold text-[#102A43] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <span>Detalhes</span>
                            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>

                      {expanded && (
                        <div className="border-t border-slate-200 bg-[#F4F6F8]/60 p-4 sm:p-5 space-y-4">
                          <div className="rounded-xl bg-white border border-slate-200 divide-y divide-slate-100">
                            {ord.items.map((it) => (
                              <div key={it.id} className="px-4 py-2.5 flex justify-between text-xs sm:text-sm">
                                <span>
                                  <strong className="text-[#102A43]">{it.productName}</strong>{' '}
                                  <span className="font-mono-num text-slate-500">
                                    ({it.sku}) · {it.quantity} {it.unit} × {formatBRL(it.unitPrice)}
                                  </span>
                                </span>
                                <span className="font-mono-num font-bold text-[#102A43]">
                                  {formatBRL(it.subtotal)}
                                </span>
                              </div>
                            ))}
                          </div>
                          {ord.erpError && (
                            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">
                              <strong>Retorno ERP:</strong> {ord.erpError}
                            </div>
                          )}
                          {ord.erpResponse && (
                            <pre className="text-[11px] font-mono-num bg-[#102A43] text-slate-200 rounded-xl p-3 overflow-x-auto">
                              {JSON.stringify(ord.erpResponse, null, 2)}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 6. COMMERCIAL SETTINGS & VHSYS */}
        {section === 'commercial' && settings && (
          <div className="space-y-6">
            <div>
              <h1 className="text-2xl font-bold text-[#102A43]">Configurações Comerciais & VHSYS</h1>
              <p className="text-sm text-slate-600">
                Regras de aprovação, tabelas de preço, estoque, condições de pagamento e integração API v2.
              </p>
            </div>

            <form onSubmit={handleSaveSettings} className="rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Tabela de Preços Padrão</label>
                  <select
                    value={settings.defaultPriceTableId}
                    onChange={(e) => setSettings({ ...settings, defaultPriceTableId: e.target.value })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm bg-white"
                  >
                    {priceTables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Visibilidade de Preços</label>
                  <select
                    value={settings.priceVisibility}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        priceVisibility: e.target.value as 'public' | 'authenticated' | 'approved_only',
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm bg-white"
                  >
                    <option value="public">Público (todos visualizam tabela padrão)</option>
                    <option value="authenticated">Somente clientes logados</option>
                    <option value="approved_only">Somente clientes aprovados</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Quantidade Mínima Global por Item</label>
                  <input
                    type="number"
                    min={1}
                    value={settings.minOrderQty}
                    onChange={(e) => setSettings({ ...settings, minOrderQty: Math.max(1, Number(e.target.value) || 1) })}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#102A43] mb-1">Frequência de Sincronização (minutos)</label>
                  <input
                    type="number"
                    min={5}
                    value={settings.syncFrequencyMinutes}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        syncFrequencyMinutes: Math.max(5, Number(e.target.value) || 30),
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num"
                  />
                </div>
              </div>

              <div className="space-y-2.5 pt-2">
                <label className="flex items-center gap-3 text-sm text-[#102A43] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.autoApproveCustomers}
                    onChange={(e) => setSettings({ ...settings, autoApproveCustomers: e.target.checked })}
                    className="w-4 h-4 accent-[#102A43]"
                  />
                  <span>Aprovação automática de novos clientes B2B (acesso imediato para envio de pedidos)</span>
                </label>

                <label className="flex items-center gap-3 text-sm text-[#102A43] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.showStock}
                    onChange={(e) => setSettings({ ...settings, showStock: e.target.checked })}
                    className="w-4 h-4 accent-[#102A43]"
                  />
                  <span>Exibir saldo de estoque nos cards e página do produto (quando confiável)</span>
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="min-h-[46px] px-6 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] cursor-pointer"
                >
                  Salvar regras comerciais
                </button>
              </div>
            </form>

            {/* Price tables & Payment conditions */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
                <h2 className="text-base font-bold text-[#102A43]">Tabelas de Preço</h2>
                <div className="divide-y divide-slate-100">
                  {priceTables.map((t) => (
                    <div key={t.id} className="py-2.5 flex items-center justify-between text-sm">
                      <span className="font-medium text-[#102A43]">{t.name}</span>
                      <span className="font-mono-num text-xs text-slate-500">
                        Desc. {t.discountPercent}% · {t.source === 'vhsys' ? 'VHSYS' : 'Local'}
                      </span>
                    </div>
                  ))}
                </div>
                <form onSubmit={handleCreatePriceTable} className="pt-3 border-t border-slate-200 flex gap-2">
                  <input
                    type="text"
                    required
                    value={newTableName}
                    onChange={(e) => setNewTableName(e.target.value)}
                    placeholder="Nova tabela (ex: VIP -12%)"
                    className="flex-1 min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    max={90}
                    step="0.5"
                    value={newTableDiscount}
                    onChange={(e) => setNewTableDiscount(e.target.value)}
                    className="w-20 min-h-[42px] rounded-xl border border-slate-300 px-2.5 text-xs font-mono-num"
                    title="Desconto %"
                  />
                  <button
                    type="submit"
                    className="min-h-[42px] px-3.5 rounded-xl bg-[#102A43] text-white text-xs font-semibold cursor-pointer"
                  >
                    Criar
                  </button>
                </form>
              </div>

              <div className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
                <h2 className="text-base font-bold text-[#102A43]">Condições de Pagamento (ERP)</h2>
                <div className="divide-y divide-slate-100">
                  {paymentConditions.map((c) => (
                    <div key={c.id} className="py-2.5 flex items-center justify-between gap-3 text-sm">
                      <div>
                        <div className="font-medium text-[#102A43]">{c.name}</div>
                        <div className="text-xs text-slate-500 font-mono-num">
                          {c.installments}x · {c.source === 'vhsys' ? 'Sincronizada VHSYS' : 'Padrão comercial'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleTogglePaymentCondition(c)}
                        className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                          c.active
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                        }`}
                      >
                        {c.active ? 'Ativa' : 'Inativa'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* VHSYS Integration Setup Reference */}
            <div className="rounded-2xl bg-[#102A43] text-white p-5 sm:p-6 space-y-3">
              <h2 className="text-base font-bold">Credenciais da API Oficial VHSYS v2</h2>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                Por segurança, os tokens do ERP nunca são digitados nem expostos no navegador. Configure as variáveis de ambiente abaixo no painel de <strong>Secrets</strong> do servidor e clique em <strong>Sincronizar VHSYS</strong> no Dashboard:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono-num text-xs">
                <div className="rounded-xl bg-white/10 px-3.5 py-2.5">VHSYS_ACCESS_TOKEN</div>
                <div className="rounded-xl bg-white/10 px-3.5 py-2.5">VHSYS_SECRET_ACCESS_TOKEN</div>
              </div>
            </div>
          </div>
        )}

        {loading && (
          <div className="mt-4 text-xs text-slate-500">Atualizando informações...</div>
        )}
      </main>
    </div>
  );
};
