import {
  GDPR_REQUEST_SOURCE_VALUES,
  GDPR_REQUEST_STATUS_VALUES,
  GDPR_REQUEST_TYPE_VALUES,
  gdprRequestList,
  type GdprRequest,
} from '@commerce/contracts';
import type { ListDefinition, ListRow } from '../../../shared/list';
import { RequestSubject, RequestType } from '../components/request-cells';
import { dataRequestMessages as m } from './messages';
import { REQUEST_STATUS } from './present';

type RequestRow = GdprRequest & ListRow;

const path = (base: string, item: string) => `${base}/customers/gdpr-requests?item=${item}`;
const CREATE = {
  label: m.create,
  href: (base: string) => path(base, 'new'),
  permission: { any: ['customers:export', 'customers:erase'] },
};

/** Customers › GDPR requests (F14 §12.5) over `gdpr_request.list`; a row opens its sheet. */
export const dataRequestsList: ListDefinition<RequestRow> = {
  resourceKey: 'gdpr_requests',
  operation: gdprRequestList,
  title: m.title,
  resourceName: m.resource,
  countLabel: m.count,
  rowLabel: (row) => row.id,
  rowHref: (row, base) => path(base, row.id),
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
  statusTabs: { field: 'type' },
  columns: [
    { key: 'id', label: m.columns.id, type: 'link', default: true, minWidth: 220 },
    {
      key: 'type',
      label: m.columns.type,
      type: 'custom',
      default: true,
      render: (row) => <RequestType type={(row as RequestRow).type} />,
    },
    {
      key: 'subject_email',
      label: m.columns.subject,
      type: 'custom',
      default: true,
      minWidth: 220,
      render: (row) => <RequestSubject request={row as RequestRow} />,
    },
    {
      key: 'status',
      label: m.columns.status,
      type: 'status',
      default: true,
      statuses: REQUEST_STATUS,
    },
    {
      key: 'scheduled_for',
      label: m.columns.scheduled,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    {
      key: 'created_at',
      label: m.columns.created,
      type: 'datetime',
      sortable: true,
      default: true,
    },
    {
      key: 'completed_at',
      label: m.columns.completed,
      type: 'datetime',
      sortable: true,
      default: true,
    },
  ],
  filterFields: [
    {
      key: 'type',
      label: m.columns.type,
      editor: 'multi_select',
      options: GDPR_REQUEST_TYPE_VALUES.map((value) => ({ value, label: m.types[value] })),
    },
    {
      key: 'status',
      label: m.columns.status,
      editor: 'multi_select',
      options: GDPR_REQUEST_STATUS_VALUES.map((value) => ({ value, label: m.statuses[value] })),
    },
    {
      key: 'source',
      label: m.columns.source,
      editor: 'multi_select',
      options: GDPR_REQUEST_SOURCE_VALUES.map((value) => ({ value, label: m.sources[value] })),
    },
    { key: 'created_at', label: m.columns.created, editor: 'date_range' },
    { key: 'scheduled_for', label: m.columns.scheduled, editor: 'date_range' },
    { key: 'completed_at', label: m.columns.completed, editor: 'date_range' },
  ],
  primaryAction: CREATE,
  emptyState: { title: m.emptyTitle, body: m.emptyBody, cta: CREATE },
};
