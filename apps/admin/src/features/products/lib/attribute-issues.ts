import type { MessageDescriptor } from '../../../shared/i18n';
import { isEmptyDraft, validateAttributes, type RendererAssignment } from '../../attributes';
import type { AttributeDrafts } from './attribute-values';
import { editorMessages as m } from './editor-messages';

type Translate = (message: MessageDescriptor, params?: Record<string, string | number>) => string;
type Issue = { name: string; message: string };

/** Values the attribute rules refuse, by form path. A missing required value only blocks publishing. */
export function attributeIssues(
  assignments: readonly RendererAssignment[],
  drafts: AttributeDrafts,
  prefix: string,
  t: Translate,
): Issue[] {
  return Object.entries(validateAttributes(assignments, drafts, { publish: false })).map(
    ([id, problem]) => ({
      name: `${prefix}attributes.${id}`,
      message: t(problem.message, problem.params),
    }),
  );
}

/** A variant needs a value for every option before it can be created (BR-F07-03). */
export function optionIssues(
  assignments: readonly RendererAssignment[],
  drafts: AttributeDrafts,
  prefix: string,
  t: Translate,
): Issue[] {
  return assignments
    .filter((row) => row.is_variant_selection === true)
    .filter((row) => {
      const draft = drafts[row.attribute.id];
      return draft === undefined || isEmptyDraft(draft);
    })
    .map((row) => ({
      name: `${prefix}attributes.${row.attribute.id}`,
      message: t(m.attributes.chooseOption, { name: row.attribute.name }),
    }));
}
