import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import {
  EditorContent,
  useEditor,
  useEditorState,
  type Editor,
  type JSONContent,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useState } from 'react';
import { useFormat, useT, type MessageDescriptor } from '../i18n';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { inputClass } from '../ui/input';
import { inputMessages } from './messages';
import {
  EMPTY_DOC,
  blockCount,
  byteSize,
  hasLevelOneHeading,
  imagesWithoutAlt,
  isAllowedLink,
} from './rich-text';

type RichTextEditorProps = {
  /** ProseMirror JSON as stored in `jsonb` (04 §3). */
  value: JSONContent | null;
  onChange?: (value: JSONContent) => void;
  /** Names the editable region. */
  label: string;
  /** The same component renders read-only content (F25 12.11). */
  readOnly?: boolean;
  /** Limits from the module's field definition; the footer counts against them. */
  maxBytes?: number;
  maxBlocks?: number;
  /** Opens the host's asset picker; resolves with the chosen image, or null when cancelled. */
  pickImage?: () => Promise<{ src: string; alt: string } | null>;
};

const GLYPH = {
  bold: 'B',
  italic: 'I',
  underline: 'U',
  strike: 'S',
  code: '</>',
  link: '↗',
  bullets: '•',
  numbers: '1.',
  quote: '“',
  codeBlock: '{ }',
  rule: '―',
  image: '▣',
  undo: '↶',
  redo: '↷',
} as const;

const HEADING_GLYPH = { 2: 'H2', 3: 'H3', 4: 'H4' } as const;

// Module scope (FE-71): extension identity must not change between renders.
const EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [2, 3, 4] },
    link: { openOnClick: false, autolink: false, isAllowedUri: (url) => isAllowedLink(url) },
  }),
  Image,
  Placeholder.configure({ placeholder: '' }),
];

