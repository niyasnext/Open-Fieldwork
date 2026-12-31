'use client';

import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { reachServer } from '@/lib/api';
import { previewKinds, previewRequest, previewTitle, type PreviewKind } from '@/lib/document-preview';
import { Button, ErrorMessage, Select } from './ui';

/**
 * A sample PDF with the unsaved settings. Closed until asked for; while open it is drawn again shortly after each
 * change. Nothing is saved by previewing.
 */
export function DocumentPreview({
  kind,
  onKind,
  branding,
  documents,
  problem,
}: {
  kind: PreviewKind;
  /** Offers Quote, Invoice and Job when given. */ onKind?: (kind: PreviewKind) => void;
  branding?: Record<string, unknown> | null;
  documents?: Record<string, unknown> | null;
  /** A form value the preview cannot use yet (such as a bad color). */ problem?: string;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [url, setUrl] = useState<string | null>(null);
  const shown = useRef<string | null>(null);
  const body = JSON.stringify(previewRequest(kind, { branding, documents }));
  useEffect(() => {
    if (!open || problem) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setBusy(true);
      setError('');
      try {
        const response = await reachServer('/api/v1/settings/document-preview', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'application/pdf' },
          body,
          signal: controller.signal,
        });
        if (!response.ok) {
          const data = (await response.json().catch(() => null)) as { message?: string | string[] } | null;
          throw new Error(
            Array.isArray(data?.message)
              ? data.message.join('. ')
              : data?.message || `The preview could not be drawn (${response.status}).`,
          );
        }
        if (!response.headers.get('Content-Type')?.includes('application/pdf'))
          throw new Error('The preview could not be drawn.');
        const next = URL.createObjectURL(await response.blob());
        if (shown.current) URL.revokeObjectURL(shown.current);
        shown.current = next;
        setUrl(next);
      } catch (failure) {
        if (!controller.signal.aborted)
          setError(failure instanceof Error ? failure.message : 'The preview could not be drawn.');
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, body, problem]);
  useEffect(
    () => () => {
      if (shown.current) URL.revokeObjectURL(shown.current);
    },
    [],
  );
  return (
    <div className="document-preview">
      <div className="document-preview-bar">
        <Button type="button" variant="secondary" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? <EyeOff size={15} /> : <Eye size={15} />}
          {open ? 'Hide preview' : 'Show preview'}
        </Button>
        {open && onKind && (
          <Select
            aria-label="Sample document"
            value={kind}
            onChange={(event) => onKind(event.target.value as PreviewKind)}
          >
            {previewKinds.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </Select>
        )}
        {open && (
          <span className="muted" role="status">
            {busy ? 'Updating preview…' : 'A sample with your unsaved changes. Save to use them on new PDFs.'}
          </span>
        )}
      </div>
      {open && (problem || error) && <ErrorMessage message={problem || error} />}
      {open && url && <iframe className="document-preview-frame" title={previewTitle(kind)} src={url} />}
    </div>
  );
}
