'use client';

import { useRef, useState } from 'react';
import { ImageUp, Trash2 } from 'lucide-react';
import { reachServer, save, type Company } from '@/lib/api';
import {
  brandingFormPayload,
  footerSizeOptions,
  headerChoiceOn,
  headerChoices,
  headerLayoutOptions,
  headerStyleOptions,
  logoProblem,
  logoSizeOptions,
} from '@/lib/branding';
import { Button, ErrorMessage, Field, Form, SectionTitle, Select } from './ui';
import { DocumentPreview } from './document-preview';
import type { PreviewKind } from '@/lib/document-preview';

type Logo = { id: string; fileName: string; width: number | null; height: number | null } | null;

/**
 * The logo, brand colors and how quote, invoice and statement PDFs are headed. Administrators only (the settings
 * page).
 */
export function BrandingSettings({
  company,
  notify,
}: {
  company: Company & { logo?: Logo };
  notify: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const logo = company.logo ?? null;
  // The form's unsaved values, read just after each change (a color picker updates its text field first).
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null),
    [draftProblem, setDraftProblem] = useState(''),
    [previewKind, setPreviewKind] = useState<PreviewKind>('QUOTE');
  function readDraft(target: EventTarget) {
    const form = (target as HTMLElement).closest?.('form');
    if (!form) return;
    setTimeout(() => {
      try {
        setDraft(brandingFormPayload(new FormData(form)));
        setDraftProblem('');
      } catch (problem) {
        setDraftProblem(problem instanceof Error ? problem.message : 'Check the colors.');
      }
    }, 0);
  }
  async function upload(file: File) {
    setError('');
    const problem = logoProblem(file);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      const intent = await save<{ id: string; uploadUrl: string }>('settings/logo', {
        fileName: file.name,
        contentType: file.type,
        size: file.size,
      });
      const put = await reachServer(intent.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': file.type },
        body: file,
      });
      if (!put.ok) throw new Error('The logo could not be uploaded. Try again.');
      await save(`settings/logo/${intent.id}/complete`, {});
      notify(logo ? 'Logo replaced.' : 'Logo added.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The logo could not be uploaded.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }
  async function remove() {
    setError('');
    setBusy(true);
    try {
      await save('settings/logo', {}, 'DELETE');
      notify('Logo removed.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The logo could not be removed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card branding-card">
      <SectionTitle
        title="Branding"
        description="Your logo and colors on quotes, invoices, statements and the client portal. Emails to clients show your logo too."
      />
      <div className="branding-logo">
        <div className="logo-frame">
          {logo ? (
            <img src={`/api/v1/settings/logo?v=${logo.id}`} alt="Company logo" />
          ) : (
            <span className="muted">No logo yet</span>
          )}
        </div>
        <div>
          <p className="muted">
            {logo
              ? `${logo.fileName}${logo.width && logo.height ? ` · ${logo.width} × ${logo.height}px` : ''}`
              : 'PNG or JPG, up to 5 MB. Without a logo, documents show your company name.'}
          </p>
          <div className="action-group">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              hidden
              aria-label="Logo file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            <Button variant="secondary" busy={busy} onClick={() => input.current?.click()}>
              <ImageUp size={16} />
              {logo ? 'Replace logo' : 'Add logo'}
            </Button>
            {logo && (
              <Button variant="ghost" busy={busy} onClick={remove}>
                <Trash2 size={16} />
                Remove logo
              </Button>
            )}
          </div>
        </div>
      </div>
      {error && <ErrorMessage message={error} />}
      <div onChange={(event) => readDraft(event.target)} onInput={(event) => readDraft(event.target)}>
        <Form
          submitLabel="Save branding"
          onSubmit={async (data) => {
            await save('settings', brandingFormPayload(data), 'PATCH');
            notify('Branding updated.');
          }}
        >
          <div className="form-row">
            <ColorField name="brandColor" label="Main brand color" initial={company.brandColor} />
            <ColorField name="accentColor" label="Accent color" initial={company.accentColor} />
          </div>
          <div className="form-row">
            <ColorField
              name="documentHeaderColor"
              label="PDF header color"
              initial={company.documentHeaderColor}
              hint="Leave empty to use the main brand color."
            />
            <Field label="Logo size on PDFs">
              <Select name="logoSize" defaultValue={company.logoSize ?? 'MEDIUM'}>
                {logoSizeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="form-row">
            <Field
              label="Header layout"
              hint="The envelope layouts place the client's mailing address where a #10 window envelope shows it."
            >
              <Select name="documentHeaderLayout" defaultValue={company.documentHeaderLayout ?? 'BASIC'}>
                {headerLayoutOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Header style" hint="Modern fills the header with the header color.">
              <Select name="documentHeaderStyle" defaultValue={company.documentHeaderStyle ?? 'CLEAN'}>
                {headerStyleOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Footer text size" hint="The page footer and the contract or disclaimer.">
              <Select name="documentFooterSize" defaultValue={company.documentFooterSize ?? 'SMALL'}>
                {footerSizeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <fieldset className="header-choices">
            <legend>Show in the PDF header</legend>
            {headerChoices.map((choice) => (
              <label key={choice.key} className="inline-checkbox">
                <input
                  type="checkbox"
                  name={choice.key}
                  defaultChecked={headerChoiceOn(choice, company as unknown as Record<string, unknown>)}
                />
                {choice.label}
              </label>
            ))}
          </fieldset>
        </Form>
      </div>
      <DocumentPreview kind={previewKind} onKind={setPreviewKind} branding={draft} problem={draftProblem} />
    </section>
  );
}

function ColorField({
  name,
  label,
  initial,
  hint,
}: {
  name: string;
  label: string;
  initial?: string | null;
  hint?: string;
}) {
  const [text, setText] = useState(initial ?? '');
  const swatch = /^#?[0-9a-fA-F]{6}$/.test(text.trim()) ? `#${text.trim().replace(/^#/, '')}` : null;
  return (
    <Field label={label} hint={hint ?? 'A HEX code such as #2F6B4F. Leave empty for none.'}>
      <div className="color-input">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={swatch ?? '#ffffff'}
          onChange={(event) => setText(event.target.value.toUpperCase())}
        />
        <input
          name={name}
          aria-label={label}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="#2F6B4F"
          maxLength={7}
        />
      </div>
    </Field>
  );
}
