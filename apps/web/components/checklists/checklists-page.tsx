'use client';

import { useState } from 'react';
import { Eye, Pencil, Plus } from 'lucide-react';
import { date, type User } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { ChecklistTemplate } from '@/lib/checklist-types';
import { Badge, Button, Empty, ErrorMessage, Loading, Modal, SearchField } from '../ui';
import type { PageProps } from '../workspace';
import { TemplateEditor } from './template-editor';
import { ChecklistPreview } from './template-preview';
import { ChecklistReports } from './reports';

export function ChecklistsPage({ user, refresh, notify }: PageProps) {
  const templates = useResource<ChecklistTemplate[]>(
    user.role !== 'FIELD' ? 'checklist-templates?includeInactive=true' : null,
    refresh,
  );
  const [tab, setTab] = useState<'templates' | 'reports'>('templates');
  const [search, setSearch] = useState(''),
    [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<string | 'new' | null>(null),
    [preview, setPreview] = useState<string | null>(null);
  if (user.role === 'FIELD')
    return (
      <Empty
        title="Open checklists from your assigned work"
        text="Your visit and assessment checklists are available on the job or schedule."
      />
    );
  const rows = (templates.data || []).filter(
    (template) =>
      (showInactive || template.active) &&
      `${template.name} ${template.description || ''}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="checklist-workspace">
      <div className="checklist-page-tabs segmented" role="group" aria-label="Checklist workspace">
        <button
          className={tab === 'templates' ? 'selected' : ''}
          aria-pressed={tab === 'templates'}
          onClick={() => setTab('templates')}
        >
          Templates
        </button>
        <button
          className={tab === 'reports' ? 'selected' : ''}
          aria-pressed={tab === 'reports'}
          onClick={() => setTab('reports')}
        >
          Saved responses
        </button>
      </div>
      {tab === 'reports' ? (
        <ChecklistReports templates={templates.data || []} user={user} />
      ) : (
        <>
          <section className="card table-card">
            <div className="table-toolbar">
              <div className="toolbar-left">
                <SearchField value={search} onChange={setSearch} placeholder="Search checklists…" />
                <label className="inline-checkbox">
                  <input
                    type="checkbox"
                    checked={showInactive}
                    onChange={(event) => setShowInactive(event.target.checked)}
                  />
                  Include inactive
                </label>
              </div>
              {user.role === 'ADMIN' && (
                <Button onClick={() => setEditing('new')}>
                  <Plus size={16} />
                  New template
                </Button>
              )}
            </div>
            {templates.loading ? (
              <Loading />
            ) : templates.error ? (
              <ErrorMessage message={templates.error} retry={templates.reload} />
            ) : !rows.length ? (
              <Empty
                title={search ? 'No matching templates' : 'No checklists yet'}
                text={
                  search
                    ? 'Try another search.'
                    : 'Create a reusable checklist, then attach it to your jobs, visits or assessments.'
                }
              />
            ) : (
              <div className="table-scroll">
                <table className="stack">
                  <thead>
                    <tr>
                      <th scope="col">Template</th>
                      <th scope="col">Automatic attachment</th>
                      <th scope="col">Status</th>
                      <th scope="col">Updated</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((template) => (
                      <tr key={template.id}>
                        <td>
                          <div className="record-link">
                            <strong>{template.name}</strong>
                            <small>{template.description || 'No description'}</small>
                          </div>
                        </td>
                        <td>
                          <div className="checklist-tags">
                            {template.autoAttachJobs && <span className="tag-chip">New jobs</span>}
                            {template.autoAttachAssessments && <span className="tag-chip">New assessments</span>}
                            {!template.autoAttachJobs && !template.autoAttachAssessments && (
                              <span className="muted">Attach manually</span>
                            )}
                          </div>
                        </td>
                        <td>
                          <Badge status={template.active ? 'ACTIVE' : 'INACTIVE'} />
                        </td>
                        <td data-label="Updated">{date(template.updatedAt)}</td>
                        <td className="cell-actions">
                          <div className="checklist-row-actions">
                            <Button variant="ghost" onClick={() => setPreview(template.id)}>
                              <Eye size={14} />
                              Preview
                            </Button>
                            {user.role === 'ADMIN' && (
                              <Button variant="ghost" onClick={() => setEditing(template.id)}>
                                <Pencil size={14} />
                                Edit
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {editing === 'new' && (
        <TemplateEditor
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notify('Checklist template created.');
          }}
        />
      )}
      {editing && editing !== 'new' && (
        <TemplateLoader
          id={editing}
          edit
          user={user}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notify('New checklist template revision saved.');
          }}
        />
      )}
      {preview && <TemplateLoader id={preview} user={user} onClose={() => setPreview(null)} onSaved={() => {}} />}
    </div>
  );
}

function TemplateLoader({
  id,
  edit,
  user,
  onClose,
  onSaved,
}: {
  id: string;
  edit?: boolean;
  user: User;
  onClose: () => void;
  onSaved: () => void;
}) {
  const resource = useResource<ChecklistTemplate>(`checklist-templates/${id}`);
  if (resource.loading || resource.error || !resource.data?.definition)
    return (
      <Modal title="Checklist template" onClose={onClose}>
        {resource.loading ? (
          <Loading />
        ) : (
          <ErrorMessage message={resource.error || 'Template definition unavailable.'} retry={resource.reload} />
        )}
      </Modal>
    );
  if (edit && user.role === 'ADMIN')
    return <TemplateEditor template={resource.data} onClose={onClose} onSaved={onSaved} />;
  return (
    <Modal
      title={resource.data.name}
      subtitle={resource.data.description || 'Template preview. No answers are saved here.'}
      onClose={onClose}
      wide
    >
      <ChecklistPreview sections={resource.data.definition.sections} />
    </Modal>
  );
}
