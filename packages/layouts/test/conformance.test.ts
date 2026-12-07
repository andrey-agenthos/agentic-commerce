import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkCompatibility,
  checkReferences,
  classifyChange,
  publishedForm,
  switchSectionLayout,
  validateDefinitions,
  validateDocument,
  type AssetFacts,
  type Definitions,
  type EntityFacts,
  type Issue,
  type LayoutDocument,
  type LayoutUsage,
  type SectionNode,
  type TargetType,
} from '../src/index.js';
import { applyPatch, keyed, load, shop, type PatchOp } from './fixtures.js';

// The conformance suite (F27.1): every storefront SDK runs the same fixtures against its own
// implementation. `fixtures/*.json` and `schema/definitions.schema.json` are the contract.

const schema = JSON.parse(
  readFileSync(new URL('../schema/definitions.schema.json', import.meta.url), 'utf8'),
) as object;
const ajv = new Ajv2020({ allErrors: true, strict: false });
const schemaValid = ajv.compile(schema);

type Expect = { code: string; path: string };

describe('definitions (§8.1, BR-F27-01)', () => {
  const { cases } = load<{
    cases: { name: string; patch: PatchOp[]; schema_valid: boolean; issues: Expect[] }[];
  }>('definitions');
  it.each(cases)('$name', (testCase) => {
    const input = applyPatch(shop(), testCase.patch);
    expect(schemaValid(input), JSON.stringify(schemaValid.errors?.slice(0, 3))).toBe(
      testCase.schema_valid,
    );
    const result = validateDefinitions(input);
    expect(keyed(result.issues)).toEqual(keyed(testCase.issues));
    expect(result.valid).toBe(testCase.issues.length === 0);
  });
});

describe('documents (§8.4, BR-F27-10…15)', () => {
  type Case = {
    name: string;
    phase: 'write' | 'publish';
    template?: string;
    target_type?: TargetType;
    definitions_patch?: PatchOp[];
    previous?: LayoutDocument;
    document: unknown;
    assets?: Record<string, AssetFacts>;
    entities?: Record<string, EntityFacts>;
    expect: {
      valid: boolean;
      issues: Expect[];
      warnings?: Expect[];
      node_ids_kept?: string[];
      node_ids_replaced?: string[];
      published_has_unplaced?: boolean;
    };
  };
  const { defaults, cases } = load<{
    defaults: { template: string; target_type: TargetType };
    cases: Case[];
  }>('documents');
  it.each(cases)('$name', (testCase) => {
    const defs = validateDefinitions(applyPatch(shop(), testCase.definitions_patch))
      .definitions as Definitions;
    const result = validateDocument(testCase.document, defs, {
      templateKey: testCase.template ?? defaults.template,
      targetType: testCase.target_type ?? defaults.target_type,
      phase: testCase.phase,
      previous: testCase.previous ?? null,
    });
    const issues: Issue[] = [...result.issues];
    const warnings: Issue[] = [...result.warnings];
    if (testCase.assets || testCase.entities) {
      const facts = checkReferences(result.references, {
        assets: new Map(Object.entries(testCase.assets ?? {})),
        entities: new Map(Object.entries(testCase.entities ?? {})),
      });
      issues.push(...facts.issues);
      warnings.push(...facts.warnings);
    }
    expect(keyed(issues)).toEqual(keyed(testCase.expect.issues));
    expect(keyed(warnings)).toEqual(keyed(testCase.expect.warnings ?? []));
    expect(issues.length === 0).toBe(testCase.expect.valid);
    const text = JSON.stringify(result.document);
    for (const id of testCase.expect.node_ids_kept ?? []) expect(text).toContain(id);
    for (const id of testCase.expect.node_ids_replaced ?? []) expect(text).not.toContain(id);
    if (testCase.expect.published_has_unplaced === false && result.document) {
      expect(JSON.stringify(publishedForm(result.document))).not.toContain('unplaced');
      expect(text).toContain('unplaced');
    }
  });
});

describe('layout option switch (BR-F27-14)', () => {
  const { cases } = load<{
    cases: {
      name: string;
      section: SectionNode;
      layout: string;
      expect: { slots: string[]; unplaced: string[]; moved: string[] };
    }[];
  }>('switch');
  it.each(cases)('$name', (testCase) => {
    const result = switchSectionLayout(shop(), testCase.section, testCase.layout);
    expect(Object.keys(result.section.slots).sort()).toEqual(testCase.expect.slots);
    expect((result.section.unplaced ?? []).map((block) => block.id)).toEqual(
      testCase.expect.unplaced,
    );
    expect(result.moved).toEqual(testCase.expect.moved);
  });
});

describe('change classification (§8.5)', () => {
  const { cases } = load<{
    cases: { name: string; old: LayoutDocument; new: LayoutDocument; expect: string }[];
  }>('classify');
  it.each(cases)('$name', (testCase) => {
    expect(classifyChange(testCase.old, testCase.new)).toBe(testCase.expect);
  });
});

describe('compatibility check (§8.6)', () => {
  type Case = {
    name: string;
    before?: null;
    patch: PatchOp[];
    layouts: LayoutUsage[];
    expect: {
      changes?: { kind: string; class: string }[];
      changes_all?: string;
      has?: { kind: string; class: string }[];
      affected?: { layout_id: string; codes: string[] }[];
      blocked: boolean;
    };
  };
  const { cases } = load<{ cases: Case[] }>('compat');
  it.each(cases)('$name', (testCase) => {
    const after = applyPatch(shop(), testCase.patch);
    const before = testCase.before === null ? null : shop();
    const report = checkCompatibility(before, after, testCase.layouts);
    const simple = report.changes.map(({ kind, class: cls }) => ({ kind, class: cls }));
    if (testCase.expect.changes) expect(simple).toEqual(testCase.expect.changes);
    if (testCase.expect.changes_all) {
      expect(simple.length).toBeGreaterThan(0);
      expect(new Set(simple.map((change) => change.class))).toEqual(
        new Set([testCase.expect.changes_all]),
      );
    }
    for (const wanted of testCase.expect.has ?? []) expect(simple).toContainEqual(wanted);
    expect(
      report.affected.map((a) => ({
        layout_id: a.layout_id,
        codes: [...new Set(a.reasons.map((r) => r.code))].sort(),
      })),
    ).toEqual(testCase.expect.affected ?? []);
    expect(report.affected.length > 0 && report.counts.breaking > 0).toBe(testCase.expect.blocked);
    expect(report.counts.affected_layouts).toBe(report.affected.length);
  });
});