function ToolbarButton({
  label,
  active = false,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <Button
      size="sm"
      variant={active ? 'secondary' : 'ghost'}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      title={label}
      onMouseDown={(event) => {
        // Keep the selection in the editor.
        event.preventDefault();
      }}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function Toolbar({
  editor,
  pickImage,
}: {
  editor: Editor;
  pickImage: RichTextEditorProps['pickImage'];
}) {
  const t = useT();
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');
  const [linkBad, setLinkBad] = useState(false);
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'),
      italic: e.isActive('italic'),
      underline: e.isActive('underline'),
      strike: e.isActive('strike'),
      code: e.isActive('code'),
      link: e.isActive('link'),
      h2: e.isActive('heading', { level: 2 }),
      h3: e.isActive('heading', { level: 3 }),
      h4: e.isActive('heading', { level: 4 }),
      bullets: e.isActive('bulletList'),
      numbers: e.isActive('orderedList'),
      quote: e.isActive('blockquote'),
      codeBlock: e.isActive('codeBlock'),
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();
  const headings: { level: 2 | 3 | 4; active: boolean }[] = [
    { level: 2, active: state.h2 },
    { level: 3, active: state.h3 },
    { level: 4, active: state.h4 },
  ];

  function applyLink() {
    if (link === '') {
      chain().unsetLink().run();
    } else if (isAllowedLink(link)) {
      chain().setLink({ href: link }).run();
    } else {
      setLinkBad(true);
      return;
    }
    setLinkOpen(false);
    setLink('');
    setLinkBad(false);
  }

  const b = (message: MessageDescriptor) => t(message);
  return (
    <div
      role="toolbar"
      aria-label={t(inputMessages.richTextToolbar)}
      className="border-border flex flex-wrap items-center gap-0.5 border-b p-1"
    >
      <ToolbarButton
        label={b(inputMessages.richBold)}
        active={state.bold}
        onClick={() => chain().toggleBold().run()}
      >
        {GLYPH.bold}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richItalic)}
        active={state.italic}
        onClick={() => chain().toggleItalic().run()}
      >
        {GLYPH.italic}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richUnderline)}
        active={state.underline}
        onClick={() => chain().toggleUnderline().run()}
      >
        {GLYPH.underline}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richStrike)}
        active={state.strike}
        onClick={() => chain().toggleStrike().run()}
      >
        {GLYPH.strike}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richCode)}
        active={state.code}
        onClick={() => chain().toggleCode().run()}
      >
        {GLYPH.code}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richLink)}
        active={state.link}
        onClick={() => {
          setLinkOpen(!linkOpen);
        }}
      >
        {GLYPH.link}
      </ToolbarButton>
      {headings.map((heading) => (
        <ToolbarButton
          key={heading.level}
          label={t(inputMessages.richHeading, { level: heading.level })}
          active={heading.active}
          onClick={() => chain().toggleHeading({ level: heading.level }).run()}
        >
          {HEADING_GLYPH[heading.level]}
        </ToolbarButton>
      ))}
      <ToolbarButton
        label={b(inputMessages.richBullets)}
        active={state.bullets}
        onClick={() => chain().toggleBulletList().run()}
      >
        {GLYPH.bullets}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richNumbers)}
        active={state.numbers}
        onClick={() => chain().toggleOrderedList().run()}
      >
        {GLYPH.numbers}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richQuote)}
        active={state.quote}
        onClick={() => chain().toggleBlockquote().run()}
      >
        {GLYPH.quote}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richCodeBlock)}
        active={state.codeBlock}
        onClick={() => chain().toggleCodeBlock().run()}
      >
        {GLYPH.codeBlock}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richDelimiter)}
        onClick={() => chain().setHorizontalRule().run()}
      >
        {GLYPH.rule}
      </ToolbarButton>
      {pickImage ? (
        <ToolbarButton
          label={b(inputMessages.richImage)}
          onClick={() => {
            void pickImage().then((picked) => {
              if (picked) chain().setImage({ src: picked.src, alt: picked.alt }).run();
            });
          }}
        >
          {GLYPH.image}
        </ToolbarButton>
      ) : null}
      <ToolbarButton
        label={b(inputMessages.richUndo)}
        disabled={!state.canUndo}
        onClick={() => chain().undo().run()}
      >
        {GLYPH.undo}
      </ToolbarButton>
      <ToolbarButton
        label={b(inputMessages.richRedo)}
        disabled={!state.canRedo}
        onClick={() => chain().redo().run()}
      >
        {GLYPH.redo}
      </ToolbarButton>
      {linkOpen ? (
        <form
          className="flex w-full items-center gap-1 p-1"
          onSubmit={(event) => {
            event.preventDefault();
            applyLink();
          }}
        >
          <input
            aria-label={t(inputMessages.richLinkPrompt)}
            className={cn(inputClass, 'max-w-72')}
            value={link}
            aria-invalid={linkBad ? true : undefined}
            onChange={(event) => {
              setLink(event.target.value);
              setLinkBad(false);
            }}
          />
          <Button type="submit" size="sm">
            {t(inputMessages.richLinkApply)}
          </Button>
          {linkBad ? (
            <span role="alert" className="text-bad-fg text-xs">
              {t(inputMessages.richLinkInvalid)}
            </span>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

/**
 * Block editor over Tiptap (F25 12.11): paragraphs, headings 2–4, lists, quote, code, divider,
 * images through the host's picker, links limited to http, https and mailto. Content in and out is
 * ProseMirror JSON; the footer counts bytes and blocks against the field's limits.
 */
export function RichTextEditor({
  value,
  onChange,
  label,
  readOnly = false,
  maxBytes,
  maxBlocks,
  pickImage,
}: RichTextEditorProps) {
  const t = useT();
  const format = useFormat();
  const editor = useEditor({
    extensions: EXTENSIONS,
    content: value ?? EMPTY_DOC,
    editable: !readOnly,
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': label,
        class: 'prose-editor min-h-32 px-3 py-2 text-sm outline-none',
      },
    },
    onUpdate: ({ editor: current }) => {
      onChange?.(current.getJSON());
    },
  });
  const doc = useEditorState({
    editor,
    selector: ({ editor: e }) => e.getJSON(),
  });
  const bytes = byteSize(doc);
  const blocks = blockCount(doc);
  const over =
    (maxBytes !== undefined && bytes > maxBytes) || (maxBlocks !== undefined && blocks > maxBlocks);
  const missingAlt = imagesWithoutAlt(doc);

  return (
    <div
      className={cn(
        'border-border-strong bg-bg rounded-md border',
        readOnly && 'border-transparent',
      )}
    >
      {!readOnly ? <Toolbar editor={editor} pickImage={pickImage} /> : null}
      <EditorContent editor={editor} />
      {readOnly ? null : (
        <div className="border-border text-muted-fg flex flex-wrap items-center gap-3 border-t px-3 py-1 text-xs">
          <span>{t(inputMessages.richBlocks, { count: blocks })}</span>
          {maxBytes === undefined ? null : (
            <span className={cn(over && 'text-bad-fg')}>
              {t(inputMessages.richBytes, {
                bytes: format.number(bytes),
                max: format.number(maxBytes),
              })}
            </span>
          )}
          {hasLevelOneHeading(doc) ? <span role="status">{t(inputMessages.richNoH1)}</span> : null}
          {missingAlt > 0 ? <span role="status">{t(inputMessages.richImageNoAlt)}</span> : null}
        </div>
      )}
    </div>
  );
}
