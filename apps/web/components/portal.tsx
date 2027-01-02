'use client';
import { LegalLinks } from './legal/legal-text';
import { PortalTermsGate } from './legal/portal-terms';
import type { HubLegal } from '@/lib/legal-documents';
import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Check,
  ClipboardList,
  Copy,
  Download,
  FileText,
  Leaf,
  Link2,
  Mail,
  Plus,
  Receipt,
  ShieldCheck,
} from 'lucide-react';
import { paymentMethodLabels, portalDownload, type PortalFile } from '@/lib/portal-downloads';
import { approvalBody, hubOn, isQuoteUpdated, portalTabs, portalVisitOrder } from '@/lib/client-hub';
import { SignaturePad } from './checklists/signature-pad';
import { regionalFormat, hoursSummary } from '@/lib/company-settings';
import { discountLabel } from '@/lib/discounts';
import { taxRows } from '@/lib/taxes';
import {
  api,
  ApiError,
  date,
  money,
  reachServer,
  save,
  setCurrency,
  setRegionalFormat,
  setTimeZone,
  type Client,
  type Company,
  type Property,
  type Visit,
  type Work,
  visitTimeRange,
} from '@/lib/api';
import { ItemImageThumb } from './item-image';
import { quoteWords } from '@/lib/document-settings';
import { itemImageSrc, portalItemImageSrc } from '@/lib/item-images';
import type { PublicInvoiceSource } from '@/lib/batch-invoicing-types';
import { pageTitle } from '@/lib/page-title';
import { InvoiceSources } from './invoicing/invoice-sources';
import { PortalPayInvoice, PortalPaymentReturn, PortalQuoteDeposit, usePaymentOptions } from './online-payments';
import { ProgressScheduleTable, QuoteScheduleTable } from './payment-schedule';
import { installmentTitle } from '@/lib/payment-schedule';
import {
  discountLine,
  hasOptionalItems,
  quoteLineLabel,
  quoteLineState,
  selectedOptionalIds,
  withSelection,
} from '@/lib/quote-options';
import { changedAfterApproval } from '@/lib/quote-approval';
import { clientViewOf } from '@/lib/quote-details';
import { PortalQuoteNotes } from './quote-details';
import { canConfirmVisit } from '@/lib/appointment-reminders';
import type { PublicCustomField } from '@/lib/custom-fields';
import { greetingName } from '@/lib/client-names';
import { previewNotice, previewTarget, type PreviewTarget } from '@/lib/portal-preview';
import { expiredLinkKey, onNextPortalLink, portalLinkCode, signInPath } from '@/lib/client-hub-sign-in';
import {
  Badge,
  Button,
  Empty,
  ErrorMessage,
  Field,
  Form,
  Loading,
  Modal,
  SectionTitle,
  Select,
  optional,
  value,
} from './ui';

export function PortalAccess({
  clientId,
  onLoginEmail,
}: {
  clientId: string;
  /** Email the client a link instead. */ onLoginEmail?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  const [expires, setExpires] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  async function create() {
    setBusy(true);
    setError('');
    try {
      const result = await save<{ url: string; expiresAt: string }>(`clients/${clientId}/portal-access`, {});
      setLink(result.url);
      setExpires(result.expiresAt);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to create access link.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Link2 size={15} />
        Client portal
      </Button>
      {open && (
        <Modal
          title="Client portal access"
          subtitle="A private space for your client to review their work."
          onClose={() => setOpen(false)}
        >
          <p className="confirm-copy">
            Create a private link for this client. Anyone with the link can access their portal. Share it directly with
            your client. Creating a new link revokes their previous link.
          </p>
          {error && <ErrorMessage message={error} />}
          {link && (
            <div className="portal-link-result">
              <Field label="Private portal link">
                <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
              </Field>
              <p>Expires {date(expires)}</p>
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(link);
                    setCopied(true);
                  } catch {
                    setError('Select and copy the link manually.');
                  }
                }}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? 'Copied' : 'Copy link'}
              </Button>
              <a className="button secondary" href={link} target="_blank" rel="noopener noreferrer">
                Preview portal
                <ArrowRight size={15} />
              </a>
            </div>
          )}
          <div className="form-footer">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
            {onLoginEmail && (
              <Button
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  onLoginEmail();
                }}
              >
                <Mail size={15} />
                Send login email
              </Button>
            )}
            <Button busy={busy} onClick={create}>
              {link ? 'Create replacement link' : 'Create private link'}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

