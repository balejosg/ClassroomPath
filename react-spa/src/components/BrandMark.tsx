import { CLASSROOMPATH_BRAND_ASSETS } from '../brand-assets';

interface BrandMarkProps {
  className?: string;
  eager?: boolean;
}

export function BrandMark({ className = 'h-10 w-10', eager = false }: BrandMarkProps) {
  return (
    <img
      src={CLASSROOMPATH_BRAND_ASSETS.logoMark}
      alt=""
      aria-hidden="true"
      width={128}
      height={128}
      loading={eager ? 'eager' : 'lazy'}
      className={className}
    />
  );
}
