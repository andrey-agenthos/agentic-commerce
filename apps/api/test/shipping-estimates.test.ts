import { describe, expect, it } from 'vitest';
import {
  estimateDelivery,
  shipByDate,
  slowest,
  type MethodTiming,
  type WarehouseCalendar,
} from '../src/shipping/calendar.js';

/** F17.4 §8.9 promised delivery dates on the warehouse calendar: AC-F17-18, AC-F17-19. */

const warsaw: WarehouseCalendar = {
  id: 'wh-warsaw',
  timezone: 'Europe/Warsaw',
  cutoff: '14:00',
  processingDays: 1,
  businessDays: [1, 2, 3, 4, 5],
  holidays: [],
};
const courier: MethodTiming = {
  processingDaysOverride: null,
  cutoffOverride: null,
  transitDaysMin: 1,
  transitDaysMax: 2,
  deliveryWeekdays: [1, 2, 3, 4, 5, 6],
};
/** Thursday 2026-12-03 15:10 in Warsaw (CET, UTC+1). */
const THU_1510 = new Date('2026-12-03T14:10:00.000Z');

describe('delivery estimate (§8.9)', () => {
  it('counts processing after the cutoff and transit on carrier days (AC-F17-18)', () => {
    expect(estimateDelivery(courier, warsaw, THU_1510)).toEqual({
      ship_by_date: '2026-12-07',
      min_date: '2026-12-08',
      max_date: '2026-12-09',
      processing_days: 1,
      transit_days_min: 1,
      transit_days_max: 2,
      source_warehouse_id: 'wh-warsaw',
      cutoff_applied: true,
      timezone: 'Europe/Warsaw',
    });
    // Before the cutoff the same day counts: ships Friday, delivered Saturday (carrier day) or Monday.
    expect(estimateDelivery(courier, warsaw, new Date('2026-12-03T12:00:00.000Z'))).toMatchObject({
      ship_by_date: '2026-12-04',
      min_date: '2026-12-05',
      max_date: '2026-12-07',
      cutoff_applied: false,
    });
  });

  it('moves a ship-by date that falls on a holiday to the next business day (AC-F17-19)', () => {
    const holiday = { ...warsaw, holidays: [{ date: '2026-12-07' }] };
    expect(estimateDelivery(courier, holiday, THU_1510)).toMatchObject({
      ship_by_date: '2026-12-08',
      min_date: '2026-12-09',
      max_date: '2026-12-10',
    });
    // A yearly holiday (month-day) closes the same day every year.
    const yearly = { ...warsaw, holidays: [{ month_day: '12-07' }] };
    expect(shipByDate(yearly, THU_1510).shipBy).toBe('2026-12-08');
  });

  it('applies the method overrides and gives no estimate without transit data (BR-F17-33)', () => {
    const express = { ...courier, processingDaysOverride: 0, cutoffOverride: '16:00' };
    expect(estimateDelivery(express, warsaw, THU_1510)).toMatchObject({
      ship_by_date: '2026-12-03',
      processing_days: 0,
      cutoff_applied: false,
      min_date: '2026-12-04',
    });
    expect(estimateDelivery({ ...courier, transitDaysMin: null }, warsaw, THU_1510)).toBeNull();
    expect(estimateDelivery(courier, null, THU_1510)).toBeNull();
  });

  it('takes the slowest source of a split order (BR-F17-32)', () => {
    const slow = { ...warsaw, id: 'wh-slow', processingDays: 3 };
    const a = estimateDelivery(courier, warsaw, THU_1510);
    const b = estimateDelivery(courier, slow, THU_1510);
    if (!a || !b) throw new Error('estimate expected');
    expect(slowest(a, b).source_warehouse_id).toBe('wh-slow');
    expect(slowest(b, a).max_date).toBe(b.max_date);
  });
});
