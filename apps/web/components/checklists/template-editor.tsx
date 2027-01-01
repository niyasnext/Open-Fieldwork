'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, Plus, Trash2 } from 'lucide-react';
import { save } from '@/lib/api';
import {
  checklistFieldLabels,
  checklistFieldTypes,
  type ChecklistField,
  type ChecklistSection,
  type ChecklistTemplate,
} from '@/lib/checklist-types';
import { Button, Field, Form, Modal, Select, value } from '../ui';
import { ChecklistPreview } from './template-preview';

const newField = (): ChecklistField => ({ id: crypto.randomUUID(), type: 'SHORT_TEXT', label: '', required: false });
const newSection = (): ChecklistSection => ({ id: crypto.randomUUID(), title: '', fields: [newField()] });
function moved<T>(items: T[], index: number, direction: number) {
  const next = [...items];
  [next[index], next[index + direction]] = [next[index + direction], next[index]];
  return next;
}

export function TemplateEditor({
  template,
  onClose,
  onSaved,
}: {
  template?: ChecklistTemplate;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [sections, setSections] = useState<ChecklistSection[]>(() => template?.definition?.sections || [newSection()]);
  const [preview, setPreview] = useState(false);
  const originalFieldIds = new Set(
    template?.definition?.sections.flatMap((section) => section.fields.map((field) => field.id)) || [],
  );
  const totalFields = sections.reduce((total, section) => total + section.fields.length, 0);
  function updateSection(id: string, update: Partial<ChecklistSection>) {
    setSections((current) => current.map((section) => (section.id === id ? { ...section, ...update } : section)));
  }
  function updateField(sectionId: string, fieldId: string, update: Partial<ChecklistField>) {
    setSections((current) =>
      current.map((section) =>
        section.id === sectionId
          ? {
              ...section,
              fields: section.fields.map((field) => (field.id === fieldId ? { ...field, ...update } : field)),
            }
          : section,
      ),
    );
  }
  return (
    <Modal
      title={template ? 'Edit checklist template' : 'Create checklist template'}
      subtitle="Build the questions your team will use at every visit or assessment."
      onClose={onClose}
      wide
    >
      <Form
        onCancel={onClose}
        submitLabel={template ? 'Save template revision' : 'Create template'}
        onSubmit={async (data) => {
          const definition = sections.map((section) => ({
            ...section,
            title: section.title.trim(),
            fields: section.fields.map((field) => ({
              ...field,
              label: field.label.trim(),
              options:
                field.type === 'DROPDOWN' ? field.options?.map((option) => option.trim()).filter(Boolean) : undefined,
            })),
          }));
          if (
            !definition.length ||
            definition.some(
              (section) => !section.title || !section.fields.length || section.fields.some((field) => !field.label),
            )
          )
            throw new Error('Give every section a title and at least one labeled question.');
          const body = {
            name: value(data, 'name'),
            description: value(data, 'description'),
            active: data.get('active') === 'on',
            autoAttachJobs: data.get('autoAttachJobs') === 'on',
            autoAttachAssessments: data.get('autoAttachAssessments') === 'on',
            sections: definition,
          };
          await save(
            template ? `checklist-templates/${template.id}` : 'checklist-templates',
            template ? { ...body, version: template.version } : body,
            template ? 'PATCH' : 'POST',
          );
          onSaved();
        }}
      >
        <Field label="Template name" required>
          <input
            name="name"
            maxLength={200}
            required
            defaultValue={template?.name}
            placeholder="e.g. Property service inspection"
          />
        </Field>
        <Field label="Description">
          <textarea
            name="description"
            maxLength={5000}
            rows={2}
            defaultValue={template?.description || ''}
            placeholder="What should the team know before completing this checklist?"
          />
        </Field>
        <div className="checklist-template-options">
          <label>
            <input name="active" type="checkbox" defaultChecked={template?.active !== false} />
            Active template
          </label>
          <label>
            <input name="autoAttachJobs" type="checkbox" defaultChecked={template?.autoAttachJobs} />
            Automatically attach to new jobs and their visits
          </label>
          <label>
            <input name="autoAttachAssessments" type="checkbox" defaultChecked={template?.autoAttachAssessments} />
            Automatically attach to new assessments
          </label>
        </div>
        <p className="checklist-help">
          Forms already attached keep their questions. Updating this template does not rewrite earlier forms or
          responses.
        </p>
        <div className="checklist-builder-heading">
          <h3>
            Sections & questions <span>{totalFields} / 100</span>
          </h3>
          <Button type="button" variant="secondary" onClick={() => setPreview(true)}>
            <Eye size={14} />
            Preview
          </Button>
        </div>
        <div className="checklist-builder-sections">
          {sections.map((section, sectionIndex) => (
            <section key={section.id} className="checklist-builder-section">
              <div className="checklist-section-tools">
                <strong>Section {sectionIndex + 1}</strong>
                <div>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move section ${sectionIndex + 1} up`}
                    disabled={sectionIndex === 0}
                    onClick={() => setSections(moved(sections, sectionIndex, -1))}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move section ${sectionIndex + 1} down`}
                    disabled={sectionIndex === sections.length - 1}
                    onClick={() => setSections(moved(sections, sectionIndex, 1))}
                  >
                    <ArrowDown size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Remove section ${sectionIndex + 1}`}
                    disabled={sections.length === 1}
                    onClick={() => setSections((current) => current.filter((item) => item.id !== section.id))}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
              <Field label={`Section ${sectionIndex + 1} title`} required>
                <input
                  maxLength={200}
                  required
                  value={section.title}
                  onChange={(event) => updateSection(section.id, { title: event.target.value })}
                  placeholder="e.g. Before you begin"
                />
              </Field>
              {section.fields.map((field, fieldIndex) => (
                <div className="checklist-builder-question" key={field.id}>
                  <div className="checklist-question-heading">
                    <span>Question {fieldIndex + 1}</span>
                    <div>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Move question ${fieldIndex + 1} up in section ${sectionIndex + 1}`}
                        disabled={fieldIndex === 0}
                        onClick={() => updateSection(section.id, { fields: moved(section.fields, fieldIndex, -1) })}
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Move question ${fieldIndex + 1} down in section ${sectionIndex + 1}`}
                        disabled={fieldIndex === section.fields.length - 1}
                        onClick={() => updateSection(section.id, { fields: moved(section.fields, fieldIndex, 1) })}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Remove question ${fieldIndex + 1} from section ${sectionIndex + 1}`}
                        disabled={section.fields.length === 1}
                        onClick={() =>
                          updateSection(section.id, { fields: section.fields.filter((item) => item.id !== field.id) })
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="form-row">
                    <Field label="Question" required>
                      <input
                        required
                        maxLength={200}
                        value={field.label}
                        onChange={(event) => updateField(section.id, field.id, { label: event.target.value })}
                      />
                    </Field>
                    <Field
                      label="Answer type"
                      hint={
                        originalFieldIds.has(field.id)
                          ? 'For another answer type, add a new question and remove this one.'
                          : undefined
                      }
                    >
                      <Select
                        value={field.type}
                        disabled={originalFieldIds.has(field.id)}
                        onChange={(event) =>
                          updateField(section.id, field.id, {
                            type: event.target.value as ChecklistField['type'],
                            options:
                              event.target.value === 'DROPDOWN' ? field.options || ['Option 1', 'Option 2'] : undefined,
                          })
                        }
                      >
                        {checklistFieldTypes.map((type) => (
                          <option key={type} value={type}>
                            {checklistFieldLabels[type]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <Field label="Instructions (optional)">
                    <textarea
                      rows={2}
                      maxLength={5000}
                      value={field.description || ''}
                      onChange={(event) => updateField(section.id, field.id, { description: event.target.value })}
                    />
                  </Field>
                  {field.type === 'DROPDOWN' && (
                    <Field label="Choices" required hint="One distinct choice per line, up to 100 choices.">
                      <textarea
                        rows={4}
                        required
                        value={(field.options || []).join('\n')}
                        onChange={(event) =>
                          updateField(section.id, field.id, { options: event.target.value.split('\n') })
                        }
                      />
                    </Field>
                  )}
                  <label className="inline-checkbox">
                    <input
                      type="checkbox"
                      checked={field.required}
                      onChange={(event) => updateField(section.id, field.id, { required: event.target.checked })}
                    />
                    Required for checklist completion
                  </label>
                  {field.type === 'CHECKBOX' && field.required && (
                    <p className="checklist-help">A required checkbox must be checked to count as answered.</p>
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                disabled={totalFields >= 100}
                onClick={() => updateSection(section.id, { fields: [...section.fields, newField()] })}
              >
                <Plus size={14} />
                Add question
              </Button>
            </section>
          ))}
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={sections.length >= 20 || totalFields >= 100}
          onClick={() => setSections((current) => [...current, newSection()])}
        >
          <Plus size={15} />
          Add section
        </Button>
      </Form>
      {preview && (
        <Modal
          title="Template preview"
          subtitle="Preview only. Responses here are not saved."
          onClose={() => setPreview(false)}
          wide
        >
          <ChecklistPreview sections={sections} />
        </Modal>
      )}
    </Modal>
  );
}
