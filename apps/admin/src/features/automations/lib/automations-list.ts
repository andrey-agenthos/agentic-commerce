import { journeyList, type Journey } from '@commerce/contracts';
import type { ListColumn, ListDefinition, ListRow } from '../../../shared/list';
import { resultsMessages } from '../../results';
import { ordersCell, revenueCell } from '../components/result-cells';
import { startCell } from '../components/start-cell';
import { STATE_TONES } from './labels';
import { automationsMessages as m } from './messages';

export type AutomationRow = Journey & ListRow;

const STATES = ['draft', 'active', 'paused', 'stopped', 'archived'] as const;
const statuses = Object.fromEntries(
  STATES.map((state) => [state, { label: m.state[state], tone: STATE_TONES[state] ?? 'neutral' }]),
);

const RESULT_COLUMNS: ListColumn[] = [
  {
    key: 'orders',
    label: resultsMessages.orders,
    type: 'custom',
    render: ordersCell,
    align: 'right',
    default: true,
  },
  {
    key: 'revenue',
    label: resultsMessages.revenue,
    type: 'custom',
    render: revenueCell,
    align: 'right',
    default: true,
  },
];

function definition(results: ListColumn[]): ListDefinition<AutomationRow> {
  return {
    resourceKey: 'automations',
    operation: journeyList,
    title: m.add,
    resourceName: m.resource,
    countLabel: m.count,
    rowLabel: (row) => row.name,
    rowHref: (row, base) => `${base}/campaigns/automations/${row.id}`,
    defaultSort: [{ field: 'created_at', direction: 'desc' }],
    columns: [
      { key: 'name', label: m.columnName, type: 'link', sortable: true, default: true },
      { key: 'status', label: m.columnState, type: 'status', statuses, default: true },
      {
        key: 'starts_when',
        label: m.columnStart,
        type: 'custom',
        render: startCell,
        default: true,
        minWidth: 240,
      },
      { key: 'in_progress', label: m.columnNow, type: 'number', align: 'right', default: true },
      ...results,
      {
        key: 'created_at',
        label: m.columnCreated,
        type: 'datetime',
        sortable: true,
        default: true,
      },
    ],
    filterFields: [
      {
        key: 'status',
        label: m.columnState,
        editor: 'multi_select',
        options: STATES.map((state) => ({ value: state, label: m.state[state] })),
      },
    ],
    emptyState: { title: m.emptyTitle, body: m.emptyBody },
  };
}

export const automationsList = definition([]);
/** For someone who may see what the emails brought in (F19.20). */
export const automationsListWithResults = definition(RESULT_COLUMNS);
