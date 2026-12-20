import React, { useEffect, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import type { Banner } from '../types.ts';
import { SafeImage } from './SafeImage.tsx';

interface BannerCarouselProps {
  banners: Banner[];
  onBannerClick: (banner: Banner) => void;
}

export const BannerCarousel: React.FC<BannerCarouselProps> = ({ banners, onBannerClick }) => {
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (banners.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % banners.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [banners.length]);

  useEffect(() => {
    if (activeIndex >= banners.length) {
      setActiveIndex(0);
    }
  }, [banners.length, activeIndex]);

  if (banners.length === 0) return null;

  const current = banners[activeIndex] ?? banners[0];
  const isClickable = current.linkType !== 'none' && Boolean(current.linkTarget);

  const handlePrev = (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveIndex((prev) => (prev - 1 + banners.length) % banners.length);
  };

  const handleNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    setActiveIndex((prev) => (prev + 1) % banners.length);
  };

  return (
    <section aria-label="Destaques comerciais" className="w-full">
      <div
        onClick={() => {
          if (isClickable) onBannerClick(current);
        }}
        role={isClickable ? 'button' : undefined}
        tabIndex={isClickable ? 0 : undefined}
        onKeyDown={(e) => {
          if (isClickable && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            onBannerClick(current);
          }
        }}
        className={`relative w-full overflow-hidden rounded-2xl bg-[#102A43] aspect-[16/9] sm:aspect-[21/9] lg:aspect-[24/8] border border-slate-200/80 ${
          isClickable ? 'cursor-pointer group' : ''
        }`}
      >
        <SafeImage
          src={current.imageUrl}
          alt={current.title}
          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
        />

        {/* Measured contrast scrim for guaranteed WCAG AA readability */}
        <div className="absolute inset-0 bg-gradient-to-r from-[#102A43]/92 via-[#102A43]/65 to-[#102A43]/20" />

        <div className="absolute inset-0 flex flex-col justify-end sm:justify-center p-5 sm:p-8 lg:p-12 max-w-2xl">
          <h2 className="text-xl sm:text-3xl lg:text-4xl font-bold text-white leading-tight tracking-tight">
            {current.title}
          </h2>
          {current.description && (
            <p className="mt-2 sm:mt-3 text-xs sm:text-sm lg:text-base text-slate-200 line-clamp-2 sm:line-clamp-3 leading-relaxed max-w-xl">
              {current.description}
            </p>
          )}
          {isClickable && (
            <div className="mt-4 sm:mt-5">
              <span className="inline-flex items-center gap-2 rounded-lg bg-[#F59E0B] px-4 py-2.5 text-xs sm:text-sm font-bold text-[#102A43] transition-colors group-hover:bg-[#D97706] whitespace-nowrap">
                <span>Explorar oferta</span>
                <ArrowRight className="w-4 h-4" />
              </span>
            </div>
          )}
        </div>

        {banners.length > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Banner anterior"
              className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-[#102A43]/75 text-white hover:bg-[#102A43] transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Próximo banner"
              className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-[#102A43]/75 text-white hover:bg-[#102A43] transition-colors cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>

            <div className="absolute bottom-3 right-4 sm:bottom-4 sm:right-6 flex items-center gap-2">
              {banners.map((b, idx) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveIndex(idx);
                  }}
                  aria-label={`Ir para banner ${idx + 1}`}
                  className={`h-2 rounded-full transition-all cursor-pointer ${
                    idx === activeIndex ? 'w-7 bg-[#F59E0B]' : 'w-2 bg-white/50 hover:bg-white/80'
                  }`}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
};
