// The chain moved to @commerce/db (F02.11) so the worker's daily verify job shares it.
export {
  entryHash,
  monthWindow,
  verifyChain,
  type ChainRow,
  type ChainVerdict,
  type HashedEntry,
} from '@commerce/db';
