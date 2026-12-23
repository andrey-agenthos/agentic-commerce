import { RANKING_KEYS } from '@commerce/contracts';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  Controller,
  useFieldArray,
  useWatch,
  type Control,
  type UseFormRegister,
} from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select } from '../../../shared/ui';
import { MAX_RANKING_KEYS, type RuleDraft } from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';

const m = ruleMessages.builder;

/** §12.4 step 5: the ordered ranking keys (§5.2.2) with direction; move buttons instead of drag. */
export function RankingEditor({
  control,
  register,
  readOnly,
}: {
  control: Control<RuleDraft>;
  register: UseFormRegister<RuleDraft>;
  readOnly: boolean;
}) {
  const t = useT();
  const ranking = useFieldArray({ control, name: 'ranking' });
  const values = useWatch({ control, name: 'ranking' });

  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-fg text-xs">{t(m.rankingHint)}</p>
      <ol className="flex flex-col gap-2">
        {ranking.fields.map((field, index) => {
          const position = index + 1;
          return (
            <li key={field.id} className="flex flex-wrap items-center gap-2">
              <span className="num text-muted-fg w-5 text-xs">{position}</span>
              <div className="w-60">
                <Controller
                  control={control}
                  name={`ranking.${index}.key`}
                  render={({ field: key }) => (
                    <Select
                      aria-label={t(m.rankingKey, { index: position })}
                      value={key.value}
                      disabled={readOnly}
                      onValueChange={(value) => {
                        key.onChange(value);
                      }}
                      options={RANKING_KEYS.map((value) => ({
                        value,
                        label: t(m.rankingKeyLabel[value]),
                      }))}
                    />
                  )}
                />
              </div>
              <div className="w-36">
                <Controller
                  control={control}
                  name={`ranking.${index}.dir`}
                  render={({ field: dir }) => (
                    <Select
                      aria-label={t(m.rankingDir, { index: position })}
                      value={dir.value}
                      disabled={readOnly}
                      onValueChange={dir.onChange}
                      options={[
                        { value: 'desc', label: t(m.desc) },
                        { value: 'asc', label: t(m.asc) },
                      ]}
                    />
                  )}
                />
              </div>
              {values[index]?.key === 'price_proximity' ? (
                <Input
                  aria-label={t(m.targetRatio, { index: position })}
                  className="num w-24"
                  inputMode="decimal"
                  disabled={readOnly}
                  {...register(`ranking.${index}.target_ratio`)}
                />
              ) : null}
              {readOnly ? null : (
                <span className="flex gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.moveUp, { index: position })}
                    disabled={index === 0}
                    onClick={() => {
                      ranking.move(index, index - 1);
                    }}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.moveDown, { index: position })}
                    disabled={index === ranking.fields.length - 1}
                    onClick={() => {
                      ranking.move(index, index + 1);
                    }}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.removeRanking, { index: position })}
                    disabled={ranking.fields.length === 1}
                    onClick={() => {
                      ranking.remove(index);
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {readOnly ? null : (
        <div>
          <Button
            size="sm"
            disabled={ranking.fields.length >= MAX_RANKING_KEYS}
            onClick={() => {
              ranking.append({ key: 'newest', dir: 'desc', target_ratio: '' });
            }}
          >
            <Plus className="size-3.5" />
            {t(m.addRanking)}
          </Button>
        </div>
      )}
    </div>
  );
}
