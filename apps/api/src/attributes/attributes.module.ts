import {
  attributeBulkAssign,
  attributeBulkCreate,
  catalogCompleteness,
  attributeBulkDelete,
  attributeBulkTranslate,
  attributeChangeUnit,
  attributeConvertInputType,
  attributeValidateExisting,
  attributeBulkUpdate,
  attributeBulkUpsert,
  attributeChangeSlug,
  attributeCreate,
  attributeDelete,
  attributeGet,
  attributeList,
  attributeTranslate,
  attributeGroupCreate,
  attributeGroupDelete,
  attributeGroupList,
  attributeGroupReorder,
  attributeGroupTranslate,
  attributeGroupUpdate,
  attributeUpdate,
  attributeUsage,
  attributeValueArchive,
  attributeValueBulkCreate,
  attributeValueBulkDelete,
  attributeValueCreate,
  attributeValueDelete,
  attributeValueFindDuplicates,
  attributeValueList,
  attributeValueMerge,
  attributeValueReorder,
  attributeValueTranslate,
  attributeValueUnarchive,
  attributeValueUpdate,
  productTypeAssignAttributes,
  productTypeBulkDelete,
  productTypeCreate,
  productTypeDelete,
  productTypeDuplicate,
  productTypeGet,
  productTypeMoveAttributeLevel,
  productTypeList,
  productTypeReorderAttributes,
  productTypeUnassignAttributes,
  productTypeUpdate,
  productTypeUpdateAttributeAssignment,
  storefrontAttributeGet,
  storefrontAttributeList,
  storefrontAttributeValueList,
  storefrontProductFacets,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { attributeHandlers } from './attribute.handlers.js';
import { conversionHandlers } from './conversion.handlers.js';
import { groupHandlers } from './group.handlers.js';
import { productTypeHandlers } from './product-type.handlers.js';
import { DatabaseAttributeGroups } from './groups.js';
import { assignmentHandlers } from './assignment.handlers.js';
import { DatabaseAttributeAssignments } from './assignments.js';
import { CompletenessService } from './completeness.js';
import { DatabaseProductOwners } from './owners.js';
import { SchemaChangeEngine } from './schema-change.js';
import {
  AnyLocale,
  NoReferenceTargets,
  UnverifiedTaxClasses,
  UnverifiedAssets,
  UtcStoreContext,
  type AttributeDependencies,
} from './ports.js';
import { attributeStorefrontHandlers } from './storefront.js';
import { KeyChannelAccess } from '../products/ports.js';
import { usageHandler } from './usage.js';
import { valueHandlers } from './value.handlers.js';

const ATTRIBUTE_DEPENDENCIES = Symbol('ATTRIBUTE_DEPENDENCIES');

export type AttributesModuleOptions = Partial<AttributeDependencies>;

/**
 * Binds the `attribute.*` and `attribute_value.*` operations (F06.1). F09 (swatch assets), F05.7
 * (locales) pass their ports to `forRoot` when they land; the `attribute_group.*` operations (F06.4) are bound here too.
 */
/** The options with the real adapters (or stubs, for modules not built yet) filled in. */
export function resolveAttributeDependencies(
  options: AttributesModuleOptions = {},
): AttributeDependencies {
  const audit: AuditWriter = options.audit ?? new DatabaseAuditWriter();
  const assets = options.assets ?? new UnverifiedAssets();
  const store = options.store ?? new UtcStoreContext();
  return {
    assets,
    locales: options.locales ?? new AnyLocale(),
    groups: options.groups ?? new DatabaseAttributeGroups(),
    store,
    targets: options.targets ?? new NoReferenceTargets(),
    taxClasses: options.taxClasses ?? new UnverifiedTaxClasses(),
    owners: options.owners ?? new DatabaseProductOwners({ assets, store }),
    schemaChange: options.schemaChange ?? new SchemaChangeEngine(),
    audit,
  };
}

@Module({})
export class AttributesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(ATTRIBUTE_DEPENDENCIES) private readonly deps: AttributeDependencies,
  ) {}

  static forRoot(options: AttributesModuleOptions = {}): DynamicModule {
    const deps = resolveAttributeDependencies(options);
    const audit = deps.audit;
    return {
      module: AttributesModule,
      providers: [
        { provide: ATTRIBUTE_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: audit },
      ],
    };
  }

  onModuleInit(): void {
    const a = attributeHandlers(this.deps);
    const v = valueHandlers(this.deps);
    const g = groupHandlers(this.deps);
    const t = productTypeHandlers(this.deps);
    const assignments = new DatabaseAttributeAssignments(this.deps);
    const x = assignmentHandlers(this.deps, assignments, new CompletenessService());
    this.handlers.implement(attributeList, a.list);
    this.handlers.implement(attributeGet, a.get);
    this.handlers.implement(attributeCreate, a.create);
    this.handlers.implement(attributeUpdate, a.update);
    this.handlers.implement(attributeChangeSlug, a.changeSlug);
    this.handlers.implement(attributeDelete, a.delete);
    this.handlers.implement(attributeBulkCreate, a.bulkCreate);
    this.handlers.implement(attributeBulkUpsert, a.bulkUpsert);
    this.handlers.implement(attributeBulkUpdate, a.bulkUpdate);
    this.handlers.implement(attributeBulkDelete, a.bulkDelete);
    this.handlers.implement(attributeTranslate, a.translate);
    this.handlers.implement(attributeBulkTranslate, a.bulkTranslate);
    this.handlers.implement(attributeGroupList, g.list);
    this.handlers.implement(attributeGroupCreate, g.create);
    this.handlers.implement(attributeGroupUpdate, g.update);
    this.handlers.implement(attributeGroupReorder, g.reorder);
    this.handlers.implement(attributeGroupDelete, g.delete);
    this.handlers.implement(attributeGroupTranslate, g.translate);
    this.handlers.implement(productTypeList, t.list);
    this.handlers.implement(productTypeGet, t.get);
    this.handlers.implement(productTypeCreate, t.create);
    this.handlers.implement(productTypeUpdate, t.update);
    this.handlers.implement(productTypeAssignAttributes, t.assignAttributes);
    this.handlers.implement(productTypeUnassignAttributes, t.unassignAttributes);
    this.handlers.implement(productTypeUpdateAttributeAssignment, t.updateAttributeAssignment);
    this.handlers.implement(productTypeReorderAttributes, t.reorderAttributes);
    this.handlers.implement(productTypeMoveAttributeLevel, t.moveAttributeLevel);
    this.handlers.implement(productTypeDuplicate, t.duplicate);
    this.handlers.implement(productTypeDelete, t.delete);
    this.handlers.implement(productTypeBulkDelete, t.bulkDelete);
    const sf = attributeStorefrontHandlers(this.deps, new KeyChannelAccess());
    this.handlers.implement(storefrontAttributeList, sf.list);
    this.handlers.implement(storefrontAttributeGet, sf.get);
    this.handlers.implement(storefrontAttributeValueList, sf.valueList);
    this.handlers.implement(storefrontProductFacets, sf.facets);
    this.handlers.implement(attributeValueList, v.list);
    this.handlers.implement(attributeValueCreate, v.create);
    this.handlers.implement(attributeValueBulkCreate, v.bulkCreate);
    this.handlers.implement(attributeValueUpdate, v.update);
    this.handlers.implement(attributeValueReorder, v.reorder);
    this.handlers.implement(attributeValueArchive, v.archive);
    this.handlers.implement(attributeValueUnarchive, v.unarchive);
    this.handlers.implement(attributeValueDelete, v.delete);
    this.handlers.implement(attributeValueMerge, v.merge);
    this.handlers.implement(attributeValueFindDuplicates, v.findDuplicates);
    this.deps.schemaChange.register('attribute_value.delete', (input, context) =>
      v.delete(input as Parameters<typeof v.delete>[0], context),
    );
    this.handlers.implement(attributeValueBulkDelete, v.bulkDelete);
    this.handlers.implement(attributeValueTranslate, v.translate);
    this.handlers.implement(attributeBulkAssign, x.bulkAssign);
    this.handlers.implement(catalogCompleteness, x.completeness);
    const k = conversionHandlers(this.deps);
    this.handlers.implement(attributeConvertInputType, k.convertInputType);
    this.handlers.implement(attributeChangeUnit, k.changeUnit);
    this.handlers.implement(attributeUsage, usageHandler(this.deps));
    this.handlers.implement(attributeValidateExisting, k.validateExisting);
    this.deps.schemaChange.register('attribute.convert_input_type', (input, context) =>
      k.convertInputType(input as Parameters<typeof k.convertInputType>[0], context),
    );
    this.deps.schemaChange.register('attribute.change_unit', (input, context) =>
      k.changeUnit(input as Parameters<typeof k.changeUnit>[0], context),
    );
  }
}
