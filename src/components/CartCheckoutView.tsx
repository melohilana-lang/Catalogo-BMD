import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  Send,
  ShoppingBag,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient.ts';
import { lookupCnpjReceitaFederal } from '../lib/cnpjLookup.ts';
import {
  formatBRL,
  formatCNPJ,
  formatPhoneBR,
  onlyDigits,
  validateCNPJ,
  validateEmail,
  validatePhoneBR,
} from '../lib/validators.ts';
import type {
  CartItem,
  CustomerProfile,
  OrderDTO,
  PaymentCondition,
  SupplierSettings,
} from '../types.ts';
import { SafeImage } from './SafeImage.tsx';

interface CartCheckoutViewProps {
  items: CartItem[];
  customer: CustomerProfile | null;
  supplier: SupplierSettings;
  paymentConditions: PaymentCondition[];
  onUpdateQty: (productId: number, qty: number) => void;
  onRemoveItem: (productId: number) => void;
  onClearCart: () => void;
  onContinueShopping: () => void;
  onOpenAuth: (mode?: 'login' | 'register') => void;
  onOrderCreated: (order: OrderDTO) => void;
}

export const CartCheckoutView: React.FC<CartCheckoutViewProps> = ({
  items,
  customer,
  supplier,
  paymentConditions,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onContinueShopping,
  onOpenAuth,
  onOrderCreated,
}) => {
  const [selectedConditionId, setSelectedConditionId] = useState<string>(
    paymentConditions[0]?.id ?? ''
  );
  const [notes, setNotes] = useState('');
  const [buyerCnpj, setBuyerCnpj] = useState('');
  const [buyerLegalName, setBuyerLegalName] = useState('');
  const [buyerTradeName, setBuyerTradeName] = useState('');
  const [buyerEmail, setBuyerEmail] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [cnpjLookupState, setCnpjLookupState] = useState<'idle' | 'loading' | 'success' | 'warning' | 'error'>('idle');
  const [cnpjLookupMessage, setCnpjLookupMessage] = useState<string | null>(null);
  const lastLookedUpCnpjRef = useRef<string>('');
  const lookupSeqRef = useRef(0);
  const [confirmedBuyer, setConfirmedBuyer] = useState<{
    cnpj: string;
    legalName: string;
    tradeName: string;
    email: string;
    phone: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<OrderDTO | null>(null);

  const handleBuyerCnpjChange = async (rawValue: string) => {
    const formatted = formatCNPJ(rawValue);
    const digits = onlyDigits(formatted);
    setBuyerCnpj(formatted);

    if (digits.length < 14) {
      lookupSeqRef.current++;
      lastLookedUpCnpjRef.current = '';
      setCnpjLookupState('idle');
      setCnpjLookupMessage(null);
      return;
    }

    if (!validateCNPJ(digits)) {
      lookupSeqRef.current++;
      lastLookedUpCnpjRef.current = '';
      setCnpjLookupState('error');
      setCnpjLookupMessage('CNPJ inválido. Verifique os 14 dígitos informados.');
      return;
    }

    if (lastLookedUpCnpjRef.current === digits) {
      return;
    }

    lastLookedUpCnpjRef.current = digits;
    const seq = ++lookupSeqRef.current;
    setCnpjLookupState('loading');
    setCnpjLookupMessage('Consultando dados na Receita Federal...');
    setError(null);

    try {
      const data = await lookupCnpjReceitaFederal(digits);
      if (seq !== lookupSeqRef.current) return;

      setBuyerLegalName(data.legalName);
      setBuyerTradeName(data.tradeName || data.legalName);
      if (data.email) setBuyerEmail(data.email);
      if (data.phone) setBuyerPhone(data.phone);

      if (data.isActive) {
        setCnpjLookupState('success');
        setCnpjLookupMessage(`Validado na Receita Federal — Situação: ${data.status}.`);
      } else {
        setCnpjLookupState('warning');
        setCnpjLookupMessage(`Atenção: situação cadastral na Receita Federal: ${data.status}.`);
      }
    } catch (err) {
      if (seq !== lookupSeqRef.current) return;
      setCnpjLookupState('error');
      setCnpjLookupMessage(
        err instanceof Error
          ? err.message
          : 'Não foi possível consultar a Receita Federal. Preencha os campos manualmente.'
      );
    }
  };
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() =>
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `ord-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );

  const effectiveConditionId =
    paymentConditions.some((c) => c.id === selectedConditionId)
      ? selectedConditionId
      : paymentConditions[0]?.id ?? '';

  const subtotal = useMemo(
    () =>
      items.reduce(
        (acc, item) => acc + (item.product.unitPrice ?? 0) * item.quantity,
        0
      ),
    [items]
  );

  const buildWhatsAppShareUrl = (order: OrderDTO) => {
    const targetPhone = onlyDigits(supplier.whatsapp);
    const activeBuyer = customer || confirmedBuyer;
    const lines = [
      `*RESUMO DO PEDIDO ${order.vhsysOrderNumber ? `#${order.vhsysOrderNumber} (VHSYS)` : order.orderNumber}*`,
      `Empresa: ${activeBuyer?.legalName || supplier.companyName}`,
      activeBuyer?.cnpj ? `CNPJ: ${activeBuyer.cnpj}` : '',
      `Condição: ${order.paymentConditionName}`,
      '',
      '*Itens:*',
      ...order.items.map(
        (it) =>
          `- ${it.quantity} ${it.unit} x ${it.productName} (${it.sku}) = ${formatBRL(it.subtotal)}`
      ),
      '',
      `*Total do Pedido: ${formatBRL(order.total)}*`,
      order.notes ? `Observações: ${order.notes}` : '',
    ].filter(Boolean);

    const encoded = encodeURIComponent(lines.join('\n'));
    return targetPhone
      ? `https://wa.me/${targetPhone}?text=${encoded}`
      : `https://wa.me/?text=${encoded}`;
  };

  const handleSubmitOrder = async () => {
    if (submitting) return;
    setError(null);

    if (customer && customer.status !== 'approved') {
      setError(
        customer.status === 'blocked'
          ? 'Sua conta está bloqueada. Fale com o comercial.'
          : 'Seu cadastro ainda aguarda aprovação do administrador para envio de pedidos.'
      );
      return;
    }

    let buyerPayload:
      | {
          cnpj: string;
          legalName: string;
          tradeName: string;
          email: string;
          phone: string;
        }
      | undefined;

    if (!customer) {
      const trimmedLegal = buyerLegalName.trim();
      const trimmedTrade = buyerTradeName.trim();
      const trimmedEmail = buyerEmail.trim().toLowerCase();
      const trimmedPhone = buyerPhone.trim();

      if (!validateCNPJ(buyerCnpj)) {
        setError('CNPJ inválido. Verifique os 14 dígitos informados.');
        return;
      }
      if (trimmedLegal.length < 3) {
        setError('Informe a Razão Social completa.');
        return;
      }
      if (trimmedTrade.length < 2) {
        setError('Informe o Nome Fantasia.');
        return;
      }
      if (!validateEmail(trimmedEmail)) {
        setError('Informe um e-mail válido.');
        return;
      }
      if (!validatePhoneBR(trimmedPhone)) {
        setError('Informe um número de telefone/WhatsApp válido com DDD.');
        return;
      }

      buyerPayload = {
        cnpj: formatCNPJ(buyerCnpj),
        legalName: trimmedLegal,
        tradeName: trimmedTrade,
        email: trimmedEmail,
        phone: trimmedPhone,
      };
    }

    if (!effectiveConditionId) {
      setError('Selecione uma condição de pagamento autorizada.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ order: OrderDTO }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey,
          paymentConditionId: effectiveConditionId,
          notes,
          ...(buyerPayload ? { buyer: buyerPayload } : {}),
          items: items.map((it) => ({
            productId: it.product.id,
            quantity: it.quantity,
          })),
        }),
      });
      if (buyerPayload) setConfirmedBuyer(buyerPayload);
      setConfirmedOrder(res.order);
      onOrderCreated(res.order);
      onClearCart();
      // Rotate key for any future order
      setIdempotencyKey(
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `ord-${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar pedido.');
    } finally {
      setSubmitting(false);
    }
  };

  // Order Confirmation Screen
  if (confirmedOrder) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 pb-28">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-7 h-7" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-[#102A43]">Pedido enviado com sucesso</h1>
              <p className="mt-1 text-sm text-slate-600">
                {confirmedOrder.erpSyncStatus === 'synced'
                  ? 'Registrado diretamente como pedido de venda no ERP VHSYS.'
                  : confirmedOrder.erpSyncStatus === 'failed'
                    ? 'Registrado na plataforma. A transmissão automática ao ERP VHSYS aguardará reprocessamento pela equipe comercial.'
                    : 'Registrado na plataforma e enfileirado para transmissão ao ERP VHSYS.'}
              </p>
            </div>
          </div>

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4 py-5 border-y border-slate-200">
            <div>
              <div className="text-xs text-slate-500">Número do Pedido</div>
              <div className="mt-1 text-lg font-bold text-[#102A43] font-mono-num">
                {confirmedOrder.orderNumber}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Protocolo ERP VHSYS</div>
              <div className="mt-1 text-lg font-bold text-[#102A43] font-mono-num">
                {confirmedOrder.vhsysOrderNumber || confirmedOrder.vhsysOrderId || 'Aguardando envio'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Status Atual</div>
              <div className="mt-1 text-base font-semibold text-emerald-700">
                {confirmedOrder.status}
              </div>
            </div>
          </div>

          <div className="mt-6">
            <h2 className="text-sm font-bold text-[#102A43] mb-3">Resumo dos itens</h2>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {confirmedOrder.items.map((item) => (
                <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-4 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium text-[#102A43] truncate">{item.productName}</div>
                    <div className="text-xs text-slate-500 font-mono-num">
                      {item.sku} · {item.quantity} {item.unit} × {formatBRL(item.unitPrice)}
                    </div>
                  </div>
                  <div className="font-bold text-[#102A43] font-mono-num shrink-0">
                    {formatBRL(item.subtotal)}
                  </div>
                </div>
              ))}
              <div className="px-4 py-3.5 bg-[#F4F6F8] flex items-center justify-between text-base font-bold text-[#102A43]">
                <span>Total ({confirmedOrder.paymentConditionName})</span>
                <span className="font-mono-num">{formatBRL(confirmedOrder.total)}</span>
              </div>
            </div>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <a
              href={buildWhatsAppShareUrl(confirmedOrder)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white hover:bg-emerald-700 transition-colors"
            >
              <MessageCircle className="w-5 h-5" />
              <span>Compartilhar resumo no WhatsApp</span>
            </a>
            <button
              type="button"
              onClick={onContinueShopping}
              className="min-h-[48px] px-6 rounded-xl border border-slate-300 text-sm font-semibold text-[#102A43] hover:bg-[#F4F6F8] transition-colors cursor-pointer"
            >
              Voltar ao catálogo
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Empty Cart
  if (items.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16 text-center pb-28">
        <div className="w-16 h-16 rounded-2xl bg-[#F4F6F8] text-[#102A43] flex items-center justify-center mx-auto">
          <ShoppingBag className="w-8 h-8" />
        </div>
        <h1 className="mt-4 text-2xl font-bold text-[#102A43]">Seu carrinho está vazio</h1>
        <p className="mt-2 text-sm text-slate-600 max-w-md mx-auto">
          Explore o catálogo comercial e adicione os produtos desejados para montar seu pedido B2B.
        </p>
        <button
          type="button"
          onClick={onContinueShopping}
          className="mt-6 min-h-[48px] px-6 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] transition-colors cursor-pointer"
        >
          Explorar produtos
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 pb-28">
      <div className="flex items-center justify-between gap-4 mb-6">
        <div>
          <button
            type="button"
            onClick={onContinueShopping}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-[#102A43] mb-1 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Continuar comprando</span>
          </button>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#102A43]">Carrinho e Finalização</h1>
        </div>
        <span className="font-mono-num text-sm text-slate-500">
          {items.reduce((sum, i) => sum + i.quantity, 0)} itens
        </span>
      </div>

      {error && (
        <div className="mb-6 rounded-xl bg-red-50 border border-red-200 px-4 py-3.5 text-sm text-red-800 flex items-start gap-2.5">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Items & Customer */}
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-200 overflow-hidden">
            {items.map(({ product, quantity }) => {
              const unitPrice = product.unitPrice ?? 0;
              const maxQty =
                product.hasReliableStock && product.stockQty !== null ? product.stockQty : 99999;
              return (
                <div key={product.id} className="p-4 sm:p-5 flex gap-4">
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl overflow-hidden bg-white shrink-0 border border-slate-200/80">
                    <SafeImage
                      src={product.imageUrl}
                      alt={product.name}
                      className="w-full h-full object-contain object-center p-1.5 bg-white"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm sm:text-base font-semibold text-[#102A43] leading-snug line-clamp-2">
                          {product.name}
                        </h3>
                        <div className="mt-1 text-xs text-slate-500 font-mono-num">
                          {product.sku} · {formatBRL(unitPrice)} / {product.unit}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(product.id)}
                        aria-label={`Remover ${product.name}`}
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="mt-3 flex items-center justify-between gap-3">
                      <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white">
                        <button
                          type="button"
                          onClick={() => onUpdateQty(product.id, Math.max(product.minQty, quantity - 1))}
                          disabled={quantity <= product.minQty}
                          aria-label="Diminuir"
                          className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[#102A43] hover:bg-[#F4F6F8] disabled:opacity-40 cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          min={product.minQty}
                          max={maxQty}
                          value={quantity}
                          onChange={(e) =>
                            onUpdateQty(
                              product.id,
                              Math.max(product.minQty, Math.min(maxQty, parseInt(e.target.value, 10) || product.minQty))
                            )
                          }
                          className="w-12 text-center text-sm font-mono-num font-semibold text-[#102A43] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => onUpdateQty(product.id, Math.min(maxQty, quantity + 1))}
                          disabled={quantity >= maxQty}
                          aria-label="Aumentar"
                          className="min-h-[38px] min-w-[38px] flex items-center justify-center text-[#102A43] hover:bg-[#F4F6F8] disabled:opacity-40 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="text-base font-bold text-[#102A43] font-mono-num">
                        {formatBRL(unitPrice * quantity)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Customer Information Form / Summary */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-bold text-[#102A43]">Dados do Comprador</h2>
              {!customer && (
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="text-xs font-semibold text-[#102A43] underline underline-offset-2 hover:text-[#D97706] cursor-pointer"
                >
                  Já tenho conta
                </button>
              )}
            </div>
            {customer ? (
              <div className="mt-3 space-y-1.5 text-sm text-[#334155]">
                <div className="font-semibold text-[#102A43]">{customer.legalName}</div>
                <div className="font-mono-num text-xs text-slate-500">
                  CNPJ {customer.cnpj} · {customer.tradeName}
                </div>
                <div className="text-xs text-slate-600">
                  {customer.email} · {customer.phone}
                </div>
                {customer.street && (
                  <div className="text-xs text-slate-600">
                    Entrega: {customer.street}, {customer.number} {customer.complement} — {customer.neighborhood},{' '}
                    {customer.city}/{customer.state}
                  </div>
                )}
                {customer.status !== 'approved' && (
                  <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
                    Status do cadastro: <strong>{customer.status === 'pending' ? 'Aguardando aprovação comercial' : 'Bloqueado'}</strong>. O envio do pedido será liberado após aprovação pelo administrador.
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-3 space-y-4">
                <p className="text-xs text-slate-600">
                  Não é necessário criar conta ou senha. Preencha apenas os dados abaixo para concluir o pedido.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="sm:col-span-2">
                    <label htmlFor="buyer-cnpj" className="block text-xs font-semibold text-[#102A43] mb-1">
                      CNPJ *
                    </label>
                    <div className="relative">
                      <input
                        id="buyer-cnpj"
                        type="text"
                        inputMode="numeric"
                        required
                        value={buyerCnpj}
                        onChange={(e) => void handleBuyerCnpjChange(e.target.value)}
                        placeholder="00.000.000/0000-00"
                        className={`w-full min-h-[44px] rounded-xl border px-3.5 pr-10 text-sm font-mono-num text-[#102A43] focus:outline-none ${
                          cnpjLookupState === 'error'
                            ? 'border-red-400 focus:border-red-500'
                            : cnpjLookupState === 'success'
                              ? 'border-emerald-500 focus:border-emerald-600'
                              : cnpjLookupState === 'warning'
                                ? 'border-amber-400 focus:border-amber-500'
                                : 'border-slate-300 focus:border-[#102A43]'
                        }`}
                      />
                      {cnpjLookupState === 'loading' && (
                        <Loader2 className="w-4 h-4 text-[#102A43] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                      )}
                      {cnpjLookupState === 'success' && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 absolute right-3 top-1/2 -translate-y-1/2" />
                      )}
                      {(cnpjLookupState === 'warning' || cnpjLookupState === 'error') && (
                        <AlertCircle
                          className={`w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 ${
                            cnpjLookupState === 'warning' ? 'text-amber-600' : 'text-red-500'
                          }`}
                        />
                      )}
                    </div>
                    {cnpjLookupMessage && (
                      <p
                        className={`mt-1.5 text-xs ${
                          cnpjLookupState === 'success'
                            ? 'text-emerald-700'
                            : cnpjLookupState === 'warning'
                              ? 'text-amber-700'
                              : cnpjLookupState === 'error'
                                ? 'text-red-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {cnpjLookupMessage}
                      </p>
                    )}
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="buyer-legal-name" className="block text-xs font-semibold text-[#102A43] mb-1">
                      Razão Social *
                    </label>
                    <input
                      id="buyer-legal-name"
                      type="text"
                      required
                      value={buyerLegalName}
                      onChange={(e) => setBuyerLegalName(e.target.value)}
                      placeholder="Nome empresarial registrado"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="buyer-trade-name" className="block text-xs font-semibold text-[#102A43] mb-1">
                      Nome Fantasia *
                    </label>
                    <input
                      id="buyer-trade-name"
                      type="text"
                      required
                      value={buyerTradeName}
                      onChange={(e) => setBuyerTradeName(e.target.value)}
                      placeholder="Nome comercial da empresa"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label htmlFor="buyer-email" className="block text-xs font-semibold text-[#102A43] mb-1">
                      E-mail *
                    </label>
                    <input
                      id="buyer-email"
                      type="email"
                      required
                      value={buyerEmail}
                      onChange={(e) => setBuyerEmail(e.target.value)}
                      placeholder="compras@empresa.com.br"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                  <div>
                    <label htmlFor="buyer-phone" className="block text-xs font-semibold text-[#102A43] mb-1">
                      Telefone / WhatsApp *
                    </label>
                    <input
                      id="buyer-phone"
                      type="tel"
                      inputMode="tel"
                      required
                      value={buyerPhone}
                      onChange={(e) => setBuyerPhone(formatPhoneBR(e.target.value))}
                      placeholder="(00) 00000-0000"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3.5 text-sm font-mono-num text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Payment Conditions, Notes & Confirm */}
        <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-20">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 space-y-5">
            <div>
              <h2 className="text-base font-bold text-[#102A43] flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-[#F59E0B]" />
                <span>Condição de Pagamento (ERP)</span>
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {customer
                  ? 'Opções comerciais autorizadas para o seu cadastro.'
                  : 'Escolha a condição de pagamento desejada para este pedido.'}
              </p>

              <div className="mt-3 space-y-2">
                {paymentConditions.map((cond) => {
                  const selected = effectiveConditionId === cond.id;
                  return (
                    <label
                      key={cond.id}
                      className={`flex items-center justify-between gap-3 rounded-xl border p-3.5 cursor-pointer transition-colors ${
                        selected
                          ? 'border-[#102A43] bg-[#F4F6F8]'
                          : 'border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="radio"
                          name="paymentCondition"
                          checked={selected}
                          onChange={() => setSelectedConditionId(cond.id)}
                          className="w-4 h-4 accent-[#102A43]"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-[#102A43] truncate">
                            {cond.name}
                          </div>
                          <div className="text-xs text-slate-500">
                            {cond.installments > 1
                              ? `${cond.installments}x de ${formatBRL(subtotal / cond.installments)}`
                              : cond.type === 'avista'
                                ? 'Pagamento à vista'
                                : `Vencimento em ${cond.firstDueDays} dias`}
                          </div>
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="order-notes" className="block text-sm font-semibold text-[#102A43] mb-1.5">
                Observações do pedido
              </label>
              <textarea
                id="order-notes"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Horário de recebimento, transportadora preferencial, número do pedido de compra interno..."
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-[#102A43] focus:outline-none focus:border-[#102A43]"
              />
            </div>

            <div className="pt-4 border-t border-slate-200 space-y-2 text-sm">
              <div className="flex items-center justify-between text-slate-600">
                <span>Subtotal dos produtos</span>
                <span className="font-mono-num">{formatBRL(subtotal)}</span>
              </div>
              <div className="flex items-center justify-between text-lg font-bold text-[#102A43] pt-2 border-t border-slate-100">
                <span>Total do Pedido</span>
                <span className="font-mono-num">{formatBRL(subtotal)}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSubmitOrder}
              disabled={submitting}
              className="w-full min-h-[52px] rounded-xl bg-[#F59E0B] text-[#102A43] font-extrabold text-sm tracking-wide hover:bg-[#D97706] disabled:opacity-50 transition-colors flex items-center justify-center gap-2 shadow-sm cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span>{submitting ? 'TRANSMITINDO AO VHSYS...' : 'ENVIAR PEDIDO'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
