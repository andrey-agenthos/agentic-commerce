import type {
  ResolvedLayout,
  ResolvedLayoutBlock,
  ResolvedLayoutSection,
} from '@commerce/contracts';
import type { ComponentType, CSSProperties, ReactNode } from 'react';
import type { DefinitionSet, FieldsOf } from '../define.js';
import { zoneDefaults } from '../defaults.js';
import { NodeBoundary } from './boundary.js';

// F27 BR-F27-40–42 (slice F27.7): `<LayoutZone>` renders one zone of a resolved layout through
// the storefront's components. Unknown section and block types are skipped with a development
// warning, every node renders in its own error boundary, the template's code defaults render
// when there is no layout, and preview (draft) mode adds the `data-lay-*` annotations the visual
// editor relies on. Server-component safe: no hooks, no state.

export type SectionNode<F = Record<string, unknown>> = Omit<ResolvedLayoutSection, 'fields'> & {
  fields: F;
};
export type BlockNode<F = Record<string, unknown>> = Omit<ResolvedLayoutBlock, 'fields'> & {
  fields: F;
};

export type SectionComponentProps<F = Record<string, unknown>> = {
  section: SectionNode<F>;
  /** The rendered block of each filled slot, by slot key. */
  slots: Record<string, ReactNode>;
  zone: string;
  preview: boolean;
};
export type BlockComponentProps<F = Record<string, unknown>> = {
  block: BlockNode<F>;
  slot: string;
  preview: boolean;
};

/** Props of the component of a section definition: `SectionProps<typeof hero>`. */
export type SectionProps<D> = SectionComponentProps<FieldsOf<D>>;
/** Props of the component of a block definition: `BlockProps<typeof promo>`. */
export type BlockProps<D> = BlockComponentProps<FieldsOf<D>>;

export type LayoutRegistry = {
  sections: Readonly<Record<string, ComponentType<SectionComponentProps<never>>>>;
  blocks: Readonly<Record<string, ComponentType<BlockComponentProps<never>>>>;
};

/** The components of the storefront, keyed by section and block type. */
export function createLayoutRegistry(registry: LayoutRegistry): LayoutRegistry {
  return registry;
}

/** `display: grid` with the layout option's desktop `grid-template-areas`. */
export function gridStyle(areas: ResolvedLayoutSection['areas']): CSSProperties {
  if (!areas) return {};
  return {
    display: 'grid',
    gridTemplateAreas: areas.desktop.map((row) => `"${row}"`).join(' '),
  };
}

/** The `grid-area` of a slot. */
export function slotStyle(slot: string): CSSProperties {
  return { gridArea: slot };
}

const warn = (message: string) => {
  if (process.env['NODE_ENV'] !== 'production') console.warn(`[layouts] ${message}`);
};

const ANNOTATION_STYLE: CSSProperties = { display: 'contents' };

/** BR-F27-42: the node annotations, only in preview mode. */
function Annotated(props: {
  preview: boolean;
  node: string;
  type: string;
  zone: string;
  children: ReactNode;
}) {
  if (!props.preview) return props.children;
  return (
    <div
      data-lay-node={props.node}
      data-lay-type={props.type}
      data-lay-zone={props.zone}
      style={ANNOTATION_STYLE}
    >
      {props.children}
    </div>
  );
}

export type LayoutZoneProps = {
  /** The Storefront read; null renders the code defaults (BR-F27-41). */
  layout: ResolvedLayout | null;
  zone: string;
  registry: LayoutRegistry;
  /** The definition set and template whose zone `default` sections are the code defaults. */
  definitions?: DefinitionSet;
  template?: string;
  /** Draft mode: adds `data-lay-node`, `data-lay-type`, `data-lay-zone` to every node. */
  preview?: boolean;
  /** Rendered instead of the defaults when there is no layout and no default section. */
  fallback?: ReactNode;
};

export function LayoutZone(props: LayoutZoneProps) {
  const preview = props.preview ?? false;
  const template = props.layout?.template ?? props.template;
  const sections =
    props.layout?.zones[props.zone] ??
    (props.definitions && template !== undefined
      ? zoneDefaults(props.definitions, template, props.zone)
      : []);
  if (props.layout === null && sections.length === 0) return props.fallback ?? null;
  return sections.map((section) => {
    const Section = props.registry.sections[section.type] as
      ComponentType<SectionComponentProps> | undefined;
    if (!Section) {
      warn(`section type "${section.type}" has no component; skipped.`);
      return null;
    }
    const slots: Record<string, ReactNode> = {};
    for (const [slot, block] of Object.entries(section.slots)) {
      const Block = props.registry.blocks[block.type] as
        ComponentType<BlockComponentProps> | undefined;
      if (!Block) {
        warn(`block type "${block.type}" has no component; skipped.`);
        continue;
      }
      slots[slot] = (
        <NodeBoundary key={block.id} node={block.id} type={block.type}>
          <Annotated preview={preview} node={block.id} type={block.type} zone={props.zone}>
            <Block block={block} slot={slot} preview={preview} />
          </Annotated>
        </NodeBoundary>
      );
    }
    return (
      <NodeBoundary key={section.id} node={section.id} type={section.type}>
        <Annotated preview={preview} node={section.id} type={section.type} zone={props.zone}>
          <Section section={section} slots={slots} zone={props.zone} preview={preview} />
        </Annotated>
      </NodeBoundary>
    );
  });
}
