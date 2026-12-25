import { z } from 'zod';

export const CATEGORY_TABS = ['general', 'products', 'filters', 'seo'] as const;
export type CategoryTab = (typeof CATEGORY_TABS)[number];

/** The URL state of the categories page. */
export const categoriesSearchSchema = z.object({
  /** The open category, or `new` for the create dialog. */
  item: z.string().optional(),
  /** `1` with an `item` id: the edit dialog is open. */
  edit: z.string().optional(),
  /** With `item=new`: the category the new one goes under. */
  parent: z.string().optional(),
  tab: z.enum(CATEGORY_TABS).optional().catch(undefined),
  q: z.string().optional(),
});
