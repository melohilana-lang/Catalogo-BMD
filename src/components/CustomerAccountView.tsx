import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  LogOut,
  MessageCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient.ts';
import { formatBRL, formatCEP, formatPhoneBR, onlyDigits } from '../lib/validators.ts';
import type { CustomerProfile, OrderDTO, SupplierSettings } from '../types.ts';

interface CustomerAccountViewProps {
  customer: CustomerProfile | null;
  actorEmail: string | null;
  supplier: SupplierSettings;
  onProfileUpdated: (customer: CustomerProfile) => void;
  onRepeatOrder: (order: OrderDTO) => void;
  onLogout: () => void;
  onOpenAuth: (mode?: 'login' | 'register') => void;
}

const STATUS_STYLE: Record<string, string> = {
  'Pedido recebido': 'text-[#102A43]',
  'Em análise': 'text-amber-700',
  Aprovado: 'text-emerald-700',
  'Em separação': 'text-sky-700',
  Enviado: 'text-indigo-700',
  Concluído: 'text-emerald-800',
  Cancelado: 'text-red-700',
};

export const CustomerAccountView: React.FC<CustomerAccountViewProps> = ({
  customer,
  actorEmail,
  supplier,
  onProfileUpdated,
  onRepeatOrder,
  onLogout,
  onOpenAuth,
}) => {
  const [tab, setTab] = useState<'orders' | 'profile' | 'security'>('orders');
  const [orders, setOrders] = useState<OrderDTO[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);
  const [syncingOrderId, setSyncingOrderId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Editable profile fields
  const [tradeName, setTradeName] = useState(customer?.tradeName ?? '');
  const [phone, setPhone] = useState(customer?.phone ?? '');
  const [contactName, setContactName] = useState(customer?.contactName ?? '');
  const [cep, setCep] = useState(customer?.cep ?? '');
  const [street, setStreet] = useState(customer?.street ?? '');
  const [number, setNumber] = useState(customer?.number ?? '');
  const [complement, setComplement] = useState(customer?.complement ?? '');
  const [neighborhood, setNeighborhood] = useState(customer?.neighborhood ?? '');
  const [city, setCity] = useState(customer?.city ?? '');
  const [stateUf, setStateUf] = useState(customer?.state ?? '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Password change
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPass, setSavingPass] = useState(false);

  useEffect(() => {
    if (!customer) return;
    setTradeName(customer.tradeName);
    setPhone(customer.phone);
    setContactName(customer.contactName);
    setCep(customer.cep);
    setStreet(customer.street);
    setNumber(customer.number);
    setComplement(customer.complement);
    setNeighborhood(customer.neighborhood);
    setCity(customer.city);
    setStateUf(customer.state);
  }, [customer]);

  const loadOrders = async () => {
    if (!customer) return;
    setLoadingOrders(true);
    try {
      const res = await apiRequest<{ orders: OrderDTO[] }>('/api/customer/orders');
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar pedidos.');
    } finally {
      setLoadingOrders(false);
    }
  };

  useEffect(() => {
    if (customer) {
      loadOrders();
    }
  }, [customer?.id]);

  const handleSyncOrderStatus = async (orderId: number) => {
    setSyncingOrderId(orderId);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; status: string; message: string }>(
        `/api/customer/orders/${orderId}/sync-status`,
        { method: 'POST' }
      );
      setFeedback(res.message);
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao consultar status no VHSYS.');
    } finally {
      setSyncingOrderId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ customer: CustomerProfile }>('/api/customer/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          tradeName,
          phone,
          contactName,
          cep,
          street,
          number,
          complement,
          neighborhood,
          city,
          state: stateUf,
        }),
      });
      onProfileUpdated(res.customer);
      setFeedback('Dados cadastrais atualizados com sucesso.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar dados.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (newPassword.length < 8 || newPassword !== confirmNewPassword) {
      setError('A nova senha deve ter no mínimo 8 caracteres e coincidir com a confirmação.');
      return;
    }
    setSavingPass(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/customer/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setFeedback(res.message);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    } finally {
      setSavingPass(false);
    }
  };

  const handleLgpdDeletion = async () => {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/customer/lgpd-deletion-request', {
        method: 'POST',
      });
      setFeedback(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao registrar solicitação LGPD.');
    }
  };

  const whatsappLink = `https://wa.me/${onlyDigits(supplier.whatsapp)}?text=${encodeURIComponent(
    `Olá! Sou cliente B2B (${customer?.tradeName || actorEmail || 'Catálogo'}) e preciso de atendimento comercial.`
  )}`;

  if (!customer) {
    return (
      <div className="max-w-2xl mx-auto px-4 sm:px-6 py-12 pb-28">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 text-center">
          <div className="w-14 h-14 rounded-2xl bg-[#F4F6F8] text-[#102A43] flex items-center justify-center mx-auto">
            <User className="w-7 h-7" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-[#102A43]">Área do Cliente B2B</h1>
          <p className="mt-2 text-sm text-slate-600 max-w-md mx-auto">
            {actorEmail
              ? `Você está autenticado como ${actorEmail}, mas ainda não possui um cadastro de cliente CNPJ vinculado.`
              : 'Acesse sua conta empresarial para consultar histórico de compras, status no ERP VHSYS e repetir pedidos.'}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => onOpenAuth('register')}
              className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] cursor-pointer"
            >
              Cadastrar empresa (CNPJ)
            </button>
            {!actorEmail ? (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl border border-slate-300 text-[#102A43] font-semibold text-sm hover:bg-[#F4F6F8] cursor-pointer"
              >
                Já tenho cadastro
              </button>
            ) : (
              <button
                type="button"
                onClick={onLogout}
                className="w-full sm:w-auto min-h-[48px] px-6 rounded-xl border border-slate-300 text-[#102A43] font-semibold text-sm hover:bg-[#F4F6F8] cursor-pointer"
              >
                Sair da conta
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-28">
      {/* Header Summary */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-mono-num">
            <span>CNPJ {customer.cnpj}</span>
            <span aria-hidden="true">·</span>
            <span>{customer.priceTableName || 'Tabela Comercial Padrão'}</span>
            {customer.vhsysId && (
              <>
                <span aria-hidden="true">·</span>
                <span>VHSYS #{customer.vhsysId}</span>
              </>
            )}
          </div>
          <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[#102A43]">{customer.tradeName}</h1>
          <p className="text-sm text-slate-600">{customer.legalName}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href={whatsappLink}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 inline-flex items-center gap-2 whitespace-nowrap"
          >
            <MessageCircle className="w-4 h-4" />
            <span>WhatsApp Comercial</span>
          </a>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-[#102A43] text-sm font-semibold hover:bg-[#F4F6F8] inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sair</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-6 flex items-center gap-1 p-1 bg-[#F4F6F8] rounded-xl overflow-x-auto no-scrollbar">
        {[
          { id: 'orders', label: 'Meus Pedidos' },
          { id: 'profile', label: 'Meus Dados' },
          { id: 'security', label: 'Senha e LGPD' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id as 'orders' | 'profile' | 'security');
              setFeedback(null);
              setError(null);
            }}
            className={`flex-1 min-h-[42px] px-4 rounded-lg text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              tab === item.id
                ? 'bg-white text-[#102A43] shadow-xs'
                : 'text-slate-600 hover:text-[#102A43]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {feedback && (
        <div className="mt-5 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}
      {error && (
        <div className="mt-5 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}

      {/* Orders Tab */}
      {tab === 'orders' && (
        <div className="mt-6 space-y-4">
          {loadingOrders ? (
            <div className="py-12 text-center text-sm text-slate-500">Carregando histórico de pedidos...</div>
          ) : orders.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-base font-semibold text-[#102A43]">Nenhum pedido registrado ainda</p>
              <p className="mt-1 text-sm text-slate-500">
                Seus pedidos enviados ao ERP VHSYS aparecerão aqui com acompanhamento em tempo real.
              </p>
            </div>
          ) : (
            orders.map((order) => {
              const expanded = expandedOrderId === order.id;
              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-slate-200 bg-white overflow-hidden"
                >
                  <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 font-mono-num">
                        <span className="font-bold text-[#102A43] text-sm">{order.orderNumber}</span>
                        {order.vhsysOrderNumber && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>VHSYS #{order.vhsysOrderNumber}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{new Date(order.createdAt).toLocaleDateString('pt-BR')}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                        <span className={`font-bold ${STATUS_STYLE[order.status] ?? 'text-[#102A43]'}`}>
                          {order.status}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-slate-600">{order.paymentConditionName}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3">
                      <div className="text-lg font-bold text-[#102A43] font-mono-num">
                        {formatBRL(order.total)}
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedOrderId(expanded ? null : order.id)}
                        className="min-h-[40px] px-3 rounded-lg border border-slate-200 text-xs font-semibold text-[#102A43] hover:bg-[#F4F6F8] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>Detalhes</span>
                        {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {expanded && (
                    <div className="border-t border-slate-200 bg-[#F4F6F8]/60 p-4 sm:p-5 space-y-4">
                      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-100">
                        {order.items.map((item) => (
                          <div
                            key={item.id}
                            className="px-4 py-3 flex items-center justify-between gap-4 text-sm"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[#102A43] truncate">{item.productName}</div>
                              <div className="text-xs text-slate-500 font-mono-num">
                                {item.sku} · {item.quantity} {item.unit} × {formatBRL(item.unitPrice)}
                              </div>
                            </div>
                            <div className="font-mono-num font-semibold text-[#102A43] shrink-0">
                              {formatBRL(item.subtotal)}
                            </div>
                          </div>
                        ))}
                      </div>

                      {order.notes && (
                        <div className="text-xs text-slate-600">
                          <strong className="text-[#102A43]">Observações:</strong> {order.notes}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onRepeatOrder(order)}
                          className="min-h-[42px] px-4 rounded-xl bg-[#F59E0B] text-[#102A43] text-xs font-bold hover:bg-[#D97706] inline-flex items-center gap-2 cursor-pointer"
                        >
                          <RotateCcw className="w-4 h-4" />
                          <span>Repetir pedido anterior</span>
                        </button>
                        {order.vhsysOrderId && (
                          <button
                            type="button"
                            onClick={() => handleSyncOrderStatus(order.id)}
                            disabled={syncingOrderId === order.id}
                            className="min-h-[42px] px-4 rounded-xl border border-slate-300 bg-white text-[#102A43] text-xs font-semibold hover:bg-[#F4F6F8] inline-flex items-center gap-2 cursor-pointer"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${syncingOrderId === order.id ? 'animate-spin' : ''}`}
                            />
                            <span>Atualizar status no VHSYS</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Profile Tab */}
      {tab === 'profile' && (
        <form onSubmit={handleSaveProfile} className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">CNPJ (somente leitura)</label>
              <input
                type="text"
                disabled
                value={customer.cnpj}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-[#F4F6F8] px-3 text-sm font-mono-num text-slate-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Razão Social (somente leitura)</label>
              <input
                type="text"
                disabled
                value={customer.legalName}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-[#F4F6F8] px-3 text-sm text-slate-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#102A43] mb-1">Nome Fantasia</label>
              <input
                type="text"
                value={tradeName}
                onChange={(e) => setTradeName(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#102A43] mb-1">Telefone / WhatsApp</label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(formatPhoneBR(e.target.value))}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num text-[#102A43]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#102A43] mb-1">Responsável pela compra</label>
              <input
                type="text"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#102A43] mb-1">CEP</label>
              <input
                type="text"
                value={cep}
                onChange={(e) => setCep(formatCEP(e.target.value))}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm font-mono-num text-[#102A43]"
              />
            </div>
            <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-6 gap-3">
              <div className="sm:col-span-4">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">Endereço</label>
                <input
                  type="text"
                  value={street}
                  onChange={(e) => setStreet(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">Número</label>
                <input
                  type="text"
                  value={number}
                  onChange={(e) => setNumber(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">Complemento</label>
                <input
                  type="text"
                  value={complement}
                  onChange={(e) => setComplement(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">Bairro</label>
                <input
                  type="text"
                  value={neighborhood}
                  onChange={(e) => setNeighborhood(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">Cidade</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-[#102A43]"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-xs font-semibold text-[#102A43] mb-1">UF</label>
                <input
                  type="text"
                  maxLength={2}
                  value={stateUf}
                  onChange={(e) => setStateUf(e.target.value.toUpperCase())}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm uppercase text-[#102A43]"
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingProfile}
              className="min-h-[46px] px-6 rounded-xl bg-[#102A43] text-white font-semibold text-sm hover:bg-[#1a3a5c] disabled:opacity-50 cursor-pointer"
            >
              {savingProfile ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        </form>
      )}

      {/* Security & LGPD Tab */}
      {tab === 'security' && (
        <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleChangePassword} className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-bold text-[#102A43]">Alterar senha de acesso</h2>
            <div>
              <label className="block text-xs font-semibold text-[#334155] mb-1">Senha atual</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#334155] mb-1">Nova senha (mín. 8 caracteres)</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#334155] mb-1">Confirmar nova senha</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingPass}
              className="w-full min-h-[46px] rounded-xl bg-[#102A43] text-white font-semibold text-sm hover:bg-[#1a3a5c] disabled:opacity-50 cursor-pointer"
            >
              {savingPass ? 'Atualizando...' : 'Atualizar senha'}
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div>
              <h2 className="text-base font-bold text-[#102A43] flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#F59E0B]" />
                <span>Privacidade e LGPD</span>
              </h2>
              <p className="mt-2 text-xs text-slate-500 font-mono-num">
                Consentimento registrado em: {new Date(customer.lgpdConsentAt).toLocaleString('pt-BR')}
              </p>
              <p className="mt-3 text-sm text-[#334155] leading-relaxed">
                {supplier.privacyPolicyText}
              </p>
            </div>
            <div className="pt-4 border-t border-slate-200">
              <button
                type="button"
                onClick={handleLgpdDeletion}
                className="min-h-[44px] px-4 rounded-xl border border-red-300 text-red-700 text-xs font-semibold hover:bg-red-50 transition-colors cursor-pointer"
              >
                Solicitar exclusão / anonimização dos dados (LGPD)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
