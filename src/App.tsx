import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Building2,
  Check,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Search,
  Settings,
  ShoppingCart,
  Store,
  User,
  X,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { apiRequest, setSessionToken } from './lib/apiClient.ts';
import { auth, logOutFirebase } from './lib/firebase.ts';
import { formatBRL, onlyDigits, sanitizeExternalUrl } from './lib/validators.ts';
import type {
  Banner,
  BootstrapPayload,
  CartItem,
  CatalogProduct,
  CustomerProfile,
  OrderDTO,
} from './types.ts';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import { SafeImage } from './components/SafeImage.tsx';
import { BannerCarousel } from './components/BannerCarousel.tsx';
import { ProductDetailModal } from './components/ProductDetailModal.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { CartCheckoutView } from './components/CartCheckoutView.tsx';
import { CustomerAccountView } from './components/CustomerAccountView.tsx';
import { AdminPanel } from './components/AdminPanel.tsx';

type AppView = 'catalog' | 'cart' | 'account' | 'admin';

const CART_STORAGE_KEY = 'vertice_b2b_cart_v1';

export default function App() {
  const [view, setView] = useState<AppView>('catalog');
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  // Catalog state
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [sortBy, setSortBy] = useState<'name_asc' | 'name_desc' | 'price_asc' | 'price_desc'>('name_asc');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalProducts, setTotalProducts] = useState(0);
  const [priceVisible, setPriceVisible] = useState(true);

  // Modals & UI feedback
  const [selectedProduct, setSelectedProduct] = useState<CatalogProduct | null>(null);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register' | null>(null);
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  const [addedProductId, setAddedProductId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const catalogSectionRef = useRef<HTMLDivElement | null>(null);

  // Cart persisted locally (product data + quantities, zero sensitive tokens)
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem(CART_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as CartItem[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage errors
    }
  }, [cart]);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
      setPage(1);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const fetchBootstrap = useCallback(async () => {
    try {
      setBootError(null);
      const data = await apiRequest<BootstrapPayload>('/api/bootstrap');
      setBootstrap(data);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Erro ao conectar ao servidor.');
    }
  }, []);

  const fetchProducts = useCallback(
    async (targetPage: number, append: boolean) => {
      setLoadingProducts(true);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          limit: '12',
          sort: sortBy,
        });
        if (debouncedQuery.trim()) params.set('q', debouncedQuery.trim());
        if (selectedCategoryId) params.set('categoryId', String(selectedCategoryId));
        if (onlyInStock) params.set('inStock', 'true');

        const res = await apiRequest<{
          items: CatalogProduct[];
          pagination: { page: number; totalPages: number; total: number };
          priceVisible: boolean;
        }>(`/api/catalog/products?${params.toString()}`);

        setProducts((prev) => (append ? [...prev, ...res.items] : res.items));
        setPage(res.pagination.page);
        setTotalPages(res.pagination.totalPages);
        setTotalProducts(res.pagination.total);
        setPriceVisible(res.priceVisible);
      } catch (err) {
        console.error('Error loading products:', err);
      } finally {
        setLoadingProducts(false);
      }
    },
    [debouncedQuery, selectedCategoryId, onlyInStock, sortBy]
  );

  // Sync Firebase Auth state changes automatically
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, () => {
      fetchBootstrap();
    });
    return () => unsub();
  }, [fetchBootstrap]);

  useEffect(() => {
    fetchProducts(1, false);
  }, [fetchProducts, bootstrap?.actor.customer?.id, bootstrap?.actor.customer?.priceTableId, bootstrap?.actor.role]);

  const handleAddToCart = (product: CatalogProduct, quantity = Math.max(1, product.minQty)) => {
    if (product.unitPrice === null) {
      setAuthModalMode('login');
      return;
    }
    const maxStock =
      product.hasReliableStock && product.stockQty !== null ? product.stockQty : 99999;
    if (maxStock <= 0) {
      showToast('Produto indisponível no estoque.');
      return;
    }

    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === product.id);
      if (idx >= 0) {
        const updated = [...prev];
        const nextQty = Math.min(maxStock, updated[idx].quantity + quantity);
        updated[idx] = { product, quantity: nextQty };
        return updated;
      }
      return [...prev, { product, quantity: Math.max(product.minQty, Math.min(maxStock, quantity)) }];
    });

    setAddedProductId(product.id);
    window.setTimeout(() => setAddedProductId(null), 1100);
    showToast(`${product.name.slice(0, 36)} adicionado ao pedido.`);
  };

  const handleUpdateCartQty = (productId: number, qty: number) => {
    setCart((prev) =>
      prev.map((item) => (item.product.id === productId ? { ...item, quantity: qty } : item))
    );
  };

  const handleRemoveCartItem = (productId: number) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const handleOpenProduct = (product: CatalogProduct) => {
    setSelectedProduct(product);
    if (product.vhsysId && !product.imageUrl) {
      apiRequest<{ product: CatalogProduct }>(`/api/catalog/products/${product.id}`)
        .then((res) => {
          if (res.product?.imageUrl) {
            setSelectedProduct((curr) => (curr && curr.id === res.product.id ? res.product : curr));
            setProducts((prev) =>
              prev.map((item) =>
                item.id === res.product.id
                  ? { ...item, imageUrl: res.product.imageUrl, galleryUrls: res.product.galleryUrls }
                  : item
              )
            );
          }
        })
        .catch(() => {
          // ignore lazy hydration failure
        });
    }
  };

  const handleBannerClick = async (banner: Banner) => {
    if (banner.linkType === 'category') {
      const catId = Number(banner.linkTarget);
      setSelectedCategoryId(Number.isInteger(catId) && catId > 0 ? catId : null);
      catalogSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
    } else if (banner.linkType === 'product') {
      const pid = Number(banner.linkTarget);
      if (Number.isInteger(pid) && pid > 0) {
        try {
          const res = await apiRequest<{ product: CatalogProduct }>(`/api/catalog/products/${pid}`);
          setSelectedProduct(res.product);
        } catch {
          showToast('Produto não encontrado no catálogo.');
        }
      }
    } else if (banner.linkType === 'external') {
      const safeUrl = sanitizeExternalUrl(banner.linkTarget);
      if (safeUrl) {
        const link = document.createElement('a');
        link.href = safeUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.click();
      }
    }
  };

  const handleRepeatOrder = async (order: OrderDTO) => {
    let added = 0;
    for (const item of order.items) {
      if (!item.productId) continue;
      try {
        const res = await apiRequest<{ product: CatalogProduct }>(
          `/api/catalog/products/${item.productId}`
        );
        if (res.product.unitPrice !== null) {
          handleAddToCart(res.product, item.quantity);
          added++;
        }
      } catch {
        // skip inactive/removed items
      }
    }
    if (added > 0) {
      setView('cart');
      showToast(`${added} item(ns) recarregados no carrinho.`);
    } else {
      showToast('Os itens deste pedido não estão disponíveis no catálogo atual.');
    }
  };

  const handleLogout = async () => {
    setSessionToken(null);
    try {
      await logOutFirebase();
    } catch {
      // ignore if not firebase-signed-in
    }
    await fetchBootstrap();
    setView('catalog');
    showToast('Sessão encerrada.');
  };

  const cartItemCount = useMemo(
    () => cart.reduce((acc, i) => acc + i.quantity, 0),
    [cart]
  );

  // Full Admin Environment (Independent)
  if (view === 'admin') {
    return (
      <>
        <AdminPanel
          isAdmin={bootstrap?.actor.role === 'admin'}
          actorEmail={bootstrap?.actor.email ?? null}
          categories={bootstrap?.categories ?? []}
          onBackToCatalog={() => setView('catalog')}
          onRefreshBootstrap={fetchBootstrap}
          onLogout={handleLogout}
        />
        <OfflineIndicator />
      </>
    );
  }

  const supplier = bootstrap?.supplier;
  const customer = bootstrap?.actor.customer ?? null;

  return (
    <div className="min-h-screen flex flex-col bg-white text-[#334155]">
      {/* Top Bar (3-zone contract, 56px mobile / 68px desktop, Deep Navy #102A43) */}
      <header className="sticky top-0 z-30 bg-[#102A43] text-white border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Supplier Brand Logo + Name */}
          <button
            type="button"
            onClick={() => setView('catalog')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
          >
            {supplier?.logoUrl ? (
              <img
                src={supplier.logoUrl}
                alt={supplier.companyName}
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg object-contain bg-white p-1 shrink-0"
              />
            ) : (
              <span className="w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-[#F59E0B] text-[#102A43] font-extrabold text-base flex items-center justify-center shrink-0">
                {(supplier?.companyName || 'V').slice(0, 1)}
              </span>
            )}
            <span className="font-display font-bold text-base sm:text-lg tracking-tight text-white truncate max-w-[175px] sm:max-w-[260px]">
              {supplier?.companyName || 'Vértice B2B'}
            </span>
          </button>

          {/* Zone 2: Clean Single-Line Nav Links (Desktop) */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-200">
            <button
              type="button"
              onClick={() => setView('catalog')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'catalog' ? 'text-[#F59E0B] font-semibold' : ''
              }`}
            >
              Catálogo
            </button>
            <button
              type="button"
              onClick={() => setView('account')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'account' ? 'text-[#F59E0B] font-semibold' : ''
              }`}
            >
              Área do Cliente
            </button>
            <a
              href="#institucional"
              onClick={() => setView('catalog')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Empresa
            </a>
            <button
              type="button"
              onClick={() => setView('admin')}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Painel Admin
            </button>
          </nav>

          {/* Zone 3: Interactive Search, Account, Cart & PWA Install */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setView('catalog');
                setShowMobileSearch((prev) => !prev);
              }}
              aria-label="Pesquisar produtos"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              <Search className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => (customer || bootstrap?.actor.authenticated ? setView('account') : setAuthModalMode('login'))}
              aria-label="Conta do cliente"
              className="hidden sm:inline-flex min-h-[44px] px-3 items-center gap-2 rounded-xl text-sm font-medium text-slate-200 hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <User className="w-4 h-4 shrink-0" />
              <span className="max-w-[120px] truncate">
                {customer ? customer.tradeName : bootstrap?.actor.authenticated ? 'Minha Conta' : 'Entrar'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setView('cart')}
              aria-label="Abrir carrinho de pedidos"
              className="relative min-h-[44px] px-3 sm:px-3.5 rounded-xl bg-[#F59E0B] text-[#102A43] font-bold text-sm hover:bg-[#D97706] transition-colors inline-flex items-center gap-2 whitespace-nowrap cursor-pointer"
            >
              <ShoppingCart className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">Pedido</span>
              <span className="font-mono-num text-xs bg-[#102A43] text-white rounded-md px-1.5 py-0.5 min-w-[22px] text-center">
                {cartItemCount}
              </span>
            </button>

            <div className="hidden lg:block">
              <PWAInstallButton compact />
            </div>
          </div>
        </div>

        {/* Expandable Quick Search Bar */}
        {showMobileSearch && view === 'catalog' && (
          <div className="bg-[#0B1E30] border-t border-white/10 px-4 py-3">
            <div className="max-w-3xl mx-auto relative flex items-center">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5" />
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nome, código SKU ou referência..."
                className="w-full min-h-[44px] rounded-xl bg-white pl-10 pr-10 text-sm text-[#102A43] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Limpar busca"
                  className="absolute right-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Boot Error Banner */}
      {bootError && (
        <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 pt-4">
          <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-800 flex items-center justify-between gap-4">
            <span>{bootError}</span>
            <button
              type="button"
              onClick={fetchBootstrap}
              className="text-xs font-bold underline cursor-pointer shrink-0"
            >
              Tentar novamente
            </button>
          </div>
        </div>
      )}

      {/* MAIN VIEWS */}
      <main className="flex-1">
        {view === 'catalog' && (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-8 pb-24 md:pb-14">
            {/* Hero Banner Carousel */}
            {bootstrap && bootstrap.banners.length > 0 && (
              <BannerCarousel banners={bootstrap.banners} onBannerClick={handleBannerClick} />
            )}

            {/* Mobile PWA Install Prompt Strip (only renders when installable / iOS) */}
            <div className="lg:hidden flex items-center justify-end">
              <PWAInstallButton compact />
            </div>

            {/* Search, Categories & Filters */}
            <section ref={catalogSectionRef} className="space-y-4">
              <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
                <div className="relative flex-1 max-w-xl">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Pesquisar produto por nome, código ou referência..."
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white pl-10 pr-4 text-sm text-[#102A43] placeholder:text-slate-400 focus:outline-none focus:border-[#102A43] focus:ring-2 focus:ring-[#102A43]/10"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setOnlyInStock(!onlyInStock)}
                    className={`min-h-[44px] px-3.5 rounded-xl border text-xs sm:text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      onlyInStock
                        ? 'bg-[#102A43] text-white border-[#102A43]'
                        : 'bg-white text-[#334155] border-slate-300 hover:bg-[#F4F6F8]'
                    }`}
                  >
                    Somente disponíveis
                  </button>

                  <div className="relative inline-flex items-center">
                    <ArrowUpDown className="w-3.5 h-3.5 text-slate-500 absolute left-3 pointer-events-none" />
                    <select
                      aria-label="Ordenar produtos"
                      value={sortBy}
                      onChange={(e) =>
                        setSortBy(e.target.value as 'name_asc' | 'name_desc' | 'price_asc' | 'price_desc')
                      }
                      className="min-h-[44px] pl-8 pr-8 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-medium text-[#102A43] focus:outline-none focus:border-[#102A43]"
                    >
                      <option value="name_asc">Nome (A–Z)</option>
                      <option value="name_desc">Nome (Z–A)</option>
                      <option value="price_asc">Menor preço</option>
                      <option value="price_desc">Maior preço</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Horizontal Category Selector */}
              <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId(null)}
                  className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    selectedCategoryId === null
                      ? 'bg-[#102A43] text-white'
                      : 'bg-[#F4F6F8] text-[#334155] hover:bg-slate-200/80'
                  }`}
                >
                  Todas as categorias
                </button>
                {(bootstrap?.categories ?? []).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategoryId(cat.id)}
                    className={`min-h-[40px] px-4 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      selectedCategoryId === cat.id
                        ? 'bg-[#102A43] text-white'
                        : 'bg-[#F4F6F8] text-[#334155] hover:bg-slate-200/80'
                    }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>

              {/* Results Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-500">
                <span className="font-mono-num">
                  {totalProducts} {totalProducts === 1 ? 'produto encontrado' : 'produtos encontrados'}
                </span>
                {customer && (
                  <span>
                    Tabela aplicada: <strong className="text-[#102A43]">{customer.priceTableName || 'Padrão'}</strong>
                  </span>
                )}
                {!priceVisible && (
                  <button
                    type="button"
                    onClick={() => setAuthModalMode('login')}
                    className="inline-flex items-center gap-1.5 text-[#102A43] font-semibold underline cursor-pointer"
                  >
                    <Lock className="w-3.5 h-3.5 text-[#F59E0B]" />
                    <span>Entre com seu CNPJ para visualizar preços</span>
                  </button>
                )}
              </div>
            </section>

            {/* Product Grid */}
            <section aria-label="Vitrine de produtos">
              {loadingProducts && products.length === 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 sm:gap-6">
                  {Array.from({ length: 8 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl border border-slate-200 bg-white overflow-hidden animate-pulse"
                    >
                      <div className="aspect-[4/3] bg-[#F4F6F8]" />
                      <div className="p-4 space-y-3">
                        <div className="h-3 w-24 bg-slate-200 rounded" />
                        <div className="h-5 w-full bg-slate-200 rounded" />
                        <div className="h-4 w-2/3 bg-slate-100 rounded" />
                        <div className="h-10 w-full bg-slate-200 rounded-xl mt-4" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : products.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-[#F4F6F8]/50 p-12 text-center">
                  <p className="text-base font-bold text-[#102A43]">Nenhum produto encontrado</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Tente limpar os filtros ou buscar por outro código ou referência.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSelectedCategoryId(null);
                      setOnlyInStock(false);
                    }}
                    className="mt-4 min-h-[44px] px-5 rounded-xl bg-[#102A43] text-white text-sm font-semibold cursor-pointer"
                  >
                    Limpar filtros
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 sm:gap-6">
                    {products.map((product) => {
                      const outOfStock =
                        product.hasReliableStock &&
                        product.stockQty !== null &&
                        product.stockQty <= 0;
                      const justAdded = addedProductId === product.id;

                      return (
                        <article
                          key={product.id}
                          className="group rounded-2xl border border-slate-200 bg-white overflow-hidden flex flex-col transition-transform duration-200 hover:-translate-y-0.5 hover:shadow-md"
                        >
                          <button
                            type="button"
                            onClick={() => handleOpenProduct(product)}
                            className="aspect-[4/3] w-full bg-white border-b border-slate-100 overflow-hidden cursor-pointer block text-left"
                          >
                            <SafeImage
                              src={product.imageUrl}
                              alt={product.name}
                              className="w-full h-full object-contain object-center p-3 bg-white transition-transform duration-300 group-hover:scale-[1.03]"
                            />
                          </button>

                          <div className="p-4 flex-1 flex flex-col">
                            {/* Clean Unboxed Metadata (Zero Pills) */}
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                              {product.categoryName && (
                                <>
                                  <span className="truncate">{product.categoryName}</span>
                                  <span aria-hidden="true">·</span>
                                </>
                              )}
                              <span className="font-mono-num shrink-0">{product.sku}</span>
                            </div>

                            <h3 className="mt-1.5 text-sm sm:text-[15px] font-bold text-[#102A43] leading-snug line-clamp-2 min-h-[2.6rem]">
                              <button
                                type="button"
                                onClick={() => handleOpenProduct(product)}
                                className="text-left hover:text-[#D97706] transition-colors cursor-pointer"
                              >
                                {product.name}
                              </button>
                            </h3>

                            <p className="mt-1.5 text-xs text-slate-600 line-clamp-2 leading-relaxed">
                              {product.shortDescription}
                            </p>

                            <div className="mt-auto pt-4">
                              {/* Price & Stock */}
                              <div className="pb-3 border-b border-slate-100">
                                {product.unitPrice !== null ? (
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="text-lg font-bold text-[#102A43] font-mono-num">
                                      {formatBRL(product.unitPrice)}
                                    </span>
                                    <span className="text-[11px] text-slate-500 font-mono-num">
                                      / {product.unit}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="text-xs font-semibold text-[#102A43] flex items-center gap-1.5">
                                    <Lock className="w-3.5 h-3.5 text-[#F59E0B]" />
                                    <span>Preço restrito a clientes</span>
                                  </div>
                                )}

                                <div className="mt-1 text-[11px]">
                                  {product.hasReliableStock && product.stockQty !== null ? (
                                    outOfStock ? (
                                      <span className="text-red-700 font-medium">Indisponível</span>
                                    ) : (
                                      <span className="text-emerald-700 font-medium font-mono-num">
                                        {product.stockQty} {product.unit} disponíveis
                                      </span>
                                    )
                                  ) : (
                                    <span className="text-slate-500">{product.packInfo}</span>
                                  )}
                                </div>
                              </div>

                              {/* Action Buttons */}
                              <div className="mt-3 grid grid-cols-2 gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenProduct(product)}
                                  className="min-h-[42px] px-2.5 rounded-xl border border-slate-300 text-xs font-semibold text-[#102A43] hover:bg-[#F4F6F8] transition-colors whitespace-nowrap cursor-pointer"
                                >
                                  Ver produto
                                </button>
                                <button
                                  type="button"
                                  disabled={outOfStock}
                                  onClick={() => handleAddToCart(product)}
                                  className="min-h-[42px] px-2.5 rounded-xl bg-[#F59E0B] text-[#102A43] text-xs font-bold hover:bg-[#D97706] disabled:opacity-45 transition-colors inline-flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                                >
                                  {justAdded ? (
                                    <>
                                      <Check className="w-3.5 h-3.5" />
                                      <span>Adicionado</span>
                                    </>
                                  ) : (
                                    <span>{outOfStock ? 'Esgotado' : 'Adicionar'}</span>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>

                  {/* Progressive Load More */}
                  {page < totalPages && (
                    <div className="mt-8 flex justify-center">
                      <button
                        type="button"
                        disabled={loadingProducts}
                        onClick={() => fetchProducts(page + 1, true)}
                        className="min-h-[48px] px-7 rounded-xl border border-[#102A43] text-[#102A43] font-semibold text-sm hover:bg-[#102A43] hover:text-white transition-colors cursor-pointer"
                      >
                        {loadingProducts ? 'Carregando mais produtos...' : 'Carregar mais produtos'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
        )}

        {view === 'cart' && supplier && (
          <CartCheckoutView
            items={cart}
            customer={customer}
            supplier={supplier}
            paymentConditions={bootstrap?.paymentConditions ?? []}
            onUpdateQty={handleUpdateCartQty}
            onRemoveItem={handleRemoveCartItem}
            onClearCart={() => setCart([])}
            onContinueShopping={() => setView('catalog')}
            onOpenAuth={(mode) => setAuthModalMode(mode || 'login')}
            onOrderCreated={() => showToast('Pedido registrado com sucesso!')}
          />
        )}

        {view === 'account' && supplier && (
          <CustomerAccountView
            customer={customer}
            actorEmail={bootstrap?.actor.email ?? null}
            supplier={supplier}
            onProfileUpdated={() => fetchBootstrap()}
            onRepeatOrder={handleRepeatOrder}
            onLogout={handleLogout}
            onOpenAuth={(mode) => setAuthModalMode(mode || 'login')}
          />
        )}
      </main>

      {/* Institutional Footer */}
      {supplier && view === 'catalog' && (
        <footer id="institucional" className="bg-[#102A43] text-slate-200 border-t border-white/10 pb-20 md:pb-8">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-white font-display font-bold text-lg">
                <Building2 className="w-5 h-5 text-[#F59E0B]" />
                <span>{supplier.companyName}</span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">{supplier.aboutText}</p>
              <div className="text-xs text-slate-400 font-mono-num pt-1">
                {supplier.legalName} · CNPJ {supplier.cnpj}
              </div>
            </div>

            <div className="space-y-2.5 text-xs">
              <h3 className="text-sm font-bold text-white">Atendimento Comercial</h3>
              <div className="flex items-center gap-2">
                <Phone className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span className="font-mono-num">{supplier.phone}</span>
              </div>
              <div className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-[#F59E0B] shrink-0" />
                <span>{supplier.email}</span>
              </div>
              <div className="flex items-start gap-2">
                <MapPin className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                <span>{supplier.address}</span>
              </div>
              <a
                href={`https://wa.me/${onlyDigits(supplier.whatsapp)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Falar no WhatsApp</span>
              </a>
            </div>

            <div className="space-y-2.5 text-xs">
              <h3 className="text-sm font-bold text-white">Acesso & Privacidade</h3>
              <p className="text-slate-300 leading-relaxed line-clamp-4">
                {supplier.privacyPolicyText}
              </p>
              <div className="pt-2 flex flex-wrap gap-4">
                <button
                  type="button"
                  onClick={() => setView('admin')}
                  className="text-[#F59E0B] font-semibold hover:underline cursor-pointer"
                >
                  Painel Administrativo
                </button>
                {supplier.socialLinks?.instagram && (
                  <a
                    href={supplier.socialLinks.instagram}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white underline"
                  >
                    Instagram
                  </a>
                )}
                {supplier.socialLinks?.linkedin && (
                  <a
                    href={supplier.socialLinks.linkedin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-white underline"
                  >
                    LinkedIn
                  </a>
                )}
              </div>
            </div>
          </div>
        </footer>
      )}

      {/* Mobile Bottom Navigation Bar (56px height, thumb-zone ergonomics) */}
      <nav
        aria-label="Navegação principal mobile"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe"
      >
        <div className="grid grid-cols-4 h-14 items-center">
          {[
            { id: 'catalog' as AppView, label: 'Catálogo', icon: Store },
            { id: 'cart' as AppView, label: 'Pedido', icon: ShoppingCart, badge: cartItemCount },
            { id: 'account' as AppView, label: 'Conta', icon: User },
            { id: 'admin' as AppView, label: 'Admin', icon: Settings },
          ].map((tabItem) => {
            const Icon = tabItem.icon;
            const active = view === tabItem.id;
            return (
              <button
                key={tabItem.id}
                type="button"
                onClick={() => {
                  if (tabItem.id === 'account' && !customer && !bootstrap?.actor.authenticated) {
                    setAuthModalMode('login');
                  } else {
                    setView(tabItem.id);
                  }
                }}
                className={`relative h-full flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
                  active ? 'text-[#102A43]' : 'text-slate-500'
                }`}
              >
                <div className="relative">
                  <Icon className={`w-5 h-5 ${active ? 'text-[#F59E0B]' : ''}`} />
                  {typeof tabItem.badge === 'number' && tabItem.badge > 0 && (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#102A43] text-white text-[10px] font-mono-num font-bold flex items-center justify-center">
                      {tabItem.badge}
                    </span>
                  )}
                </div>
                <span className={`text-[10px] ${active ? 'font-bold text-[#102A43]' : 'font-medium'}`}>
                  {tabItem.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Product Detail Overlay */}
      {selectedProduct && (
        <ProductDetailModal
          product={selectedProduct}
          onClose={() => setSelectedProduct(null)}
          onAddToCart={handleAddToCart}
          onOpenAuth={() => {
            setSelectedProduct(null);
            setAuthModalMode('login');
          }}
        />
      )}

      {/* Auth Modal */}
      {authModalMode && supplier && (
        <AuthModal
          initialMode={authModalMode}
          privacyPolicyText={supplier.privacyPolicyText}
          onClose={() => setAuthModalMode(null)}
          onAuthenticated={async () => {
            await fetchBootstrap();
            showToast('Autenticação concluída!');
          }}
        />
      )}

      {/* Subtle Toast Feedback */}
      {toast && (
        <div
          role="status"
          className="fixed top-20 right-4 z-50 rounded-xl bg-[#102A43] text-white px-4 py-2.5 text-xs font-medium shadow-lg border border-white/10"
        >
          {toast}
        </div>
      )}

      <OfflineIndicator />
    </div>
  );
}
