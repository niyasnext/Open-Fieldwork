'use client';

import { useState } from 'react';
import { Plus, ShieldCheck } from 'lucide-react';
import { humanize, initials, money, save, type Product, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  Badge,
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  SearchField,
  Select,
  cents,
  optional,
  value,
} from './ui';
import type { PageProps } from './workspace';
import { PermissionsButton } from './permissions-editor';
import { presetLabels } from '@/lib/permissions';
import { CustomFieldInputs, customFieldsBody, customFieldsFrom } from './custom-fields';
import { PasswordResetButton } from './account-security';
import { RemoveMfaButton } from './two-step';

export function Operations({ page, refresh, notify, user }: PageProps & { page: string }) {
  const endpoint = page === 'team' ? 'users' : page;
  const resource = useResource<(Product | User)[]>(endpoint, refresh);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const records = resource.data || [];
  const filtered = records.filter((record) => JSON.stringify(record).toLowerCase().includes(search.toLowerCase()));
  const title = page === 'products' ? 'product or service' : 'team member';
  return (
    <>
      <section className="card table-card">
        <div className="table-toolbar">
          <div className="toolbar-left">
            <h2>
              {page === 'products' ? 'Your catalog' : 'Team members'} <span className="count">{records.length}</span>
            </h2>
            <SearchField
              value={search}
              onChange={setSearch}
              placeholder={`Search ${page === 'products' ? 'catalog' : page}…`}
            />
          </div>
          <Button
            onClick={() => {
              setEditing(null);
              setOpen(true);
            }}
          >
            <Plus size={16} />
            {page === 'team' ? 'Add team member' : 'Add item'}
          </Button>
        </div>
        {resource.loading ? (
          <Loading />
        ) : resource.error ? (
          <ErrorMessage message={resource.error} retry={resource.reload} />
        ) : !filtered.length ? (
          <Empty
            title={search ? 'No matching records' : `Add your first ${title}`}
            text={search ? 'Try a different search.' : `Create a ${title} to keep the details in one place.`}
            action={
              !search && (
                <Button variant="secondary" onClick={() => setOpen(true)}>
                  <Plus size={16} />
                  Add {title}
                </Button>
              )
            }
          />
        ) : (
          <div className="table-scroll">
            {page === 'products' ? (
              <table className="stack">
                <thead>
                  <tr>
                    <th scope="col">Product / service</th>
                    <th scope="col">Type</th>
                    <th scope="col">Tax</th>
                    <th scope="col" className="numeric">
                      Unit cost
                    </th>
                    <th scope="col" className="numeric">
                      Unit price
                    </th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(filtered as Product[]).map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="record-link">
                          <strong>{item.name}</strong>
                          <small>{item.description || 'No description'}</small>
                        </div>
                      </td>
                      <td>{humanize(item.type || 'SERVICE')}</td>
                      <td>{item.taxable === false ? 'Exempt' : 'Taxable'}</td>
                      <td className="numeric">{money(item.unitCostCents)}</td>
                      <td className="numeric strong">{money(item.unitPriceCents)}</td>
                      <td>
                        <Badge status={item.active === false ? 'INACTIVE' : 'ACTIVE'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="stack">
                <thead>
                  <tr>
                    <th scope="col">Team member</th>
                    <th scope="col">Email address</th>
                    <th scope="col">Access level</th>
                    <th scope="col">Status</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {(filtered as User[]).map((member) => (
                    <tr key={member.id}>
                      <td>
                        <div className="table-person">
                          <span className="avatar">{initials(member.name)}</span>
                          <strong>{member.name}</strong>
                        </div>
                      </td>
                      <td>
                        <a href={`mailto:${member.email}`}>{member.email}</a>
                      </td>
                      <td>
                        <span className="inline-icon">
                          <ShieldCheck size={14} />
                          {humanize(member.role)}
                          {member.role === 'OFFICE' && member.permissionPreset
                            ? ` · ${presetLabels[member.permissionPreset] ?? member.permissionPreset}`
                            : ''}
                        </span>
                      </td>
                      <td>
                        <Badge status={member.active === false ? 'INACTIVE' : 'ACTIVE'} />
                      </td>
                      <td className="cell-actions">
                        <div className="table-actions">
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setEditing(member);
                              setOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                          <PermissionsButton member={member} notify={notify} />
                          <PasswordResetButton viewer={user} member={member} notify={notify} />
                          <RemoveMfaButton viewer={user} member={member} notify={notify} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
        <div className="table-footer">{filtered.length} records</div>
      </section>
      {page === 'team' && (
        <div className="info-note">
          <ShieldCheck size={18} />
          <span>
            Access is controlled by role. Administrators manage the company; office staff coordinate work, with
            permissions an administrator can tailor; field staff see assigned jobs and visits.
          </span>
        </div>
      )}
      {open && (
        <Modal
          title={editing ? 'Edit team member' : `Add ${title}`}
          subtitle={
            page === 'team'
              ? 'What this person can see and do, and how they sign in.'
              : 'Add an item to your company catalog.'
          }
          onClose={() => setOpen(false)}
        >
          <Form
            onCancel={() => setOpen(false)}
            submitLabel={editing ? 'Save changes' : `Add ${title}`}
            onSubmit={async (data) => {
              let body: unknown;
              if (page === 'products')
                body = {
                  name: value(data, 'name'),
                  type: value(data, 'type'),
                  description: optional(data, 'description'),
                  unitPriceCents: cents(data, 'price'),
                  unitCostCents: cents(data, 'cost'),
                  taxable: data.get('taxable') === 'on',
                };
              else
                body = {
                  name: value(data, 'name'),
                  ...(editing
                    ? { active: data.get('active') === 'on' }
                    : { email: value(data, 'email'), password: value(data, 'password'), ...customFieldsBody(data) }),
                  role: value(data, 'role'),
                  hourlyCostCents: cents(data, 'hourlyCost'),
                };
              await save(editing ? `users/${editing.id}` : endpoint, body, editing ? 'PATCH' : 'POST');
              // The member's team fields, saved after the account changes.
              const teamFields = page === 'team' && editing ? customFieldsFrom(data) : {};
              if (editing && Object.keys(teamFields).length)
                await save(
                  'custom-fields/values',
                  { entityType: 'TEAM', entityId: editing.id, values: teamFields },
                  'PUT',
                );
              setOpen(false);
              notify(editing ? 'Team member updated.' : `${humanize(title)} added.`);
              setEditing(null);
            }}
          >
            {page === 'products' ? (
              <>
                <Field label="Name" required>
                  <input name="name" required placeholder="e.g. Lawn maintenance" />
                </Field>
                <Field label="Type">
                  <Select name="type">
                    <option value="SERVICE">Service</option>
                    <option value="PRODUCT">Product</option>
                  </Select>
                </Field>
                <Field label="Description">
                  <textarea name="description" rows={3} />
                </Field>
                <div className="form-row">
                  <Field label="Unit price" required>
                    <input name="price" type="number" min="0" step="0.01" required />
                  </Field>
                  <Field label="Unit cost">
                    <input name="cost" type="number" min="0" step="0.01" defaultValue="0" />
                  </Field>
                </div>
                <label className="inline-checkbox">
                  <input type="checkbox" name="taxable" defaultChecked />
                  Apply tax to this item by default
                </label>
              </>
            ) : (
              <>
                <Field label="Full name" required>
                  <input name="name" required autoComplete="off" defaultValue={editing?.name} />
                </Field>
                {!editing && (
                  <>
                    <Field label="Email address" required>
                      <input name="email" type="email" required autoComplete="off" />
                    </Field>
                    <Field
                      label="Initial password"
                      required
                      hint="Use at least 12 characters. Share this password securely."
                    >
                      <input name="password" type="password" required minLength={12} autoComplete="new-password" />
                    </Field>
                  </>
                )}
                {editing && (
                  <label className="inline-checkbox">
                    <input name="active" type="checkbox" defaultChecked={editing.active !== false} />
                    Active account
                  </label>
                )}
                <div className="form-row">
                  <Field label="Role">
                    <Select name="role" defaultValue={editing?.role || 'FIELD'}>
                      <option value="FIELD">Field staff</option>
                      <option value="OFFICE">Office staff</option>
                      <option value="ADMIN">Administrator</option>
                    </Select>
                  </Field>
                  <Field label="Hourly labor cost">
                    <input
                      name="hourlyCost"
                      type="number"
                      min="0"
                      step="0.01"
                      defaultValue={(editing?.hourlyCostCents || 0) / 100}
                    />
                  </Field>
                </div>
                <CustomFieldInputs target="TEAM" entityId={editing?.id} canAddField />
              </>
            )}
          </Form>
        </Modal>
      )}
    </>
  );
}
