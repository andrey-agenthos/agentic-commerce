import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useT } from '../i18n';
import { cn } from './cn';
import { hexToHsv, hsvToHex, isHex, type Hsv } from './color';
import { Input } from './input';
import { uiMessages } from './messages';
import { Popover } from './popover';

type ColorPickerProps = {
  /** Names the swatch button; the hex field is named by the host's `<label htmlFor={id}>`. */
  label: string;
  /** `#RRGGBB`, or '' for none; half-typed text is passed through so the host can validate it. */
  value: string;
  onChange: (value: string) => void;
  /** The colour in effect while the field is empty (an inherited one), shown in the swatch. */
  fallback?: string;
  presets?: readonly string[];
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  onBlur?: () => void;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/** Neutrals first, then one clear tone per hue: a start, not a palette. */
const PRESETS = [
  '#111827',
  '#4B5563',
  '#9CA3AF',
  '#FFFFFF',
  '#DC2626',
  '#EA580C',
  '#D97706',
  '#16A34A',
  '#0D9488',
  '#2563EB',
  '#7C3AED',
  '#DB2777',
] as const;

const START: Hsv = { h: 220, s: 0.8, v: 0.9 };
const clamp = (value: number, max = 1) => Math.min(Math.max(value, 0), max);

/**
 * A colour field: a swatch that opens the picker (saturation and brightness, hue, suggestions) next
 * to the hex value, which can also be typed or pasted. Built on Radix Popover, no native control.
 */
export function ColorPicker({
  label,
  value,
  onChange,
  fallback,
  presets = PRESETS,
  id,
  placeholder,
  disabled = false,
  invalid = false,
  className,
  onBlur,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  'aria-invalid': ariaInvalid,
}: ColorPickerProps) {
  const t = useT();
  const shown = isHex(value) ? value : value === '' ? fallback : undefined;
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Popover
        trigger={
          <button
            type="button"
            disabled={disabled}
            aria-label={t(uiMessages.colorChoose, { label })}
            className="border-border-strong focus-visible:glow-focus data-[state=open]:border-accent data-[state=open]:glow-focus size-8 shrink-0 rounded-md border bg-clip-padding p-0.5 outline-none disabled:opacity-50"
          >
            <span
              className="border-border block size-full rounded-[4px] border"
              style={shown === undefined ? undefined : { backgroundColor: shown }}
            />
          </button>
        }
      >
        <Panel color={shown} presets={presets} onChange={onChange} />
      </Popover>
      <Input
        className="num max-w-28 text-xs uppercase placeholder:normal-case"
        spellCheck={false}
        autoComplete="off"
        maxLength={7}
        id={id}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        aria-invalid={invalid || ariaInvalid ? true : undefined}
        onBlur={onBlur}
        onChange={(event) => {
          const next = event.target.value.trim();
          onChange(/^[0-9A-Fa-f]{6}$/.test(next) ? `#${next}` : next);
        }}
      />
    </div>
  );
}

function Panel({
  color,
  presets,
  onChange,
}: {
  color: string | undefined;
  presets: readonly string[];
  onChange: (value: string) => void;
}) {
  const t = useT();
  // Greys have no hue and black has no saturation: what the user last dragged to is kept here, so
  // the thumbs stay put while the colour still matches it.
  const [dragged, setDragged] = useState<Hsv>(START);
  const hsv =
    color === undefined || hsvToHex(dragged) === color.toUpperCase() ? dragged : hexToHsv(color);

  const set = (next: Hsv) => {
    setDragged(next);
    onChange(hsvToHex(next));
  };
  const fromArea = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    set({
      ...hsv,
      s: clamp((event.clientX - box.left) / box.width),
      v: 1 - clamp((event.clientY - box.top) / box.height),
    });
  };
  const fromHue = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    set({ ...hsv, h: clamp((event.clientX - box.left) / box.width) * 359 });
  };
  const onAreaKey = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 0.1 : 0.01;
    const moves: Record<string, Partial<Hsv>> = {
      ArrowLeft: { s: clamp(hsv.s - step) },
      ArrowRight: { s: clamp(hsv.s + step) },
      ArrowUp: { v: clamp(hsv.v + step) },
      ArrowDown: { v: clamp(hsv.v - step) },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    set({ ...hsv, ...move });
  };
  const onHueKey = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 15 : 1;
    const by = { ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    set({ ...hsv, h: clamp(hsv.h + by, 359) });
  };

  const thumb =
    'pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ring-1 ring-black/30';
  return (
    <div className="flex flex-col gap-3">
      <div
        role="slider"
        tabIndex={0}
        aria-label={t(uiMessages.colorArea)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsv.s * 100)}
        aria-valuetext={t(uiMessages.colorAreaValue, {
          saturation: Math.round(hsv.s * 100),
          brightness: Math.round(hsv.v * 100),
        })}
        className="focus-visible:glow-focus relative h-40 cursor-crosshair touch-none rounded-md outline-none"
        style={{
          backgroundImage: `linear-gradient(to top, black, transparent), linear-gradient(to right, white, hsl(${String(Math.round(hsv.h))} 100% 50%))`,
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          fromArea(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) fromArea(event);
        }}
        onKeyDown={onAreaKey}
      >
        <span
          className={thumb}
          style={{
            left: `${String(hsv.s * 100)}%`,
            top: `${String((1 - hsv.v) * 100)}%`,
            backgroundColor: hsvToHex(hsv),
          }}
        />
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={t(uiMessages.colorHue)}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(hsv.h)}
        className="focus-visible:glow-focus relative h-3 cursor-pointer touch-none rounded-full outline-none"
        style={{
          backgroundImage:
            'linear-gradient(to right, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%))',
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          fromHue(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) fromHue(event);
        }}
        onKeyDown={onHueKey}
      >
        <span
          className={cn(thumb, 'top-1/2')}
          style={{
            left: `${String((hsv.h / 359) * 100)}%`,
            backgroundColor: `hsl(${String(Math.round(hsv.h))} 100% 50%)`,
          }}
        />
      </div>
      <ul
        aria-label={t(uiMessages.colorPresets)}
        className="grid grid-cols-[repeat(auto-fill,1.5rem)] gap-1.5"
      >
        {presets.map((preset) => (
          <li key={preset}>
            <button
              type="button"
              aria-label={preset}
              aria-pressed={color?.toUpperCase() === preset.toUpperCase()}
              className="border-border aria-pressed:glow-selected focus-visible:glow-focus block size-6 rounded-md border outline-none"
              style={{ backgroundColor: preset }}
              onClick={() => {
                onChange(preset);
              }}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
