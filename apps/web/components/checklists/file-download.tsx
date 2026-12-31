'use client';

import { useState } from 'react';
import { Download } from 'lucide-react';
import { reachServer } from '@/lib/api';
import { Button, ErrorMessage } from '../ui';

export function ChecklistFileDownload({
  path,
  fileName,
  label = 'Download PDF',
  type = 'application/pdf',
  disabled,
}: {
  path: string;
  fileName: string;
  label?: string;
  type?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <div className="checklist-download">
      <Button
        type="button"
        variant="secondary"
        busy={busy}
        disabled={disabled}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const response = await reachServer(`/api/v1/${path}`, {
              credentials: 'include',
              headers: { Accept: type },
            });
            if (!response.ok) {
              const body = (await response.json().catch(() => null)) as { message?: string | string[] } | null;
              throw new Error(
                Array.isArray(body?.message)
                  ? body.message.join('. ')
                  : body?.message || `Download failed (${response.status}).`,
              );
            }
            if (!response.headers.get('Content-Type')?.includes(type))
              throw new Error('The server did not return the expected file.');
            const url = URL.createObjectURL(await response.blob());
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = fileName;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Download failed.');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download size={14} />
        {label}
      </Button>
      {error && <ErrorMessage message={error} />}
    </div>
  );
}
