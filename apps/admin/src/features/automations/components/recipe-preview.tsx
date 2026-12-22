import { recipeTimeline, type AnyRecipeSettings, type RecipeKey } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { recipeEmailNames, setupMessages as m } from '../lib/setup-messages';

/** What a customer receives and when (§12.0.3), drawn from the same rule that builds the steps. */
export function RecipePreview({
  recipe,
  settings,
}: {
  recipe: RecipeKey;
  settings: AnyRecipeSettings;
}) {
  const t = useT();
  const when = (minutes: number) => {
    if (minutes === 0) return t(m.rightAway);
    if (minutes < 60) return t(m.afterMinutes, { count: minutes });
    if (minutes < 1440) return t(m.afterHours, { count: Math.round(minutes / 60) });
    return t(m.afterDays, { count: Math.round(minutes / 1440) });
  };
  const moments = recipeTimeline(recipe, settings as never);
  return (
    <section aria-label={t(m.preview)} className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{t(m.preview)}</h2>
      <ol className="border-border flex flex-col gap-3 border-l pl-4">
        {moments.map((moment) => (
          <li key={moment.email} className="flex flex-col text-sm">
            <span className="text-muted-fg text-xs">{when(moment.after_minutes)}</span>
            <span className="font-medium">{t(recipeEmailNames[moment.email])}</span>
            {moment.path === 'all' ? null : (
              <span className="text-muted-fg text-xs">
                {t(moment.path === 'code' ? m.withCode : m.withoutCode)}
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="text-muted-fg text-xs">{t(m.stops[recipe])}</p>
      <p className="text-muted-fg text-xs">{t(m.sendingHours)}</p>
    </section>
  );
}
