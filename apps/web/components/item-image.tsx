'use client';

import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Images, Pencil, Trash2 } from 'lucide-react';
import { date, reachServer, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import { sourceLabel, type ClientFiles } from '@/lib/client-files';
import {
  itemImageAccept,
  itemImageChoices,
  itemImageCopyBody,
  itemImageProblem,
  itemImageSrc,
} from '@/lib/item-images';
import { FileThumb } from './client-files';
import { Button, Empty, ErrorMessage, Loading, Modal } from './ui';

/** Request an upload, PUT the file to storage, then have the server check and seal it. Returns the image id. */
export async function uploadItemImage(file: File) {
  const problem = itemImageProblem(file);
  if (problem) throw new Error(problem);
  const intent = await save<{ id: string; uploadUrl: string }>('item-images', {
    fileName: file.name.slice(0, 200) || 'image',
    contentType: file.type,
    size: file.size,
  });
  const put = await reachServer(intent.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': file.type },
    body: file,
  });
  if (!put.ok) throw new Error('The image could not be uploaded. Try again.');
  const sealed = await save<{ id: string }>(`item-images/${intent.id}/complete`, {});
  return sealed.id;
}

/** A thumbnail that enlarges when chosen. The client hub passes its link token as a header, so images load as blobs. */
export function ItemImageThumb({ src, alt, headers }: { src: string; alt: string; headers?: Record<string, string> }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const headerKey = JSON.stringify(headers ?? {});
  useEffect(() => {
    let live = true,
      created: string | null = null;
    void fetch(src, { headers: JSON.parse(headerKey) as Record<string, string> })
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error('unavailable'))))
      .then((blob) => {
        if (live) {
          created = URL.createObjectURL(blob);
          setUrl(created);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [src, headerKey]);
  if (failed) return <span className="item-thumb missing" title="Image unavailable" />;
  if (!url) return <span className="item-thumb loading" aria-hidden="true" />;
  return (
    <>
      <button
        type="button"
        className="item-thumb"
        onClick={() => setOpen(true)}
        aria-label={`Enlarge the image for ${alt}`}
      >
        <img src={url} alt="" />
      </button>
      {open && (
        <Modal title={alt} onClose={() => setOpen(false)} wide>
          <div className="item-image-large">
            <img src={url} alt={alt} />
          </div>
        </Modal>
      )}
    </>
  );
}

/**
 * Pick a PNG or JPG from the client's Files and media (their files, their jobs' files and checklist images); the
 * server seals a copy for the item.
 */
function ClientImagePicker({
  clientId,
  label,
  onPicked,
  onClose,
}: {
  clientId: string;
  label: string;
  onPicked: (imageId: string) => void;
  onClose: () => void;
}) {
  const files = useResource<ClientFiles>(`clients/${clientId}/files`);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const choices = itemImageChoices(files.data?.items ?? []);
  async function pick(file: (typeof choices)[number]) {
    setError('');
    setBusy(file.id);
    try {
      onPicked((await save<{ id: string }>('item-images/copy', itemImageCopyBody(file))).id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The image could not be used.');
      setBusy(null);
    }
  }
  return (
    <Modal
      title="Choose from client files"
      subtitle={`An image for ${label}. PNG or JPG files of up to 10 MB from the client, their jobs and their checklists.`}
      onClose={onClose}
      wide
    >
      {error && <ErrorMessage message={error} />}
      {files.loading && !files.data ? (
        <Loading />
      ) : files.error ? (
        <ErrorMessage message={files.error} retry={files.reload} />
      ) : !choices.length ? (
        <Empty
          title="No images to choose"
          text="This client has no PNG or JPG files yet. Add them from the client's Files and media tab, or upload an image here."
        />
      ) : (
        <div className="files-grid image-picker">
          {choices.map((file) => (
            <button
              key={file.id}
              type="button"
              className="file-tile"
              disabled={!!busy}
              aria-label={`Use ${file.fileName}`}
              onClick={() => void pick(file)}
            >
              <FileThumb file={file} />
              <strong>{file.fileName}</strong>
              <small>{sourceLabel(file)}</small>
              <small>{busy === file.id ? 'Adding…' : date(file.addedAt)}</small>
            </button>
          ))}
        </div>
      )}
      <div className="form-footer">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </Modal>
  );
}

/** One image per line item or catalog item: add, replace (pencil) or remove (trash). With a client, an image can also come from their files. */
export function ItemImageField({
  imageId,
  label,
  onChange,
  readOnly = false,
  clientId,
}: {
  imageId: string | null | undefined;
  label: string;
  onChange: (imageId: string | null) => void;
  readOnly?: boolean;
  clientId?: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  async function choose(file: File | undefined) {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      onChange(await uploadItemImage(file));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The image could not be uploaded.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }
  if (readOnly)
    return imageId ? (
      <div className="item-image-field">
        <ItemImageThumb src={itemImageSrc(imageId)} alt={label} />
        <small className="muted">Image from the quote</small>
      </div>
    ) : null;
  return (
    <div className="item-image-field">
      <input
        ref={input}
        type="file"
        accept={itemImageAccept}
        hidden
        aria-label={`${label} image file`}
        onChange={(event) => void choose(event.target.files?.[0])}
      />
      {imageId ? (
        <>
          <ItemImageThumb src={itemImageSrc(imageId)} alt={label} />
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label={`Replace the image for ${label}`}
            onClick={() => input.current?.click()}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={busy}
            aria-label={`Remove the image for ${label}`}
            onClick={() => onChange(null)}
          >
            <Trash2 size={14} />
          </button>
        </>
      ) : (
        <button type="button" className="text-button add-image" disabled={busy} onClick={() => input.current?.click()}>
          <ImagePlus size={14} />
          {busy ? 'Uploading…' : 'Add image'}
        </button>
      )}
      {clientId && (
        <button type="button" className="text-button add-image" disabled={busy} onClick={() => setPicking(true)}>
          <Images size={14} />
          {imageId ? 'Choose another from client files' : 'From client files'}
        </button>
      )}
      {picking && clientId && (
        <ClientImagePicker
          clientId={clientId}
          label={label}
          onClose={() => setPicking(false)}
          onPicked={(id) => {
            setPicking(false);
            onChange(id);
          }}
        />
      )}
      {busy && imageId && <small className="muted">Uploading…</small>}
      {error && <ErrorMessage message={error} />}
    </div>
  );
}
