'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { reachServer } from '@/lib/api';
import { Button, ErrorMessage } from './ui';

/** Fetch an authenticated API PDF and save it; rejects with the server's message when the response is not a PDF. */
export async function downloadPdf(path: string, filename: string) {
  const response = await reachServer(`/api/v1/${path}`, {
    credentials: 'include',
    headers: { Accept: 'application/pdf' },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string | string[] } | null;
    throw new Error(
      Array.isArray(body?.message)
        ? body.message.join('. ')
        : body?.message || `PDF download failed (${response.status}).`,
    );
  }
  if (!response.headers.get('content-type')?.includes('application/pdf'))
    throw new Error('The server did not return a PDF. Please try again.');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PdfFileDownload({ path, filename, label }: { path: string; filename: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      await downloadPdf(path, filename);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to download this PDF.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="pdf-download">
      <Button variant="secondary" busy={busy} onClick={download}>
        <Download size={15} />
        {label}
      </Button>
      {error && <ErrorMessage message={error} />}
    </div>
  );
}

export function PdfDownload({
  kind,
  id,
  number,
}: {
  kind: 'quotes' | 'invoices';
  id: string;
  number?: number | string;
}) {
  return (
    <PdfFileDownload
      path={`${kind}/${encodeURIComponent(id)}/pdf`}
      filename={`${kind === 'quotes' ? 'quote' : 'invoice'}-${String(number || id).replace(/[^a-zA-Z0-9_-]/g, '')}.pdf`}
      label="Download PDF"
    />
  );
}
