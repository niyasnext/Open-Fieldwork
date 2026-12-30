'use client';

import { useEffect, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { api, save, type Client } from '@/lib/api';
import { mergeDetailLines, mergeMoveLines, type MergePreview } from '@/lib/client-merge';
import { Button, ErrorMessage, Field, Loading, Modal } from './ui';

type Party = { id: string; name: string };

/**
 * Choose the duplicate, confirm which client is primary (it stays) and which is
 * secondary (merged in and deleted), review what moves, then merge. Merges are permanent.
 */
export function MergeClientDialog({
  client,
  onClose,
  onMerged,
}: {
  client: Party;
  onClose: () => void;
  onMerged: (primaryId: string, message: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<Client[] | null>(null);
  const [other, setOther] = useState<Party | null>(null);
  const [swapped, setSwapped] = useState(false);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (other) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api<Client[]>(
        `clients?status=all&limit=20${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`,
      )
        .then((rows) => {
          if (!cancelled) setOptions(rows.filter((row) => row.id !== client.id));
        })
        .catch((failure) => {
          if (!cancelled) setError(failure instanceof Error ? failure.message : 'Unable to find clients.');
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search, other, client.id]);
  const primary = other && swapped ? other : client,
    secondary = other ? (swapped ? client : other) : null;
  const secondaryId = secondary?.id;
  useEffect(() => {
    if (!secondaryId) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreview(null);
    setError('');
    void api<MergePreview>(
      `clients/${encodeURIComponent(primary.id)}/merge-preview?secondaryClientId=${encodeURIComponent(secondaryId)}`,
    )
      .then((result) => {
        if (!cancelled) setPreview(result);
      })
      .catch((failure) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'Unable to prepare the merge.');
      });
    return () => {
      cancelled = true;
    };
  }, [primary.id, secondaryId]);
  async function merge() {
    if (!secondary) return;
    setBusy(true);
    setError('');
    try {
      await save(`clients/${encodeURIComponent(primary.id)}/merge`, { secondaryClientId: secondary.id });
      onMerged(primary.id, `${secondary.name} was merged into ${primary.name}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to merge the clients.');
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Merge client"
      subtitle="Combine two records of the same client. The primary client stays; the secondary client's records move to it and the secondary is deleted."
      onClose={onClose}
      wide
    >
      {!secondary ? (
        <>
          <Field label="Find the duplicate client">
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Name, email or phone"
            />
          </Field>
          {!options ? (
            <Loading />
          ) : options.length ? (
            <ul className="merge-options">
              {options.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOther({ id: option.id, name: option.name });
                      setSwapped(false);
                    }}
                  >
                    <strong>{option.name}</strong>
                    {option.email && <small>{option.email}</small>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No other client matches.</p>
          )}
        </>
      ) : (
        <>
          <div className="merge-pair">
            <div>
              <span className="eyebrow">Primary · stays</span>
              <strong>{primary.name}</strong>
            </div>
            <Button
              type="button"
              variant="ghost"
              aria-label="Swap the primary and secondary clients"
              onClick={() => setSwapped((current) => !current)}
            >
              <ArrowLeftRight size={16} />
            </Button>
            <div>
              <span className="eyebrow">Secondary · merged in and deleted</span>
              <strong>{secondary.name}</strong>
            </div>
          </div>
          {!preview ? (
            error ? null : (
              <Loading />
            )
          ) : (
            <div className="merge-review">
              <h3>Moves to {primary.name}</h3>
              {mergeMoveLines(preview.moves).length ? (
                <ul>
                  {mergeMoveLines(preview.moves).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{secondary.name} has no records to move.</p>
              )}
              {mergeDetailLines(preview, { primary: primary.name, secondary: secondary.name }).map((line) => (
                <p key={line}>{line}</p>
              ))}
              <p className="info-note" role="note">
                Where the two differ, {primary.name}&apos;s details are kept. Merges are permanent and cannot be undone.
              </p>
            </div>
          )}
          <footer className="form-footer">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setOther(null);
                setSwapped(false);
                setPreview(null);
              }}
            >
              Choose another client
            </Button>
            <Button type="button" variant="danger" busy={busy} disabled={!preview} onClick={() => void merge()}>
              Merge clients
            </Button>
          </footer>
        </>
      )}
      {error && <ErrorMessage message={error} />}
    </Modal>
  );
}