type PortalDocument = Omit<Work, 'sourceJobs'> & {
  sourceJobs?: PublicInvoiceSource[];
  customFields?: PublicCustomField[];
  /** When the quote was last sent: the version an answer is for. */ sentAt?: string | null;
  /** Shown only in a staff preview (the client cannot see it yet). */ previewOnly?: boolean;
  /** The required deposit already paid. */ depositPaidCents?: number;
};
// The client's dated assessments; a held online booking awaits the business's approval.
type PortalAssessment = {
  id: string;
  startAt: string;
  endAt: string | null;
  anytime: boolean;
  status: string;
  clientConfirmedAt: string | null;
  title: string;
  property: Property | null;
  awaitingApproval: boolean;
};
type PortalData = {
  legal?: HubLegal;
  company: Company;
  client: Client;
  properties: Property[];
  quotes: PortalDocument[];
  invoices: PortalDocument[];
  visits: Visit[];
  requests: Work[];
  assessments?: PortalAssessment[];
  creditCents?: number;
};

export function Portal() {
  const [token, setToken] = useState('');
  const [data, setData] = useState<PortalData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('overview');
  const [selected, setSelected] = useState<{ kind: 'quotes' | 'invoices'; record: PortalDocument } | null>(null);
  const [action, setAction] = useState<'approve' | 'request-changes' | 'request' | null>(null);
  const [success, setSuccess] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  // Whether this business takes online payments in the client hub.
  const paymentOptions = usePaymentOptions(preview ? '' : token);
  // An expired or replaced link leads to the company's sign-in page for a new one.
  const [signIn, setSignIn] = useState<string | null>(null);
  // A link that is not accepted stays so; only other failures are worth another try.
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    const target = previewTarget(window.location.search);
    if (target) {
      setPreview(target);
      void load('', target);
      return;
    }
    const current = portalLinkCode(window.location.hash);
    const saved = current || sessionStorage.getItem('open-fieldwork.portal.token') || '';
    if (current) {
      sessionStorage.setItem('open-fieldwork.portal.token', current);
      window.history.replaceState(null, '', window.location.pathname);
    }
    setToken(saved);
    if (!saved) {
      setError('This portal needs a private access link. Please contact your service provider.');
      setLoading(false);
    }
    // Reads the address once, when the page opens. `load` gets what it needs as arguments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => onNextPortalLink(window, () => window.location.reload()), []);
  async function load(current = token, target = preview) {
    setLoading(true);
    setError('');
    setSignIn(null);
    setRefused(false);
    try {
      const result = target
        ? await api<PortalData>(
            `clients/${target.clientId}/portal-preview${target.documentId ? `?document=${target.documentId}` : ''}`,
          )
        : await api<PortalData>('portal', { headers: { 'x-portal-token': current } });
      if (target?.documentId) {
        const quote = result.quotes.find((item) => item.id === target.documentId),
          invoice = result.invoices.find((item) => item.id === target.documentId);
        if (quote) {
          setTab('quotes');
          setSelected({ kind: 'quotes', record: quote });
        } else if (invoice) {
          setTab('invoices');
          setSelected({ kind: 'invoices', record: invoice });
        }
      }
      setCurrency(result.company.currency);
      setTimeZone(result.company.timeZone);
      setRegionalFormat(regionalFormat(result.company));
      setData(result);
      return result;
    } catch (error) {
      setSignIn(target ? null : expiredLinkKey(error));
      setRefused(!target && error instanceof ApiError && error.status === 401);
      setError(error instanceof Error ? error.message : 'Unable to open this portal.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (token) void load(token);
    // Once for each link. `load` is a new function on every render, so it would load without end.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  // The portal tab names the company once its data has loaded.
  const companyName = data?.company.name;
  useEffect(() => {
    document.title = pageTitle('/portal', companyName);
  }, [companyName]);
  // The company logo heads the portal; it needs the portal token, so it is fetched and shown from memory.
  const [logoUrl, setLogoUrl] = useState('');
  useEffect(() => {
    if ((!token && !preview) || !data?.company.hasLogo) {
      setLogoUrl('');
      return;
    }
    let url = '',
      cancelled = false;
    void fetch(
      preview ? '/api/v1/settings/logo' : '/api/v1/portal/logo',
      preview ? {} : { headers: { 'x-portal-token': token } },
    )
      .then((response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (blob && !cancelled) {
          url = URL.createObjectURL(blob);
          setLogoUrl(url);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [token, preview, data?.company.hasLogo]);
  const [signMode, setSignMode] = useState<'type' | 'draw'>('type');
  const [drawn, setDrawn] = useState<string | null>(null);
  // Files come with the portal link.
  const [downloading, setDownloading] = useState('');
  const [downloadError, setDownloadError] = useState('');
  async function download(target: PortalFile) {
    const { path, fileName } = portalDownload(target, !!preview);
    setDownloading(path);
    setDownloadError('');
    try {
      const response = await reachServer(
        `/api/v1/${path}`,
        preview ? { credentials: 'include' } : { headers: { 'x-portal-token': token } },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? 'Unable to download the PDF.');
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      setDownloadError(failure instanceof Error ? failure.message : 'Unable to download the PDF.');
    } finally {
      setDownloading('');
    }
  }
  async function mutate<T = unknown>(path: string, body: unknown) {
    if (preview) throw new Error('This is a preview. The client acts from their own portal link.');
    return api<T>(path, { method: 'POST', body: JSON.stringify(body), headers: { 'x-portal-token': token } });
  }
  // The client confirms an upcoming visit from the portal.
  async function confirmAssessment(assessmentId: string) {
    try {
      await mutate(`portal/assessments/${assessmentId}/confirm`, {});
      setSuccess('Thanks — your assessment is confirmed.');
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to confirm the assessment.');
    }
  }
  async function confirmVisit(visitId: string) {
    try {
      await mutate(`portal/visits/${visitId}/confirm`, {});
      setSuccess('Thanks — your appointment is confirmed.');
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to confirm this appointment.');
    }
  }
  // The client approves the quote or asks for changes. When it was sent again since the page showed it, the current
  // version opens instead, and the client answers that one.
  async function answer(record: PortalDocument, kind: 'approve' | 'request-changes', body: object) {
    try {
      await mutate(`portal/quotes/${record.id}/${kind}`, { ...body, expectedSentAt: record.sentAt ?? null });
      return true;
    } catch (failure) {
      if (!isQuoteUpdated(failure)) throw failure;
      const current = (await load())?.quotes.find((item) => item.id === record.id);
      setSelected(current ? { kind: 'quotes', record: current } : null);
      if (!current) throw failure;
      setAction(null);
      setDrawn(null);
      setSelectionError(
        `This ${word.one} was updated after you opened it. Look at the current version before you answer.`,
      );
      return false;
    }
  }
  // The client includes or leaves out optional items; the API recalculates and returns the quote.
  async function choose(record: PortalDocument, itemId: string, include: boolean) {
    setChoosing(true);
    setSelectionError('');
    try {
      const quote = await mutate<PortalDocument>(`portal/quotes/${record.id}/selection`, {
        selectedItemIds: withSelection(selectedOptionalIds(record.lineItems), itemId, include),
      });
      setSelected({ kind: 'quotes', record: quote });
      setData(
        (current) =>
          current && { ...current, quotes: current.quotes.map((item) => (item.id === quote.id ? quote : item)) },
      );
    } catch (error) {
      setSelectionError(error instanceof Error ? error.message : 'Unable to update your selection.');
    } finally {
      setChoosing(false);
    }
  }
  const companyCurrency = data?.company.currency || 'USD';
  // Quotes read as estimates when the company refers to them that way.
  const word = quoteWords(data?.company.quoteAsEstimate);
  const depositText = data?.company.quoteDepositText ?? null;
  return (
    <div className="portal-page">
      <header className="portal-header">
        <a href="/portal" className="brand">
          {logoUrl ? (
            <img className="portal-logo" src={logoUrl} alt={data?.company.name || 'Company logo'} />
          ) : (
            <span className="brand-mark">
              <Leaf size={24} />
            </span>
          )}
          <span>{data?.company.name || 'Open Fieldwork'}</span>
        </a>
        <span className="portal-private">
          <ShieldCheck size={15} />
          Your private client portal
        </span>
      </header>
      <main className="portal-content">
        {preview && data && (
          <div className="portal-preview-banner" role="note">
            <ShieldCheck size={16} />
            <span>{previewNotice(data.client.name)}</span>
            <a href={preview.back}>Back to Open Fieldwork</a>
          </div>
        )}
        {loading ? (
          <Loading />
        ) : signIn ? (
          <div className="card portal-link-expired" role="alert">
            <span className="banner-icon">
              <Mail size={20} />
            </span>
            <h1>This link no longer works</h1>
            <p>{error}</p>
            <a className="button primary" href={signInPath(signIn)}>
              <Mail size={15} />
              Get a new link
            </a>
          </div>
        ) : error ? (
          <ErrorMessage message={error} retry={token && !refused ? () => void load() : undefined} />
        ) : (
          data && (
            <>
              {data.legal?.termsToAccept && preview && (
                <PortalTermsGate terms={data.legal.termsToAccept} preview onAccept={async () => {}} />
              )}
              {data.legal?.termsToAccept && !preview ? (
                <PortalTermsGate
                  terms={data.legal.termsToAccept}
                  preview={false}
                  onAccept={async () => {
                    await mutate('portal/legal/accept', { versionId: data.legal!.termsToAccept!.versionId });
                    setSuccess('Thank you. You can now use your client hub.');
                    await load();
                  }}
                />
              ) : (
                <>
                  <div className="page-heading">
                    <div>
                      <h1>Welcome, {greetingName(data.client)}.</h1>
                      <p>View your {word.many}, invoices, and upcoming service visits.</p>
                    </div>
                    <Button disabled={!!preview} onClick={() => setAction('request')}>
                      <Plus size={16} />
                      Request service
                    </Button>
                  </div>
                  {success && (
                    <div className="success-box" role="status">
                      <Check size={17} />
                      {success}
                    </div>
                  )}
                  {!preview && (
                    <PortalPaymentReturn
                      token={token}
                      company={data?.company.name ?? ''}
                      quoteWord={word.one}
                      onSettled={() => void load(token)}
                    />
                  )}
                  <div className="portal-tabs">
                    {portalTabs(data?.company).map((item) => (
                      <button key={item} className={tab === item ? 'selected' : ''} onClick={() => setTab(item)}>
                        {item === 'quotes' ? word.Many : item.charAt(0).toUpperCase() + item.slice(1)}
                        {item !== 'overview' && <span>{data[item as 'quotes' | 'invoices' | 'requests'].length}</span>}
                      </button>
                    ))}
                  </div>
                  {tab === 'overview' ? (
                    <>
                      <div className="metric-grid portal-metrics">
                        <div className="metric-card">
                          <div className="metric-top">
                            <span>{word.Many} to review</span>
                            <FileText size={20} />
                          </div>
                          <strong>{data.quotes.filter((quote) => quote.status === 'AWAITING_RESPONSE').length}</strong>
                        </div>
                        <div className="metric-card">
                          <div className="metric-top">
                            <span>Outstanding balance</span>
                            <Receipt size={20} />
                          </div>
                          <strong>
                            {money(
                              data.invoices.reduce(
                                (total, invoice) =>
                                  total + Math.max(0, (invoice.totalCents || 0) - (invoice.paidCents || 0)),
                                0,
                              ),
                              companyCurrency,
                            )}
                          </strong>
                        </div>
                        {!!data.creditCents && (
                          <div className="metric-card">
                            <div className="metric-top">
                              <span>Credit on account</span>
                              <Receipt size={20} />
                            </div>
                            <strong>{money(data.creditCents, companyCurrency)}</strong>
                          </div>
                        )}
                        <div className="metric-card">
                          <div className="metric-top">
                            <span>Upcoming visits</span>
                            <CalendarDays size={20} />
                          </div>
                          <strong>
                            {data.visits.filter((visit) => ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status)).length}
                          </strong>
                        </div>
                      </div>
                      <section className="card">
                        <SectionTitle title="Your service visits" />
                        {data.visits.length ? (
                          <div className="portal-visits">
                            {portalVisitOrder(data.visits).map((visit) => (
                              <div key={visit.id}>
                                <span className="square-icon">
                                  <CalendarDays size={19} />
                                </span>
                                <div>
                                  <strong>
                                    {date(visit.startAt, { weekday: 'long', month: 'short', day: 'numeric' })}
                                  </strong>
                                  {hubOn(data?.company, 'portalAppointmentTimes') && (
                                    <small>{visitTimeRange(visit)}</small>
                                  )}
                                  <p>{visit.job?.property?.address}</p>
                                </div>
                                <Badge status={visit.status} />
                                {visit.clientConfirmedAt ? (
                                  <span className="badge green">
                                    <span />
                                    Confirmed
                                  </span>
                                ) : (
                                  canConfirmVisit(visit) && (
                                    <Button
                                      variant="secondary"
                                      disabled={!!preview}
                                      onClick={() => void confirmVisit(visit.id)}
                                    >
                                      Confirm appointment
                                    </Button>
                                  )
                                )}
                              </div>
                            ))}
                          </div>
                        ) : (
                          <Empty
                            title="No service visits yet"
                            text="Your upcoming visits will appear here when scheduled."
                          />
                        )}
                      </section>
                      {!!data.assessments?.length && (
                        <section className="card">
                          <SectionTitle
                            title="Your assessments"
                            description="On-site visits to look at the work before a quote."
                          />
                          <div className="portal-visits">
                            {data.assessments.map((assessment) => (
                              <div key={assessment.id}>
                                <span className="square-icon">
                                  <ClipboardList size={19} />
                                </span>
                                <div>
                                  <strong>
                                    {date(assessment.startAt, { weekday: 'long', month: 'short', day: 'numeric' })}
                                  </strong>
                                  {hubOn(data?.company, 'portalAppointmentTimes') && (
                                    <small>{visitTimeRange(assessment)}</small>
                                  )}
                                  <p>
                                    {assessment.title}
                                    {assessment.property?.address ? ` · ${assessment.property.address}` : ''}
                                  </p>
                                </div>
                                <Badge status={assessment.status} />
                                {assessment.awaitingApproval ? (
                                  <span className="badge">Awaiting approval</span>
                                ) : assessment.clientConfirmedAt ? (
                                  <span className="badge green">
                                    <span />
                                    Confirmed
                                  </span>
                                ) : (
                                  canConfirmVisit(assessment) && (
                                    <Button
                                      variant="secondary"
                                      disabled={!!preview}
                                      onClick={() => void confirmAssessment(assessment.id)}
                                    >
                                      Confirm appointment
                                    </Button>
                                  )
                                )}
                              </div>
                            ))}
                          </div>
                        </section>
                      )}
                    </>
                  ) : tab === 'requests' ? (
                    <section className="card">
                      <SectionTitle title="Your requests" />
                      {data.requests.length ? (
                        data.requests.map((request) => (
                          <div className="portal-request" key={request.id}>
                            <div>
                              <strong>{request.title}</strong>
                              <p>{request.description}</p>
                              <small>{date(request.createdAt)}</small>
                            </div>
                            <Badge status={request.status} />
                          </div>
                        ))
                      ) : (
                        <Empty
                          title="How can we help?"
                          text="Send a service request and your provider will follow up."
                          action={
                            <Button disabled={!!preview} onClick={() => setAction('request')}>
                              Request service
                              <ArrowRight size={16} />
                            </Button>
                          }
                        />
                      )}
                    </section>
                  ) : (
                    <section className="card table-card">
                      <div className="section-title padded">
                        <h2>{tab === 'quotes' ? `Your ${word.many}` : 'Your invoices'}</h2>
                      </div>
                      {data[tab as 'quotes' | 'invoices'].length ? (
                        <div className="table-scroll">
                          <table className="stack">
                            <thead>
                              <tr>
                                <th scope="col">{tab === 'quotes' ? word.One : 'Invoice'}</th>
                                <th scope="col">Status</th>
                                <th scope="col" className="numeric">
                                  Total
                                </th>
                                {tab === 'invoices' && (
                                  <th scope="col" className="numeric">
                                    Balance
                                  </th>
                                )}
                                <th scope="col" />
                              </tr>
                            </thead>
                            <tbody>
                              {data[tab as 'quotes' | 'invoices'].map((record) => (
                                <tr key={record.id}>
                                  <td className="cell-main">
                                    <strong>
                                      {tab === 'quotes' ? word.One : 'Invoice'} #{record.number}
                                    </strong>
                                  </td>
                                  <td>
                                    <Badge status={record.status} />
                                  </td>
                                  <td className="numeric cell-end">
                                    {record.totalCents == null ? '—' : money(record.totalCents, companyCurrency)}
                                  </td>
                                  {tab === 'invoices' && (
                                    <td className="numeric" data-label="Balance">
                                      {money((record.totalCents || 0) - (record.paidCents || 0), companyCurrency)}
                                    </td>
                                  )}
                                  <td className="cell-actions">
                                    <Button
                                      variant="secondary"
                                      onClick={() => setSelected({ kind: tab as 'quotes' | 'invoices', record })}
                                    >
                                      View details
                                      <ArrowRight size={14} />
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <Empty
                          title={`No ${tab} yet`}
                          text={`Your service provider will share ${tab} here when they’re ready.`}
                        />
                      )}
                    </section>
                  )}
                </>
              )}
              <footer className="portal-contact">
                <strong>{data.company.name}</strong>
                {data.company.email && <a href={`mailto:${data.company.email}`}>{data.company.email}</a>}
                {data.company.phone && <a href={`tel:${data.company.phone}`}>{data.company.phone}</a>}
                {data.company.website && (
                  <a href={data.company.website} target="_blank" rel="noopener noreferrer">
                    {data.company.website.replace(/^https?:\/\//, '')}
                  </a>
                )}
                {data.company.address && <address>{data.company.address}</address>}
                {data.company.businessHours && (
                  <div className="portal-hours" aria-label="Business hours">
                    <small>Business hours</small>
                    {hoursSummary(data.company.businessHours, data.company.timeFormat).map((line) => (
                      <span key={line}>{line}</span>
                    ))}
                  </div>
                )}
                <LegalLinks documents={data.legal?.documents} />
                <span>Powered by Open Fieldwork</span>
              </footer>
            </>
          )
        )}
        {selected && (
          <Modal
            title={`${selected.kind === 'quotes' ? word.One : data?.company.taxInvoice ? 'Tax Invoice' : 'Invoice'} #${selected.record.number}`}
            onClose={() => {
              setSelected(null);
              setSelectionError('');
              setDownloadError('');
            }}
            wide
          >
            {selected.record.previewOnly && (
              <div className="info-note">
                Not visible to the client yet: drafts and written-off documents stay hidden in their portal.
              </div>
            )}
            <div className="portal-document-status">
              <Badge status={selected.record.status} />
              {selected.record.dueAt && <span>Due {date(selected.record.dueAt)}</span>}
              <Button
                variant="secondary"
                className="portal-download"
                busy={
                  downloading ===
                  portalDownload(
                    {
                      kind: selected.kind === 'quotes' ? 'quote' : 'invoice',
                      id: selected.record.id,
                      number: Number(selected.record.number ?? 0),
                    },
                    !!preview,
                  ).path
                }
                onClick={() =>
                  void download({
                    kind: selected.kind === 'quotes' ? 'quote' : 'invoice',
                    id: selected.record.id,
                    number: Number(selected.record.number ?? 0),
                  })
                }
              >
                <Download size={15} />
                Download PDF
              </Button>
            </div>
            {downloadError && <ErrorMessage message={downloadError} />}
            {!!selected.record.customFields?.length && (
              <dl className="custom-values portal-custom-values">
                {selected.record.customFields.map((field, index) => (
                  <div key={index}>
                    <dt>{field.name}</dt>
                    <dd>{field.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {selected.kind === 'invoices' && !!selected.record.sourceJobs?.length && (
              <InvoiceSources sources={selected.record.sourceJobs} publicView />
            )}
            {selected.kind === 'quotes' && hasOptionalItems(selected.record.lineItems) && (
              <div className="info-note">
                {selected.record.status === 'AWAITING_RESPONSE'
                  ? 'Choose the optional items you want. The total updates as you choose.'
                  : `Items marked Optional were included; items marked Not included are not part of this ${word.one}.`}
              </div>
            )}
            {selectionError && <ErrorMessage message={selectionError} />}
            {selected.kind === 'quotes' && changedAfterApproval(selected.record) && (
              <div className="info-note">
                This {word.one} was updated after you approved it. Your service provider will send it to you to approve
                the current version.
              </div>
            )}
            <div className="table-scroll">
              <table className="stack">
                <thead>
                  <tr>
                    <th scope="col">Item</th>
                    {clientViewOf(selected.record).showQuantities && (
                      <th scope="col" className="numeric">
                        Qty
                      </th>
                    )}
                    {selected.record.progress ? (
                      <>
                        <th scope="col" className="numeric">
                          Item total
                        </th>
                        <th scope="col" className="numeric">
                          Due this invoice
                        </th>
                      </>
                    ) : (
                      <>
                        {clientViewOf(selected.record).showUnitPrices && (
                          <th scope="col" className="numeric">
                            Unit price
                          </th>
                        )}
                        {clientViewOf(selected.record).showLineTotals && (
                          <th scope="col" className="numeric">
                            Amount
                          </th>
                        )}
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {selected.record.lineItems?.map((item, index) => (
                    <tr
                      key={item.id || index}
                      className={quoteLineState(item) === 'excluded' ? 'excluded-line' : undefined}
                    >
                      <td
                        className={
                          selected.kind === 'quotes' && item.imageId ? 'cell-main line-image-cell' : 'cell-main'
                        }
                      >
                        {selected.kind === 'quotes' && item.imageId && item.id && (
                          <ItemImageThumb
                            src={preview ? itemImageSrc(item.imageId) : portalItemImageSrc(selected.record.id, item.id)}
                            headers={preview ? undefined : { 'x-portal-token': token }}
                            alt={item.name}
                          />
                        )}
                        {selected.kind === 'quotes' && item.optional && item.id ? (
                          <label className="optional-choice">
                            <input
                              type="checkbox"
                              checked={item.selected !== false}
                              disabled={choosing || !!preview || selected.record.status !== 'AWAITING_RESPONSE'}
                              onChange={(event) =>
                                void choose(selected.record, item.id as string, event.target.checked)
                              }
                            />
                            <span>
                              {item.name}
                              <small className="cell-note">{quoteLineLabel(item)}</small>
                            </span>
                          </label>
                        ) : (
                          item.name
                        )}
                        {discountLine(item) ? (
                          <small className="cell-note">Discount</small>
                        ) : (
                          item.taxable === false && <small className="cell-note">Tax exempt</small>
                        )}
                      </td>
                      {clientViewOf(selected.record).showQuantities && (
                        <td className="numeric" data-label="Quantity">
                          {Number(item.quantity)}
                        </td>
                      )}
                      {selected.record.progress ? (
                        <>
                          <td className="numeric" data-label="Item total">
                            {money(item.totalCents, companyCurrency)}
                          </td>
                          <td className="numeric cell-end">{money(item.dueCents ?? 0, companyCurrency)}</td>
                        </>
                      ) : (
                        <>
                          {clientViewOf(selected.record).showUnitPrices && (
                            <td className="numeric" data-label="Unit price">
                              {money(item.unitPriceCents, companyCurrency)}
                            </td>
                          )}
                          {clientViewOf(selected.record).showLineTotals && (
                            <td className="numeric cell-end">{money(item.totalCents, companyCurrency)}</td>
                          )}
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="totals">
              {clientViewOf(selected.record).showTotals && (
                <>
                  <div>
                    <span>Subtotal</span>
                    <strong>{money(selected.record.subtotalCents, companyCurrency)}</strong>
                  </div>
                  {!!selected.record.discountCents && (
                    <div>
                      <span>{discountLabel(selected.record)}</span>
                      <strong>−{money(selected.record.discountCents, companyCurrency)}</strong>
                    </div>
                  )}
                  {taxRows(selected.record).map((row) => (
                    <div key={row.label}>
                      <span>{row.label}</span>
                      <strong>{money(row.cents, companyCurrency)}</strong>
                    </div>
                  ))}
                  <div className="total-final">
                    <span>Total</span>
                    <strong>{money(selected.record.totalCents, companyCurrency)}</strong>
                  </div>
                </>
              )}
              {selected.kind === 'quotes' && !!selected.record.depositCents && (
                <div>
                  <span>Required deposit</span>
                  <strong>{money(selected.record.depositCents, companyCurrency)}</strong>
                </div>
              )}
              {selected.kind === 'quotes' && !!selected.record.depositCents && depositText && (
                <p className="deposit-language">{depositText}</p>
              )}
              {selected.kind === 'invoices' && !!selected.record.depositCents && (
                <div>
                  <span>Deposits applied</span>
                  <strong>−{money(selected.record.depositCents, companyCurrency)}</strong>
                </div>
              )}
              {selected.kind === 'invoices' && !!selected.record.paidCents && (
                <div>
                  <span>Balance due</span>
                  <strong>
                    {money(
                      Math.max(0, (selected.record.totalCents || 0) - (selected.record.paidCents || 0)),
                      companyCurrency,
                    )}
                  </strong>
                </div>
              )}
            </div>
            {selected.kind === 'quotes' && selected.record.quoteSchedule && (
              <div className="portal-schedule">
                <h3>Payment schedule</h3>
                <p>
                  How this work will be billed
                  {selected.record.quoteSchedule.firstIsDeposit
                    ? '; the first installment is the required deposit'
                    : ''}
                  .
                </p>
                <QuoteScheduleTable schedule={selected.record.quoteSchedule} currency={companyCurrency} />
              </div>
            )}
            {selected.kind === 'invoices' && selected.record.progress && (
              <div className="portal-schedule">
                <h3>Payment schedule</h3>
                <p>
                  {installmentTitle(selected.record.progress)} · job total{' '}
                  {money(selected.record.progress.jobTotalCents, companyCurrency)}
                </p>
                <ProgressScheduleTable progress={selected.record.progress} currency={companyCurrency} />
              </div>
            )}
            {selected.kind === 'quotes' && <PortalQuoteNotes quote={selected.record} />}
            {selected.kind === 'quotes' && (
              <PortalQuoteDeposit
                token={preview ? '' : token}
                quote={{
                  id: selected.record.id,
                  status: selected.record.status,
                  depositCents: selected.record.depositCents,
                  depositPaidCents: selected.record.depositPaidCents,
                }}
                options={paymentOptions}
                currency={companyCurrency}
                quoteWord={word.one}
              />
            )}
            {selected.kind === 'quotes' && selected.record.status === 'AWAITING_RESPONSE' && (
              <div className="form-footer">
                {hubOn(data?.company, 'portalChangeRequests') && (
                  <Button variant="secondary" disabled={!!preview} onClick={() => setAction('request-changes')}>
                    Request changes
                  </Button>
                )}
                <Button disabled={!!preview} onClick={() => setAction('approve')}>
                  <Check size={16} />
                  Approve {word.one}
                </Button>
              </div>
            )}
            {selected.kind === 'invoices' && !!selected.record.payments?.length && (
              <section className="portal-payments" aria-label="Payments">
                <h3>Payments</h3>
                <ul>
                  {selected.record.payments.map((payment) => (
                    <li key={payment.id}>
                      <span>
                        {date(payment.createdAt)} · {paymentMethodLabels[payment.method] ?? payment.method}
                      </span>
                      <strong>{money(payment.amountCents, companyCurrency)}</strong>
                      <Button
                        variant="ghost"
                        busy={
                          downloading ===
                          portalDownload(
                            { kind: 'receipt', id: payment.id, number: Number(selected.record.number ?? 0) },
                            !!preview,
                          ).path
                        }
                        aria-label={`Download the receipt for the ${money(payment.amountCents, companyCurrency)} payment of ${date(payment.createdAt)}`}
                        onClick={() =>
                          void download({
                            kind: 'receipt',
                            id: payment.id,
                            number: Number(selected.record.number ?? 0),
                          })
                        }
                      >
                        <Receipt size={14} />
                        Receipt
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {/* Pay online when the business takes online payments; otherwise how to pay. */}
            {selected.kind === 'invoices' && (
              <PortalPayInvoice
                token={preview ? '' : token}
                invoice={{
                  id: selected.record.id,
                  status: selected.record.status,
                  totalCents: selected.record.totalCents,
                  paidCents: selected.record.paidCents,
                  allowPartialOnline: selected.record.allowPartialOnline,
                  pricingMode: selected.record.pricingMode,
                }}
                options={paymentOptions}
                currency={companyCurrency}
              />
            )}
          </Modal>
        )}
        {action && (
          <Modal
            title={
              action === 'request'
                ? 'Request a service'
                : action === 'approve'
                  ? `Approve this ${word.one}`
                  : `Request ${word.one} changes`
            }
            onClose={() => setAction(null)}
          >
            <Form
              submitLabel={action === 'approve' ? 'Confirm approval' : 'Submit request'}
              onCancel={() => setAction(null)}
              onSubmit={async (form) => {
                if (action === 'request')
                  await mutate('portal/requests', {
                    title: value(form, 'title'),
                    description: optional(form, 'description'),
                    propertyId: optional(form, 'propertyId'),
                  });
                else if (selected) {
                  const approval =
                    action === 'approve'
                      ? approvalBody(
                          hubOn(data?.company, 'portalRequireSignature'),
                          signMode,
                          value(form, 'name'),
                          drawn,
                        )
                      : null;
                  if (approval && 'error' in approval) throw new Error(approval.error);
                  const answered = await answer(
                    selected.record,
                    approval ? 'approve' : 'request-changes',
                    approval
                      ? {
                          ...approval.body,
                          ...(hasOptionalItems(selected.record.lineItems)
                            ? { selectedItemIds: selectedOptionalIds(selected.record.lineItems) }
                            : {}),
                        }
                      : { message: value(form, 'message') },
                  );
                  if (!answered) return;
                }
                setSuccess(
                  action === 'approve'
                    ? `Your ${word.one} has been approved. A confirmation email is on its way.`
                    : action === 'request'
                      ? 'Your service request has been submitted.'
                      : `Thanks, your requested changes were sent. The ${word.one} will reappear here once it has been updated.`,
                );
                setAction(null);
                setSelected(null);
                setSignMode('type');
                setDrawn(null);
                await load();
              }}
            >
              {action === 'approve' ? (
                <>
                  <p className="confirm-copy">
                    By {hubOn(data?.company, 'portalRequireSignature') ? 'signing and confirming' : 'confirming'}, you
                    acknowledge and approve the services and pricing shown in this {word.one}
                    {hasOptionalItems(selected?.record.lineItems) ? ', including the optional items you selected' : ''}.
                    {selected?.record.totalCents != null && (
                      <> Total: {money(selected.record.totalCents, companyCurrency)}.</>
                    )}
                  </p>
                  {hubOn(data?.company, 'portalRequireSignature') && (
                    <>
                      <div className="segmented portal-sign-mode" role="group" aria-label="How to sign">
                        {(['type', 'draw'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={signMode === mode}
                            className={signMode === mode ? 'selected' : ''}
                            onClick={() => setSignMode(mode)}
                          >
                            {mode === 'type' ? 'Type your name' : 'Draw your signature'}
                          </button>
                        ))}
                      </div>
                      <Field label="Your full name" required>
                        <input name="name" required defaultValue={data?.client.name} />
                      </Field>
                      {signMode === 'draw' &&
                        (drawn ? (
                          <div className="signature-preview">
                            <img src={drawn} alt="Your signature" />
                            <Button type="button" variant="ghost" onClick={() => setDrawn(null)}>
                              Sign again
                            </Button>
                          </div>
                        ) : (
                          <SignaturePad
                            onUpload={async (file) => {
                              const reader = new FileReader();
                              const url = await new Promise<string>((resolve, reject) => {
                                reader.onload = () => resolve(String(reader.result));
                                reader.onerror = () => reject(new Error('Unable to read the signature.'));
                                reader.readAsDataURL(file);
                              });
                              setDrawn(url);
                            }}
                          />
                        ))}
                    </>
                  )}
                </>
              ) : action === 'request-changes' ? (
                <Field label="What would you like to change?" required>
                  <textarea name="message" rows={4} required />
                </Field>
              ) : (
                <>
                  <Field label="What do you need?" required>
                    <input name="title" required placeholder="e.g. Spring garden cleanup" />
                  </Field>
                  <Field label="Property">
                    <Select name="propertyId">
                      <option value="">Choose a property (optional)</option>
                      {data?.properties.map((property) => (
                        <option key={property.id} value={property.id}>
                          {property.name} · {property.address}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Tell us a little more">
                    <textarea name="description" rows={4} />
                  </Field>
                </>
              )}
            </Form>
          </Modal>
        )}
      </main>
    </div>
  );
}
