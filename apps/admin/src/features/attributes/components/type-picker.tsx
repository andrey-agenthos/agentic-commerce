import { useT } from '../../../shared/i18n';
import { Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import {
  ATTRIBUTE_KINDS,
  INPUT_TYPE_GROUPS,
  type AttributeKind,
  type InputType,
} from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

/** Step 1 of the create flow (F06 §12.2): what the attribute is used for, then its input type. */
export function TypePicker({
  kind,
  onKindChange,
  onPick,
}: {
  kind: AttributeKind;
  onKindChange: (kind: AttributeKind) => void;
  onPick: (type: InputType) => void;
}) {
  const t = useT();
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div className="flex items-center gap-3">
        <span className="text-sm font-medium">{t(m.picker.usedFor)}</span>
        <Tabs
          value={kind}
          onValueChange={(next) => {
            onKindChange(next as AttributeKind);
          }}
        >
          <TabsList>
            {ATTRIBUTE_KINDS.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value}>
                {t(entry.label)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      {INPUT_TYPE_GROUPS.map((group) => (
        <section key={group.types[0]} className="flex flex-col gap-2">
          <h2 className="text-muted-fg text-xs font-semibold uppercase">{t(group.label)}</h2>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {group.types.map((type) => (
              <li key={type}>
                <button
                  type="button"
                  className="bg-panel border-border hover:border-border-strong focus-visible:glow-focus flex w-full flex-col items-start gap-1 rounded-lg border p-4 text-left"
                  onClick={() => {
                    onPick(type);
                  }}
                >
                  <span className="text-sm font-medium">{t(m.types[type])}</span>
                  <span className="text-muted-fg text-xs">{t(m.typeHints[type])}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
