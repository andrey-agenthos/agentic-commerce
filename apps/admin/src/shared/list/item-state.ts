type ItemPatch = { item?: string | undefined; edit?: string | undefined };

/**
 * The transitions of a list's detail surfaces, all URL state (F25 §12.8.1): `?item=<id>` opens the
 * read-only sheet, `&edit=1` the edit dialog over it, `?item=new` the create dialog.
 */
export function itemHandlers(item: string | undefined, apply: (patch: ItemPatch) => void) {
  return {
    /** Closes the sheet and any dialog. */
    onClose: () => {
      apply({ item: undefined, edit: undefined });
    },
    /** Opens the edit dialog over a sheet. */
    onEdit: (id: string) => {
      apply({ item: id, edit: '1' });
    },
    /** Closes the form dialog: back to the sheet after an edit, back to the list after a create. */
    onCloseForm: () => {
      apply(item === 'new' ? { item: undefined, edit: undefined } : { edit: undefined });
    },
    /** Opens a sheet (a row, or the "View" link of a create toast). */
    onOpenItem: (id: string) => {
      apply({ item: id, edit: undefined });
    },
  };
}
