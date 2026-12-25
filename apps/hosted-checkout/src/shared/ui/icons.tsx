import type { ReactNode } from 'react';

// The page's few icons, decorative: the text beside them says the same.

function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      className={className === undefined ? 'hc-icon' : `hc-icon ${className}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** `pathLength` lets the stylesheet draw it. */
export function CheckIcon() {
  return (
    <Icon className="hc-check-icon">
      <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
    </Icon>
  );
}
export function BackIcon() {
  return (
    <Icon>
      <path d="M15 6l-6 6 6 6" />
    </Icon>
  );
}
export function UpIcon() {
  return (
    <Icon>
      <path d="M6 15l6-6 6 6" />
    </Icon>
  );
}
export function TruckIcon() {
  return (
    <Icon>
      <path d="M2 6h12v11H2zM14 10h4l4 4v3h-8z" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="18" cy="18" r="2" />
    </Icon>
  );
}
export function CardIcon() {
  return (
    <Icon>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 10h18" />
    </Icon>
  );
}
export function CashIcon() {
  return (
    <Icon>
      <rect x="2" y="6" width="20" height="12" rx="1" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}
