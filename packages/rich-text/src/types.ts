/** The canonical rich-text document (F21 §8.1.1): an ordered list of typed blocks. */
export type Block = {
  id: string;
  type: string;
  data: Record<string, unknown>;
};
export type RichTextDocument = {
  time: number;
  version: string;
  blocks: Block[];
};

/** A problem found while normalizing. `path` is relative to the document (`blocks[2].data.asset_id`). */
export type Issue = {
  code: string;
  path: string;
  details?: Record<string, unknown>;
};

/** Something the library changed instead of rejecting (BR-F21-20): returned as `warnings`. */
export type Warning = Issue;

/** An `asset_id` in a block, with the asset kinds that block accepts. */
export type AssetRef = { asset_id: string; path: string; block_type: string; kinds: string[] };
export type EntityRef = {
  entity_type: 'product' | 'variant' | 'collection' | 'category' | 'brand' | 'page';
  id: string;
  path: string;
};

export type NormalizeResult = {
  document: RichTextDocument;
  plaintext: string;
  warnings: Warning[];
  asset_refs: AssetRef[];
  entity_refs: EntityRef[];
};
