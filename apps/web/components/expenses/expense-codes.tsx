'use client';

import { useState } from 'react';
import { Archive, Pencil, Plus, RotateCcw } from 'lucide-react';
import { save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { ExpenseCode } from '@/lib/expense-types';
import { Badge, Button, Empty, ErrorMessage, Field, Form, Loading, Modal, value } from '../ui';

export function ExpenseCodesDialog({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const resource = useResource<ExpenseCode[]>('expense-codes?includeInactive=true');
  const [edit, setEdit] = useState<ExpenseCode | 'new' | null>(null),
    [toggle, setToggle] = useState<ExpenseCode | null>(null);
  const changed = (message: string) => {
    setEdit(null);
    setToggle(null);
    void resource.reload();
    onChanged(message);
  };
  return (
    <Modal
      title="Accounting codes"
      subtitle="Organize expenses. Existing records keep the code label saved with them."
      onClose={onClose}
      wide
    >
      <div className="expense-code-toolbar">
        <Button variant="secondary" onClick={() => setEdit('new')}>
          <Plus size={15} />
          Add accounting code
        </Button>
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : !resource.data?.length ? (
        <Empty title="No accounting codes yet" text="Add the labels you use to categorize recorded costs." />
      ) : (
        <div className="expense-code-list">
          {resource.data.map((code) => (
            <div key={code.id}>
              <div>
                <strong>{code.label}</strong>
                <small>Revision {code.version}</small>
              </div>
              <Badge status={code.active ? 'ACTIVE' : 'ARCHIVED'} />
              <Button variant="ghost" onClick={() => setEdit(code)}>
                <Pencil size={14} />
                Rename
              </Button>
              <Button variant="ghost" onClick={() => setToggle(code)}>
                {code.active ? <Archive size={14} /> : <RotateCcw size={14} />}
                {code.active ? 'Archive' : 'Reactivate'}
              </Button>
            </div>
          ))}
        </div>
      )}
      {edit && (
        <Modal title={edit === 'new' ? 'Add accounting code' : 'Rename accounting code'} onClose={() => setEdit(null)}>
          <Form
            onCancel={() => setEdit(null)}
            onSubmit={async (data) => {
              await save(
                edit === 'new' ? 'expense-codes' : `expense-codes/${edit.id}`,
                { label: value(data, 'label'), ...(edit !== 'new' ? { version: edit.version } : {}) },
                edit === 'new' ? 'POST' : 'PATCH',
              );
              changed('Accounting code saved. Existing expenses keep the old name.');
            }}
          >
            <Field label="Code label" required>
              <input
                name="label"
                required
                maxLength={100}
                defaultValue={edit === 'new' ? '' : edit.label}
                placeholder="e.g. 5100 · Materials"
              />
            </Field>
          </Form>
        </Modal>
      )}
      {toggle && (
        <Modal title={`${toggle.active ? 'Archive' : 'Reactivate'} accounting code`} onClose={() => setToggle(null)}>
          <Form
            onCancel={() => setToggle(null)}
            submitLabel={toggle.active ? 'Archive code' : 'Reactivate code'}
            onSubmit={async () => {
              await save(`expense-codes/${toggle.id}`, { version: toggle.version, active: !toggle.active }, 'PATCH');
              changed(toggle.active ? 'Accounting code archived.' : 'Accounting code reactivated.');
            }}
          >
            <p className="expense-notice">
              {toggle.active
                ? `“${toggle.label}” will no longer appear for new assignments. Existing expenses keep their historical label.`
                : `“${toggle.label}” will be available for new expenses.`}
            </p>
          </Form>
        </Modal>
      )}
    </Modal>
  );
}
