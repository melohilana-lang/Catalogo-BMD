import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Lock, Minus, Plus, ShoppingCart, Package } from 'lucide-react';
import type { CatalogProduct } from '../types.ts';
import { formatBRL } from '../lib/validators.ts';
import { SafeImage } from './SafeImage.tsx';

interface ProductDetailModalProps {
  product: CatalogProduct;
  onClose: () => void;
  onAddToCart: (product: CatalogProduct, quantity: number) => void;
  onOpenAuth: () => void;
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = ({
  product,
  onClose,
  onAddToCart,
  onOpenAuth,
}) => {
  const gallery = product.galleryUrls.length > 0 ? product.galleryUrls : product.imageUrl ? [product.imageUrl] : [];
  const [selectedImage, setSelectedImage] = useState<string | null>(gallery[0] ?? null);
  const [qty, setQty] = useState<number>(Math.max(1, product.minQty));
  const [addedFeedback, setAddedFeedback] = useState(false);

  useEffect(() => {
    setSelectedImage(gallery[0] ?? null);
    setQty(Math.max(1, product.minQty));
  }, [product.id, product.imageUrl, product.galleryUrls.length]);

  const outOfStock = product.hasReliableStock && product.stockQty !== null && product.stockQty <= 0;
  const maxStock = product.hasReliableStock && product.stockQty !== null ? product.stockQty : 99999;

  const handleQtyChange = (next: number) => {
    const clamped = Math.max(product.minQty, Math.min(maxStock, next));
    setQty(clamped);
  };

  const handleAdd = () => {
    if (outOfStock || product.unitPrice === null) return;
    onAddToCart(product, qty);
    setAddedFeedback(true);
    window.setTimeout(() => setAddedFeedback(false), 1600);
  };

  return (
    <div className="fixed inset-0 z-50 bg-white overflow-y-auto">
      {/* Top sticky bar */}
      <div className="sticky top-0 z-20 bg-[#102A43] text-white px-4 sm:px-6 h-14 flex items-center justify-between gap-4 border-b border-white/10">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-2 text-sm font-medium text-white hover:text-[#F59E0B] min-h-[44px] pr-3 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ArrowLeft className="w-5 h-5" />
          <span>Voltar ao catálogo</span>
        </button>
        <span className="font-mono-num text-xs text-slate-300 truncate">{product.sku}</span>
      </div>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 pb-28 sm:pb-12">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* Left: Gallery */}
          <div className="lg:col-span-6 space-y-3">
            <div className="aspect-[4/3] w-full rounded-2xl overflow-hidden bg-white border border-slate-200/80">
              <SafeImage
                src={selectedImage}
                alt={product.name}
                className="w-full h-full object-contain object-center p-4 bg-white"
              />
            </div>

            {gallery.length > 1 && (
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar">
                {gallery.map((url, i) => (
                  <button
                    key={`${url}-${i}`}
                    type="button"
                    onClick={() => setSelectedImage(url)}
                    className={`w-20 h-16 rounded-xl overflow-hidden bg-white border-2 shrink-0 transition-colors cursor-pointer ${
                      selectedImage === url ? 'border-[#F59E0B]' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <SafeImage
                      src={url}
                      alt={`${product.name} - imagem ${i + 1}`}
                      className="w-full h-full object-contain object-center p-1 bg-white"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Right: Contiguous Purchase Module */}
          <div className="lg:col-span-6 flex flex-col">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              {product.categoryName && <span className="font-medium text-[#102A43]">{product.categoryName}</span>}
              {product.categoryName && <span aria-hidden="true">·</span>}
              <span className="font-mono-num">Cód. {product.sku}</span>
              {product.reference && product.reference !== product.sku && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">Ref. {product.reference}</span>
                </>
              )}
            </div>

            <h1 className="mt-2.5 text-2xl sm:text-3xl font-bold text-[#102A43] leading-tight">
              {product.name}
            </h1>

            {/* Price & Commercial Table Info */}
            <div className="mt-5 py-5 border-y border-slate-200">
              {product.unitPrice !== null ? (
                <div>
                  <div className="flex items-baseline gap-2.5">
                    <span className="text-3xl font-bold text-[#102A43] font-mono-num">
                      {formatBRL(product.unitPrice)}
                    </span>
                    <span className="text-sm text-slate-500">/ {product.unit}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    <span>Preço oficial ({product.priceTableName || 'Tabela Comercial'})</span>
                    <span aria-hidden="true">·</span>
                    <span>Valor unitário fixo pelo ERP</span>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 text-sm text-[#102A43] font-medium">
                    <Lock className="w-4 h-4 text-[#F59E0B] shrink-0" />
                    <span>Faça login com seu CNPJ aprovado para consultar os preços da sua tabela.</span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenAuth}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#102A43] text-white text-sm font-semibold hover:bg-[#1a3a5c] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Entrar / Cadastrar
                  </button>
                </div>
              )}
            </div>

            {/* Packaging & Stock Info */}
            <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="p-3.5 rounded-xl bg-[#F4F6F8]">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5" />
                  <span>Unidade / Embalagem</span>
                </div>
                <div className="mt-1 font-semibold text-[#102A43]">
                  {product.unit} — {product.packInfo}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-[#F4F6F8]">
                <div className="text-xs text-slate-500">Disponibilidade</div>
                <div className="mt-1 font-semibold">
                  {product.hasReliableStock && product.stockQty !== null ? (
                    outOfStock ? (
                      <span className="text-red-700">Indisponível no momento</span>
                    ) : (
                      <span className="text-emerald-700 font-mono-num">
                        {product.stockQty} {product.unit} em estoque
                      </span>
                    )
                  ) : (
                    <span className="text-[#102A43]">Sob consulta comercial</span>
                  )}
                </div>
              </div>
            </div>

            {/* Quantity & Add to Cart (Desktop inline) */}
            {product.unitPrice !== null && (
              <div className="mt-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <label htmlFor="pdp-qty" className="block text-sm font-semibold text-[#102A43]">
                      Quantidade ({product.unit})
                    </label>
                    {product.minQty > 1 && (
                      <span className="text-xs text-slate-500">
                        Pedido mínimo: {product.minQty} {product.unit}
                      </span>
                    )}
                  </div>

                  <div className="inline-flex items-center rounded-xl border border-slate-300 bg-white overflow-hidden">
                    <button
                      type="button"
                      onClick={() => handleQtyChange(qty - 1)}
                      disabled={qty <= product.minQty || outOfStock}
                      aria-label="Diminuir quantidade"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#102A43] hover:bg-[#F4F6F8] disabled:opacity-40 cursor-pointer"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <input
                      id="pdp-qty"
                      type="number"
                      min={product.minQty}
                      max={maxStock}
                      value={qty}
                      onChange={(e) => handleQtyChange(parseInt(e.target.value, 10) || product.minQty)}
                      className="w-16 text-center font-mono-num font-semibold text-[#102A43] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleQtyChange(qty + 1)}
                      disabled={qty >= maxStock || outOfStock}
                      aria-label="Aumentar quantidade"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#102A43] hover:bg-[#F4F6F8] disabled:opacity-40 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="hidden sm:flex items-center justify-between gap-4 pt-2">
                  <div>
                    <div className="text-xs text-slate-500">Subtotal deste item</div>
                    <div className="text-xl font-bold text-[#102A43] font-mono-num">
                      {formatBRL(product.unitPrice * qty)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleAdd}
                    disabled={outOfStock}
                    className="flex-1 max-w-xs min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#F59E0B] px-6 py-3 text-sm font-bold text-[#102A43] hover:bg-[#D97706] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {addedFeedback ? (
                      <>
                        <Check className="w-5 h-5" />
                        <span>Adicionado ao carrinho</span>
                      </>
                    ) : (
                      <>
                        <ShoppingCart className="w-5 h-5" />
                        <span>{outOfStock ? 'Sem estoque' : 'Adicionar ao carrinho'}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Full Description */}
            <div className="mt-8 pt-6 border-t border-slate-200">
              <h2 className="text-base font-bold text-[#102A43]">Descrição técnica</h2>
              <p className="mt-2.5 text-sm sm:text-base text-[#334155] leading-relaxed whitespace-pre-line">
                {product.fullDescription || product.shortDescription}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Sticky Mobile Bottom CTA Bar */}
      {product.unitPrice !== null && (
        <div className="sm:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-slate-200 px-4 py-3 pb-safe flex items-center justify-between gap-3 shadow-lg">
          <div className="min-w-0">
            <div className="text-[11px] text-slate-500">Subtotal ({qty} {product.unit})</div>
            <div className="text-base font-bold text-[#102A43] font-mono-num truncate">
              {formatBRL(product.unitPrice * qty)}
            </div>
          </div>
          <button
            type="button"
            onClick={handleAdd}
            disabled={outOfStock}
            className="min-h-[48px] px-5 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm inline-flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {addedFeedback ? <Check className="w-4 h-4" /> : <ShoppingCart className="w-4 h-4" />}
            <span>{addedFeedback ? 'Adicionado' : outOfStock ? 'Indisponível' : 'Adicionar'}</span>
          </button>
        </div>
      )}
    </div>
  );
};
