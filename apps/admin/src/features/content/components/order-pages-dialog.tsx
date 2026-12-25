import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { pageList, pageReorder, type Page, type PageType } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, IndentDecrease, IndentIncrease } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, useToast } from '../../../shared/ui';
import { indent, move, outdent } from '../lib/menu-tree';
import { contentMessages } from '../lib/messages';
import { movesOf, orderRows, type OrderRow } from '../lib/page-order';

const m = contentMessages.pages.order;
const PAGE_DEPTH = 5;
/** What one `page.reorder` takes. */
const MOVES = 250;

type DialogProps = {
  type: PageType;
  client: ApiClientOptions & { environmentId: string };
  onClose: () => void;
};

/** F21 §12.3: the manual order of the pages of one type, and their tree when it has one. */
export function OrderPagesDialog({ type, client, onClose }: DialogProps) {
  const t = useT();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  const pages = useQuery({
    queryKey: ['page.list', client.environmentId, 'order', type.id],
    queryFn: async () => {
      const found: Page[] = [];
      let after: string | undefined;
      do {
        const page = await callOperation(client, pageList, {
          first: 100,
          filter: { page_type_id: { eq: type.id } },
          ...(after === undefined ? {} : { after }),
        });
        found.push(...page.items);
        after = page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined;
      } while (after !== undefined);
      return found;
    },
    gcTime: 0,
    staleTime: Infinity,
  });
  if (!pages.data) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t(m.title, { type: type.name })}
      >
        <p role="status" className="text-muted-fg text-sm">
          {t(pages.isError ? m.loadFailed : m.loading)}
        </p>
      </Dialog>
    );
  }
  return <OrderForm type={type} client={client} onClose={onClose} pages={pages.data} />;
}

function OrderForm({ type, client, onClose, pages }: DialogProps & { pages: readonly Page[] }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<OrderRow[]>(() => orderRows(pages));
  const moves = movesOf(rows);
  const save = useMutation({
    mutationFn: async () => {
      for (let start = 0; start < moves.length; start += MOVES) {
        await callOperation(client, pageReorder, { moves: moves.slice(start, start + MOVES) });
      }
      await queryClient.invalidateQueries();
    },
    onSuccess: () => {
      toast.show({ message: t(m.saved) });
      onClose();
    },
  });
  const actions = [
    { key: 'up', label: m.up, Icon: ChevronUp, run: (i: number) => move(rows, i, -1) },
    { key: 'down', label: m.down, Icon: ChevronDown, run: (i: number) => move(rows, i, 1) },
    ...(type.is_hierarchical
      ? [
          { key: 'out', label: m.out, Icon: IndentDecrease, run: (i: number) => outdent(rows, i) },
          {
            key: 'in',
            label: m.under,
            Icon: IndentIncrease,
            run: (i: number) => indent(rows, i, PAGE_DEPTH),
          },
        ]
      : []),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title, { type: type.name })}
      description={t(type.is_hierarchical ? m.treeHint : m.hint)}
      footer={
        <Button
          variant="primary"
          disabled={moves.length === 0 || save.isPending}
          onClick={() => {
            save.mutate();
          }}
        >
          {t(m.save)}
        </Button>
      }
    >
      {save.isError ? (
        <p role="alert" className="text-bad-fg mb-2 text-sm">
          {t(m.failed)}
        </p>
      ) : null}
      {type.is_hierarchical && type.nested_urls ? (
        <p className="text-muted-fg mb-2 text-xs">{t(m.urlHint)}</p>
      ) : null}
      <ul aria-label={t(m.list)} className="flex flex-col gap-1">
        {rows.map((row, index) => (
          <li
            key={row.id}
            className="border-border flex items-center gap-1 rounded-md border px-2 py-1 text-sm"
            style={{ marginLeft: `${String(row.depth * 24)}px` }}
          >
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            {actions.map(({ key, label, Icon, run }) => (
              <Button
                key={key}
                size="icon"
                variant="ghost"
                aria-label={t(label, { title: row.title })}
                onClick={() => {
                  setRows(run(index));
                }}
              >
                <Icon className="size-4" />
              </Button>
            ))}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
