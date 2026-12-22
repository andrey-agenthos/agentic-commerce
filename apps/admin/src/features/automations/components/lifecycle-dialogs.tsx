import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { editorMessages as m } from '../lib/editor-messages';

function Choice<T extends string>(props: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="font-medium">{props.label}</span>
      <RadioGroup
        aria-label={props.label}
        value={props.value}
        onValueChange={(value) => {
          props.onChange(value as T);
        }}
      >
        {props.options.map((option) => (
          <label key={option.value} className="flex items-center gap-2">
            <RadioGroupItem value={option.value} />
            {option.label}
          </label>
        ))}
      </RadioGroup>
    </div>
  );
}

type Actions = { onClose: () => void; confirmLabel: string; busy: boolean };

/** The simplified publish dialog: what happens to the customers already in it (BR-F19-165). */
export function PublishDialog(
  props: Actions & { live: boolean; onConfirm: (policy: 'keep' | 'exit_all') => void },
) {
  const t = useT();
  const [policy, setPolicy] = useState<'keep' | 'exit_all'>('keep');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t(props.live ? m.publishChangesTitle : m.publishTitle)}
      footer={
        <>
          <Button onClick={props.onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={props.busy}
            onClick={() => {
              props.onConfirm(policy);
            }}
          >
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      {props.live ? (
        <Choice
          label={t(m.peopleInside)}
          value={policy}
          onChange={setPolicy}
          options={[
            { value: 'keep', label: t(m.keep) },
            { value: 'exit_all', label: t(m.exitAll) },
          ]}
        />
      ) : (
        <p className="text-sm">{t(m.publishBody)}</p>
      )}
    </Dialog>
  );
}

export function StopDialog(
  props: Actions & { onConfirm: (mode: 'let_finish' | 'exit_all') => void },
) {
  const t = useT();
  const [mode, setMode] = useState<'let_finish' | 'exit_all'>('let_finish');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t(m.stopTitle)}
      description={t(m.stopBody)}
      footer={
        <>
          <Button onClick={props.onClose}>{t(m.cancel)}</Button>
          <Button
            variant="danger"
            disabled={props.busy}
            onClick={() => {
              props.onConfirm(mode);
            }}
          >
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      <Choice
        label={t(m.peopleInside)}
        value={mode}
        onChange={setMode}
        options={[
          { value: 'let_finish', label: t(m.letFinish) },
          { value: 'exit_all', label: t(m.exitAll) },
        ]}
      />
    </Dialog>
  );
}
