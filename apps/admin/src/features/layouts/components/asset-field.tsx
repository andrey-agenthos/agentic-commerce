import { callOperation } from '@commerce/api-client';
import { assetGet, type Asset } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { AssetPicker, ImageField } from '../../../shared/inputs';
import { Button, Input } from '../../../shared/ui';
import type { FieldSpec } from '../lib/draft';
import { layoutsMessages as m } from '../lib/messages';
import { FieldFrame } from './field-frame';
import {
  listOption,
  numberOption,
  problemOf,
  recordOf,
  textValue,
  type FieldEnv,
  type FieldProblems,
} from './field-support';

type Props = {
  path: string;
  label: string;
  help: string | undefined;
  spec: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  problems: FieldProblems;
  env: FieldEnv;
};

/** §8.2 `asset`: the file, and the description of an image (`alt_override`). */
export function AssetField({
  path,
  label,
  help,
  spec,
  value,
  onChange,
  disabled,
  problems,
  env,
}: Props) {
  const t = useT();
  const format = useFormat();
  const id = useId();
  const current = recordOf(value);
  const assetId = textValue(current['asset_id']);
  const alt = textValue(current['alt_override']);
  const kinds = spec['kinds'] === undefined ? [] : listOption(spec['kinds']);
  const onlyImages = kinds.length === 1 && kinds[0] === 'image';
  const required = spec['alt'] === 'required';
  const ratios = Array.isArray(spec['aspect_ratio'])
    ? listOption(spec['aspect_ratio'])
    : typeof spec['aspect_ratio'] === 'string'
      ? [spec['aspect_ratio']]
      : [];
  const hints = [
    help,
    ratios.length === 0 ? undefined : t(m.fields.ratio, { ratios: format.list([...ratios]) }),
  ].filter((hint) => hint !== undefined);
  const altProblem = problems[`${path}.alt_override`];
  const problem = problemOf(problems, path, ['.alt_override']);
  const sizes = {
    minWidth: numberOption(spec['min_width']),
    minHeight: numberOption(spec['min_height']),
  };

  const choose = (next: string | null) => {
    if (next === null) {
      onChange(null);
      return;
    }
    onChange({ asset_id: next, ...(alt === '' ? {} : { alt_override: alt }) });
    if (!required || alt !== '') return;
    // The library already knows the description of most images.
    void callOperation(env.client, assetGet, { id: next })
      .then((asset) => {
        if (asset.alt) onChange({ asset_id: next, alt_override: asset.alt });
      })
      .catch(() => undefined);
  };

  return (
    <div className="flex flex-col gap-3">
      {onlyImages ? (
        <ImageField
          label={spec['required'] === true ? t(m.fields.required, { name: label }) : label}
          {...(hints.length === 0 ? {} : { help: hints.join(' ') })}
          client={env.client}
          value={assetId === '' ? null : assetId}
          onChange={choose}
          disabled={disabled}
          {...(sizes.minWidth === undefined ? {} : { minWidth: sizes.minWidth })}
          {...(sizes.minHeight === undefined ? {} : { minHeight: sizes.minHeight })}
          error={problem}
        />
      ) : (
        <FieldFrame
          label={label}
          required={spec['required'] === true}
          help={hints.length === 0 ? undefined : hints.join(' ')}
          problem={problem}
        >
          <FileChoice
            kinds={kinds}
            assetId={assetId}
            disabled={disabled}
            onChange={choose}
            env={env}
          />
        </FieldFrame>
      )}
      {assetId === '' ? null : (
        <FieldFrame
          id={`${id}-alt`}
          label={t(m.fields.alt)}
          required={required}
          help={t(m.fields.altHelp)}
          problem={altProblem}
        >
          <Input
            id={`${id}-alt`}
            maxLength={512}
            value={alt}
            disabled={disabled}
            aria-invalid={altProblem === undefined ? undefined : true}
            onChange={(event) => {
              const text = event.target.value;
              onChange({ asset_id: assetId, ...(text === '' ? {} : { alt_override: text }) });
            }}
          />
        </FieldFrame>
      )}
    </div>
  );
}

/** A file of another kind (video, document): its name, choose and remove. */
function FileChoice({
  kinds,
  assetId,
  disabled,
  onChange,
  env,
}: {
  kinds: readonly string[];
  assetId: string;
  disabled: boolean;
  onChange: (id: string | null) => void;
  env: FieldEnv;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: the environment id in the key identifies the client
  const { data: asset } = useQuery({
    queryKey: ['layout-asset', env.client.environmentId, assetId],
    queryFn: () => callOperation(env.client, assetGet, { id: assetId }),
    enabled: assetId !== '',
    staleTime: 60_000,
  });
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className={assetId === '' ? 'text-muted-fg' : ''}>
        {assetId === '' ? t(m.fields.none) : (asset?.name ?? assetId)}
      </span>
      {disabled ? null : (
        <>
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
            }}
          >
            {t(m.fields.chooseFile)}
          </Button>
          {assetId === '' ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange(null);
              }}
            >
              {t(m.fields.remove)}
            </Button>
          )}
        </>
      )}
      <AssetPicker
        api={env.client}
        open={open}
        onOpenChange={setOpen}
        allowUpload
        {...(kinds.length === 0 ? {} : { acceptKinds: kinds as Asset['kind'][] })}
        onConfirm={(assets) => {
          const chosen = assets[0];
          if (chosen) onChange(chosen.id);
          setOpen(false);
        }}
      />
    </div>
  );
}
