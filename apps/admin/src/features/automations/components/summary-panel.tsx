import { SETTING_TEXTS, TRIGGER_TEXTS, type JourneyVersion } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { canvasMessages as c } from '../lib/canvas-messages';
import { editorMessages as m } from '../lib/editor-messages';
import { POLICY_TEXT, same, STOPS } from '../lib/settings';

type Props = {
  version: JourneyVersion;
  startsWhen: keyof typeof TRIGGER_TEXTS | null;
  steps: number;
  problems: number;
  onSettings: () => void;
  onProblems: () => void;
};

/** The panel with no step selected: the automation in a few lines. */
export function SummaryPanel(props: Props) {
  const t = useT();
  const { version } = props;
  const stops = STOPS.filter((stop) => version.exit_conditions.some((item) => same(item, stop)));
  const rows = [
    [t(SETTING_TEXTS.starts_when), props.startsWhen ? t(TRIGGER_TEXTS[props.startsWhen]) : ''],
    [t(c.stepCount), String(props.steps)],
    [t(SETTING_TEXTS.how_often), t(POLICY_TEXT[version.re_entry_policy])],
    ...(stops.length > 0
      ? [[t(SETTING_TEXTS.stop_early_when), stops.map((stop) => t(stop.label)).join(', ')]]
      : []),
  ];
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div>
        <h2 className="text-sm font-semibold">{t(c.summary)}</h2>
        <p className="text-muted-fg">{t(c.summaryHint)}</p>
      </div>
      <dl className="flex flex-col gap-2">
        {rows.map(([name, value]) => (
          <div key={name} className="flex flex-col">
            <dt className="text-muted-fg text-xs">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button onClick={props.onSettings}>{t(m.settings)}</Button>
        {props.problems > 0 ? (
          <Button onClick={props.onProblems}>{t(m.problems, { count: props.problems })}</Button>
        ) : null}
      </div>
    </div>
  );
}
