import type { ComponentType } from 'react';
import type { Channel } from '@commerce/contracts';
import type { MessageDescriptor } from '../../../shared/i18n';

/** The props of a tab a module mounts in the channel detail (F05 §12.10: Fulfilment, Payments, Taxes…). */
export type ChannelTabProps = { channel: Channel; canWrite: boolean };

export type ChannelTab = {
  key: string;
  label: MessageDescriptor;
  /** Shown only with this permission (e.g. `warehouses:read`). */
  permission?: string;
  component: ComponentType<ChannelTabProps>;
};

const tabs: ChannelTab[] = [];

/** Modules call this at import time; F10, F12, F15, F16 and F18 mount their per-channel screens here. */
export function registerChannelTab(tab: ChannelTab): void {
  if (tabs.some((existing) => existing.key === tab.key)) {
    throw new Error(`Channel tab ${tab.key} is already registered.`);
  }
  tabs.push(tab);
}

export function channelTabs(): readonly ChannelTab[] {
  return tabs;
}
