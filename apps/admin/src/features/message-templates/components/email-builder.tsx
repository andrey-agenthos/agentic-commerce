import { EMAIL_BLOCK_TYPES, type EmailBlock } from '@commerce/contracts';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../shared/ui';
import { isComplete, newBlock, nextBlockId } from '../lib/blocks';
import { builderMessages as m } from '../lib/builder-messages';
import { BlockFields, type BuilderContext } from './block-fields';

type Props = {
  blocks: EmailBlock[];
  onChange: (blocks: EmailBlock[]) => void;
  /** A marketing email keeps its footer. */
  marketing: boolean;
  context: BuilderContext;
};

/** F19 §12.13 email builder, MVP: the eight blocks as a list, top to bottom (§8.12.2). */
export function EmailBuilder({ blocks, onChange, marketing, context }: Props) {
  const t = useT();
  const writable = !context.disabled;
  const move = (from: number, to: number) => {
    const next = [...blocks];
    const [block] = next.splice(from, 1);
    if (block) next.splice(to, 0, block);
    onChange(next);
  };
  const footerAt = blocks.findIndex((block) => block.type === 'footer');

  return (
    <section aria-label={t(m.title)} className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">{t(m.title)}</h2>
      {blocks.length === 0 ? <p className="text-muted-fg text-sm">{t(m.empty)}</p> : null}
      <ol className="flex flex-col gap-2">
        {blocks.map((block, index) => {
          const number = String(index + 1);
          const locked = marketing && block.type === 'footer';
          return (
            <li
              key={block.id}
              aria-label={t(m.blockLabel, { number, type: t(m.type[block.type]) })}
              className="border-border bg-panel flex flex-col gap-3 rounded-lg border p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">{t(m.type[block.type])}</span>
                {writable ? (
                  <span className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(m.up, { number })}
                      disabled={index === 0}
                      onClick={() => {
                        move(index, index - 1);
                      }}
                    >
                      <ArrowUp aria-hidden="true" className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(m.down, { number })}
                      disabled={index === blocks.length - 1}
                      onClick={() => {
                        move(index, index + 1);
                      }}
                    >
                      <ArrowDown aria-hidden="true" className="size-4" />
                    </Button>
                    {locked ? null : (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t(m.remove, { number })}
                        onClick={() => {
                          onChange(blocks.filter((other) => other.id !== block.id));
                        }}
                      >
                        <X aria-hidden="true" className="size-4" />
                      </Button>
                    )}
                  </span>
                ) : null}
              </div>
              <BlockFields
                block={block}
                context={context}
                onChange={(next) => {
                  onChange(blocks.map((other) => (other.id === block.id ? next : other)));
                }}
              />
              {locked ? <p className="text-muted-fg text-xs">{t(m.required)}</p> : null}
              {isComplete(block) ? null : <p className="text-bad-fg text-xs">{t(m.incomplete)}</p>}
            </li>
          );
        })}
      </ol>
      {writable ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button className="self-start">{t(m.add)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {EMAIL_BLOCK_TYPES.filter((type) => type !== 'footer' || footerAt < 0).map((type) => (
              <DropdownMenuItem
                key={type}
                onSelect={() => {
                  const block = newBlock(type, t, nextBlockId(blocks));
                  // New blocks go above the footer.
                  const at = footerAt < 0 || type === 'footer' ? blocks.length : footerAt;
                  onChange([...blocks.slice(0, at), block, ...blocks.slice(at)]);
                }}
              >
                {t(m.type[type])}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </section>
  );
}
