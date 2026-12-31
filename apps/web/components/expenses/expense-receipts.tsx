'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileImage, FileText, RefreshCw, Trash2, Upload } from 'lucide-react';
import { api, date, reachServer, save } from '@/lib/api';
import { receiptSize } from '@/lib/expense-presentation';
import type { ExpenseReceipt, ExpenseRecord } from '@/lib/expense-types';
import { Button, Empty, ErrorMessage, Field, Form, Modal, SectionTitle, value } from '../ui';

type UploadIntent = { id: string; uploadUrl: string; expiresInSeconds: number; expenseVersion: number };
type Attempt = { file: File; intent?: UploadIntent; uploaded: boolean };

export function ExpenseReceipts({
  expense,
  onChanged,
  onBusy,
  onReload,
}: {
  expense: ExpenseRecord;
  onChanged: (message: string) => void;
  onBusy: (busy: boolean) => void;
  onReload: () => Promise<void>;
}) {
  const version = useRef(expense.version);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [attempt, setAttempt] = useState<Attempt | null>(null),
    [remove, setRemove] = useState<ExpenseReceipt | null>(null);
  const [downloading, setDownloading] = useState('');
  const receipts = useMemo(() => expense.receipts ?? [], [expense.receipts]),
    current = receipts.filter((receipt) => !receipt.deletedAt);
  useEffect(() => {
    version.current = Math.max(version.current, expense.version);
  }, [expense.version]);
  useEffect(() => {
    if (
      attempt?.intent &&
      receipts.some((receipt) => receipt.id === attempt.intent!.id && (receipt.status === 'READY' || receipt.deletedAt))
    )
      setAttempt(null);
  }, [receipts, attempt]);
  useEffect(() => {
    onBusy(busy);
  }, [busy, onBusy]);
  async function upload(next: Attempt) {
    setBusy(true);
    setError('');
    setAttempt(next);
    try {
      if (!['image/png', 'image/jpeg', 'application/pdf'].includes(next.file.type))
        throw new Error('Choose a PNG, JPEG or PDF receipt.');
      if (!next.file.size || next.file.size > 20 * 1024 * 1024)
        throw new Error('Receipt files must be between 1 byte and 20 MiB.');
      if (!next.intent) {
        next = {
          ...next,
          intent: await save<UploadIntent>(`expenses/${expense.id}/receipts`, {
            version: version.current,
            fileName: next.file.name,
            contentType: next.file.type,
            size: next.file.size,
          }),
        };
        version.current = next.intent!.expenseVersion;
        setAttempt(next);
      }
      if (!next.uploaded) {
        const put = await reachServer(next.intent!.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': next.file.type },
          body: next.file,
        });
        if (!put.ok)
          throw new Error(
            'Upload did not finish. Retry within five minutes, or remove the pending receipt and select the file again.',
          );
        next = { ...next, uploaded: true };
        setAttempt(next);
      }
      const result = await save<{ expenseVersion: number }>(`expense-receipts/${next.intent!.id}/complete`, {});
      version.current = result.expenseVersion;
      setAttempt(null);
      onChanged('Receipt uploaded and verified.');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to upload receipt.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card expense-receipts">
      <SectionTitle
        title="Private receipts"
        description={`${current.length} of 10 receipt slots · PNG, JPEG or PDF · up to 20 MiB each`}
        action={
          expense.permissions.canManageReceipts && (
            <label
              className={`button secondary upload-button ${busy || current.length >= 10 || attempt ? 'disabled' : ''}`}
            >
              <Upload size={15} />
              Add receipt
              <input
                type="file"
                accept="image/png,image/jpeg,application/pdf"
                aria-label="Upload expense receipt"
                disabled={busy || current.length >= 10 || !!attempt}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void upload({ file, uploaded: false });
                }}
              />
            </label>
          )
        }
      />
      {error && (
        <>
          <ErrorMessage message={error} />
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void onReload()}>
            <RefreshCw size={14} />
            Reload current record
          </Button>
          <p className="expense-help">
            If the connection was interrupted, reload to check for a saved or pending receipt before retrying. Remove an
            expired pending upload before selecting the file again.
          </p>
        </>
      )}
      {attempt && (
        <div className="expense-upload-attempt">
          <div>
            <strong>{attempt.file.name}</strong>
            <small>
              {busy
                ? attempt.uploaded
                  ? 'Verifying and sealing receipt…'
                  : 'Uploading receipt…'
                : 'Upload needs attention. Your expense remains recorded.'}
            </small>
          </div>
          {!busy && (
            <>
              <Button
                variant="secondary"
                disabled={!expense.permissions.canManageReceipts && !attempt.uploaded}
                onClick={() => void upload(attempt)}
              >
                <RefreshCw size={14} />
                Retry
              </Button>
              {attempt.intent && expense.permissions.canManageReceipts ? (
                <Button
                  variant="ghost"
                  onClick={() =>
                    setRemove({
                      id: attempt.intent!.id,
                      expenseId: expense.id,
                      fileName: attempt.file.name,
                      contentType: attempt.file.type as ExpenseReceipt['contentType'],
                      size: attempt.file.size,
                      status: 'PENDING',
                      createdAt: '',
                      completedAt: null,
                      deletedAt: null,
                    })
                  }
                >
                  Remove pending
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setAttempt(null);
                    setError('');
                  }}
                >
                  Cancel upload
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {!current.length && !attempt ? (
        <Empty
          title="No receipts attached"
          text={
            expense.permissions.canManageReceipts
              ? 'Attach the supporting receipt after recording an expense.'
              : 'No receipt was saved with this expense.'
          }
        />
      ) : (
        <div className="expense-receipt-list">
          {current.map((receipt) => (
            <div key={receipt.id}>
              <span className="square-icon">
                {receipt.contentType === 'application/pdf' ? <FileText size={21} /> : <FileImage size={21} />}
              </span>
              <div>
                <strong>{receipt.fileName}</strong>
                <small>
                  {receiptSize(receipt.size)} ·{' '}
                  {receipt.status === 'READY'
                    ? `Verified ${date(receipt.completedAt)}`
                    : 'Pending upload — remove and upload again if interrupted'}
                </small>
              </div>
              {receipt.status === 'READY' && (
                <Button
                  variant="ghost"
                  busy={downloading === receipt.id}
                  onClick={async () => {
                    setDownloading(receipt.id);
                    setError('');
                    try {
                      const result = await api<{ url: string }>(`expense-receipts/${receipt.id}/download`);
                      const anchor = document.createElement('a');
                      anchor.href = result.url;
                      anchor.rel = 'noopener noreferrer';
                      anchor.target = '_blank';
                      document.body.appendChild(anchor);
                      anchor.click();
                      anchor.remove();
                    } catch (error) {
                      setError(error instanceof Error ? error.message : 'Receipt download failed.');
                    } finally {
                      setDownloading('');
                    }
                  }}
                >
                  <Download size={14} />
                  Download
                </Button>
              )}
              {expense.permissions.canManageReceipts && (
                <button
                  type="button"
                  className="icon-button"
                  disabled={busy}
                  aria-label={`Remove ${receipt.fileName}`}
                  onClick={() => setRemove(receipt)}
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {!expense.permissions.canManageReceipts && current.length > 0 && (
        <p className="expense-help">
          Receipts are read-only for your current access to this expense. Paid and deleted expense evidence is retained.
        </p>
      )}
      {remove && (
        <Modal title="Remove receipt" subtitle={remove.fileName} onClose={() => setRemove(null)}>
          <Form
            onCancel={() => setRemove(null)}
            submitLabel="Remove receipt"
            onSubmit={async (data) => {
              const result = await save<{ expenseVersion: number }>(
                `expense-receipts/${remove.id}`,
                { version: version.current, reason: value(data, 'reason') },
                'DELETE',
              );
              version.current = result.expenseVersion;
              if (attempt?.intent?.id === remove.id) setAttempt(null);
              setRemove(null);
              setError('');
              onChanged('Receipt removed. Its history is retained.');
            }}
          >
            <p className="expense-notice">
              Remove this receipt from the current expense? Retained history and sealed files are preserved.
            </p>
            <Field label="Reason" required>
              <textarea name="reason" rows={3} required maxLength={1000} />
            </Field>
          </Form>
        </Modal>
      )}
    </section>
  );
}
