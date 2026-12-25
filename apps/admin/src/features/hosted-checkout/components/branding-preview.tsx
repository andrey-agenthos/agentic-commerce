import { useState, type CSSProperties } from 'react';
import { useT } from '../../../shared/i18n';
import { Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { hostedCheckoutMessages as m } from '../lib/messages';
import type { ColorKey } from '../lib/theme';

const FONTS: Record<string, string> = {
  system_sans: 'ui-sans-serif, system-ui, sans-serif',
  system_serif: 'ui-serif, Georgia, serif',
  inter: 'Inter, ui-sans-serif, system-ui, sans-serif',
  work_sans: '"Work Sans", ui-sans-serif, system-ui, sans-serif',
  lora: 'Lora, ui-serif, Georgia, serif',
  source_serif: '"Source Serif 4", ui-serif, Georgia, serif',
  barlow: 'Barlow, ui-sans-serif, system-ui, sans-serif',
};
const RADIUS: Record<string, string> = { sharp: '0px', rounded: '8px', pill: '999px' };

type Props = {
  colors: Record<ColorKey, string>;
  font: string;
  corner: string;
  alignment: 'left' | 'center';
  logoUrl: string | undefined;
  logoHeight: number;
  storeName: string;
  notice: string;
};

/**
 * A local approximation of the hosted page with the unsaved form values (F30 §12.1). The real
 * page preview (`hosted_checkout.preview_create`, an iframe of the host) comes with F30.11's
 * preview operation; this one needs no server and updates as the merchant types.
 */
export function BrandingPreview(props: Props) {
  const t = useT();
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const { colors } = props;
  const radius = RADIUS[props.corner] ?? '8px';
  const field: CSSProperties = {
    border: `1px solid ${colors.muted_text}`,
    borderRadius: radius,
    padding: '8px 10px',
    background: colors.surface,
    color: colors.text,
  };
  const card: CSSProperties = { background: colors.surface, borderRadius: radius };
  return (
    <section className="flex flex-col gap-2" aria-label={t(m.preview.title)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t(m.preview.title)}</h2>
        <Tabs
          value={device}
          onValueChange={(value) => {
            setDevice(value === 'mobile' ? 'mobile' : 'desktop');
          }}
        >
          <TabsList>
            <TabsTrigger value="desktop">{t(m.preview.desktop)}</TabsTrigger>
            <TabsTrigger value="mobile">{t(m.preview.mobile)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <p className="text-muted-fg text-xs">{t(m.preview.hint)}</p>
      <div
        className="border-border mx-auto w-full overflow-hidden rounded-lg border"
        style={{
          maxWidth: device === 'mobile' ? 360 : undefined,
          background: colors.background,
          color: colors.text,
          fontFamily: FONTS[props.font] ?? FONTS['system_sans'],
        }}
        data-testid="branding-preview"
      >
        <header
          className="flex px-4 py-3"
          style={{
            justifyContent: props.alignment === 'center' ? 'center' : 'flex-start',
            background: colors.header,
            color: colors.header_text,
          }}
        >
          {props.logoUrl ? (
            <img src={props.logoUrl} alt={props.storeName} style={{ height: props.logoHeight }} />
          ) : (
            <span className="text-base font-semibold">{props.storeName}</span>
          )}
        </header>
        <div
          className={
            device === 'mobile' ? 'flex flex-col gap-4 p-4' : 'grid grid-cols-[1fr_14rem] gap-4 p-4'
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-col gap-2 p-3" style={card}>
              <span className="font-semibold">{t(m.preview.contact)}</span>
              <span style={{ color: colors.muted_text }}>{t(m.preview.email)}</span>
              <div style={{ ...field, borderColor: colors.error }}>{t(m.preview.sampleEmail)}</div>
              <span style={{ color: colors.error }} className="text-xs">
                {t(m.preview.error)}
              </span>
            </div>
            <div className="flex flex-col gap-2 p-3" style={card}>
              <span className="font-semibold">{t(m.preview.delivery)}</span>
              <div
                style={{ ...field, borderColor: colors.text, outline: `1px solid ${colors.text}` }}
              >
                {t(m.preview.delivery)}
              </div>
            </div>
          </div>
          <aside
            className="flex flex-col gap-2 self-start p-3 text-sm"
            style={{ background: colors.header, color: colors.header_text, borderRadius: radius }}
          >
            {props.notice.trim() === '' ? null : (
              <p className="text-xs" data-testid="preview-notice">
                {props.notice}
              </p>
            )}
            <span className="font-semibold">{t(m.preview.summary)}</span>
            <span>{t(m.preview.sampleItem)}</span>
            <span className="font-semibold">{t(m.preview.total)}</span>
            <button
              type="button"
              tabIndex={-1}
              style={{
                background: colors.accent,
                color: colors.accent_text,
                borderRadius: radius,
                padding: '10px 14px',
              }}
              className="font-semibold"
            >
              {t(m.preview.pay)}
            </button>
          </aside>
        </div>
      </div>
    </section>
  );
}
