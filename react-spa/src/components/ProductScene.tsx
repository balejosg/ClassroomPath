import { CLASSROOMPATH_PRODUCT_SCREENS } from '../brand-assets';
import { useClassroomPathI18n } from '../i18n/classroompath-i18n';

interface ProductSceneProps {
  className?: string;
  decorative?: boolean;
  eager?: boolean;
}

export function ProductScene({
  className = '',
  decorative = false,
  eager = false,
}: ProductSceneProps) {
  const { locale, t } = useClassroomPathI18n();
  const screens = CLASSROOMPATH_PRODUCT_SCREENS[locale];
  const loading = eager ? 'eager' : 'lazy';
  const teacherAlt = decorative ? '' : t('landing.hero.scene.teacherAlt');
  const requestAlt = decorative ? '' : t('landing.hero.scene.requestAlt');

  return (
    <div
      className={`relative mx-auto w-full max-w-md pb-14 sm:max-w-lg lg:max-w-none ${className}`}
      aria-hidden={decorative ? 'true' : undefined}
      data-testid="product-scene"
    >
      <div className="w-[92%] overflow-hidden rounded-2xl bg-slate-50 shadow-[0_30px_60px_-15px_rgba(2,6,23,0.7)]">
        <div className="flex items-center gap-1.5 bg-slate-200 px-3.5 py-2.5">
          <span className="h-2.5 w-2.5 rounded-full bg-slate-400" />
          <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
          <span className="h-2.5 w-2.5 rounded-full bg-slate-300" />
        </div>
        <img
          src={screens.teacherPanel.src}
          alt={teacherAlt}
          width={screens.teacherPanel.width}
          height={screens.teacherPanel.height}
          loading={loading}
          className="block h-auto w-full"
        />
      </div>
      <img
        src={screens.request.src}
        alt={requestAlt}
        width={screens.request.width}
        height={screens.request.height}
        loading={loading}
        className="absolute bottom-0 right-0 w-[66%] max-w-none rounded-xl shadow-[0_24px_50px_-12px_rgba(2,6,23,0.65)] sm:w-[58%]"
      />
    </div>
  );
}
