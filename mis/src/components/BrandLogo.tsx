import React from 'react';
import akfLogo from '../assets/akf-logo.jpg';

type BrandLogoSize = 'xs' | 'sm' | 'md' | 'lg';

interface BrandLogoProps {
  size?: BrandLogoSize;
  className?: string;
  alt?: string;
}

const SIZE_CLASSES: Record<BrandLogoSize, string> = {
  xs: 'w-6 h-6 p-0.5 rounded-md',
  sm: 'w-9 h-9 p-1 rounded-xl',
  md: 'w-10 h-10 p-1 rounded-xl',
  lg: 'w-16 h-16 p-1.5 rounded-2xl',
};

/**
 * Reusable AKF brand emblem displayed consistently across the MIS portal.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  className = '',
  alt = 'AKF SHG+ Logo',
}) => {
  return (
    <div
      className={`inline-flex items-center justify-center bg-white border border-emerald-500/25 shadow-sm overflow-hidden shrink-0 ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src={akfLogo}
        alt={alt}
        className="w-full h-full object-contain select-none"
        draggable={false}
      />
    </div>
  );
};

