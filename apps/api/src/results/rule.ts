import { ensureSettings } from '../automations/store.js';

/** The settings behind the orders and revenue of a result (BR-F19-110). */
export async function attributionRule(environmentId: string) {
  const settings = await ensureSettings(environmentId);
  return {
    click_window_hours: settings.attribution_click_window_hours,
    open_window_hours: settings.attribution_open_window_hours,
  };
}
