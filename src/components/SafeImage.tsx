import React, { useEffect, useState } from 'react';
import { Package } from 'lucide-react';

interface SafeImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackLabel?: string;
}

function shouldProxyImmediately(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith('http://')) return true;
  if (trimmed.startsWith('https://api.vhsys.com/')) return true;
  if (trimmed.startsWith('https://static.vhsys.com/')) return true;
  return false;
}

function isExternalHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  return trimmed.startsWith('http://') || trimmed.startsWith('https://');
}

function toProxyUrl(url: string): string {
  return `/api/erp-image?url=${encodeURIComponent(url.trim())}`;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  alt,
  className = 'w-full h-full object-contain object-center',
  fallbackLabel,
}) => {
  const [failed, setFailed] = useState(false);
  const [useProxy, setUseProxy] = useState(false);

  useEffect(() => {
    setFailed(false);
    setUseProxy(Boolean(src && shouldProxyImmediately(src)));
  }, [src]);

  if (!src || failed) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-[#F4F6F8] text-slate-400 p-4 text-center select-none">
        <Package className="w-9 h-9 text-[#102A43]/30 mb-2" />
        <span className="text-xs font-medium text-slate-500 line-clamp-2 max-w-[180px]">
          {fallbackLabel || alt}
        </span>
      </div>
    );
  }

  const resolvedSrc = useProxy && isExternalHttpUrl(src) ? toProxyUrl(src) : src;

  const handleError = () => {
    if (!useProxy && isExternalHttpUrl(src)) {
      setUseProxy(true);
      return;
    }
    setFailed(true);
  };

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={handleError}
      className={className}
      loading="lazy"
    />
  );
};
