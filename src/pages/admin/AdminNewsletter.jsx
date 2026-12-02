import { useState, useCallback } from 'react';
import { adminApi } from '../../api.js';
import {
  Button, Panel, PageHeader, PanelHeader, DataTable, EmptyState, ErrorBanner,
  LoadingBlock,
  Input, Textarea, Label, Alert, Select,
} from '../../components/admin/ui.jsx';
import { useAdminList } from '../../components/admin/useAdminList.js';
import {
  EMAIL_NEWSLETTER_TEMPLATES, SMS_NEWSLETTER_TEMPLATES,
} from './newsletterTemplates.js';

const CONTROL_CLASS = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-sm text-slate-800 shadow-sm outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-4 focus:ring-blue-100 disabled:cursor-not-allowed disabled:bg-slate-50';

export default function AdminNewsletter() {
  const merchants = useAdminList('/api/admin/merchants', { params: { rowsKey: 'merchants' }, limit: 100 });
  const [audience, setAudience] = useState('customers');
  const [selectedStoreId, setSelectedStoreId] = useState('');
  const customers = useAdminList('/api/admin/customers', {
    params: { rowsKey: 'customers', storeId: selectedStoreId },
    limit: 100,
    enabled: Boolean(selectedStoreId),
  });

  /* ---- Email newsletter state ---- */
  const [emailTemplateId, setEmailTemplateId] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [emailMessage, setEmailMessage] = useState('');
  const [emailRecipientType, setEmailRecipientType] = useState('all');
  const [emailSelectedIds, setEmailSelectedIds] = useState(new Set());
  const [emailSending, setEmailSending] = useState(false);
  const [emailSendError, setEmailSendError] = useState('');
  const [emailSendResult, setEmailSendResult] = useState(null);

  /* ---- SMS newsletter state ---- */
  const [smsTemplateId, setSmsTemplateId] = useState('');
  const [smsMessage, setSmsMessage] = useState('');
  const [smsRecipientType, setSmsRecipientType] = useState('all');
  const [smsSelectedIds, setSmsSelectedIds] = useState(new Set());
  const [smsSending, setSmsSending] = useState(false);
  const [smsSendError, setSmsSendError] = useState('');
  const [smsSendResult, setSmsSendResult] = useState(null);


  const merchantOptions = merchants.rows.map((m) => ({
    value: m.id,
    label: m.name || m.slug || 'Unnamed',
  }));
  const selectStore = (storeId) => {
    setSelectedStoreId(storeId);
    setEmailSelectedIds(new Set());
    setSmsSelectedIds(new Set());
    setEmailSendResult(null);
    setSmsSendResult(null);
    setEmailSendError('');
    setSmsSendError('');
  };
  const selectAudience = (nextAudience) => {
    setAudience(nextAudience);
    setEmailRecipientType(nextAudience === 'merchants' ? 'selected' : 'all');
    setSmsRecipientType(nextAudience === 'merchants' ? 'selected' : 'all');
    if (nextAudience === 'customers') {
      merchants.setTerm('');
      merchants.setPage(1);
    }
    setEmailSelectedIds(new Set());
    setSmsSelectedIds(new Set());
    setEmailSendResult(null);
    setSmsSendResult(null);
    setEmailSendError('');
    setSmsSendError('');
  };
  const recipientLabel = audience === 'customers' ? 'customers' : 'merchants';

  /* ---- Email helpers ---- */
  const toggleEmailSelection = useCallback((id) => {
    setEmailSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const isEmailSelected = useCallback((id) => emailSelectedIds.has(id), [emailSelectedIds]);
  const emailHasRecipients = emailRecipientType === 'all' || emailSelectedIds.size > 0;
  const applyEmailTemplate = (templateId) => {
    setEmailTemplateId(templateId);
    const template = EMAIL_NEWSLETTER_TEMPLATES.find((item) => item.id === templateId);
    if (template) {
      setEmailSubject(template.subject);
      setEmailMessage(template.message);
    }
  };

  const sendEmailNewsletter = useCallback(async () => {
    if (!emailSubject.trim()) {
      setEmailSendError('Subject is required for email newsletters.');
      return;
    }
    if (!emailMessage.trim()) {
      setEmailSendError('Message is required.');
      return;
    }
    if (!emailHasRecipients) {
      setEmailSendError('Please select recipients.');
      return;
    }
    setEmailSending(true);
    setEmailSendError('');
    setEmailSendResult(null);
    try {
      const json = await adminApi.post('/api/admin/newsletter/send-email', {
        subject: emailSubject.trim(),
        message: emailMessage.trim(),
        audience,
        recipientType: emailRecipientType,
        customerIds: audience === 'customers' && emailRecipientType === 'selected' ? Array.from(emailSelectedIds) : [],
        merchantIds: audience === 'merchants' && emailRecipientType === 'selected' ? Array.from(emailSelectedIds) : [],
        storeId: audience === 'customers' ? selectedStoreId : undefined,
      });
      setEmailSendResult(json);
      setEmailSubject('');
      setEmailMessage('');
      setEmailSelectedIds(new Set());
    } catch (err) {
      setEmailSendError(err.message || 'Failed to send email newsletter.');
      console.error('Newsletter send error:', err);
    } finally {
      setEmailSending(false);
    }
  }, [emailSubject, emailMessage, audience, emailRecipientType, emailSelectedIds, selectedStoreId]);

  /* ---- SMS helpers ---- */
  const toggleSmsSelection = useCallback((id) => {
    setSmsSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const isSmsSelected = useCallback((id) => smsSelectedIds.has(id), [smsSelectedIds]);
  const smsHasRecipients = smsRecipientType === 'all' || smsSelectedIds.size > 0;
  const smsCharCount = smsMessage.length;
  const smsSegments = Math.ceil(smsCharCount / 140);
  const applySmsTemplate = (templateId) => {
    setSmsTemplateId(templateId);
    const template = SMS_NEWSLETTER_TEMPLATES.find((item) => item.id === templateId);
    if (template) setSmsMessage(template.message);
  };

  const sendSmsNewsletter = useCallback(async () => {
    if (!smsMessage.trim()) {
      setSmsSendError('Message is required.');
      return;
    }
    if (!smsHasRecipients) {
      setSmsSendError('Please select recipients.');
      return;
    }
    setSmsSending(true);
    setSmsSendError('');
    setSmsSendResult(null);
    try {
      const json = await adminApi.post('/api/admin/newsletter/send-sms', {
        message: smsMessage.trim(),
        audience,
        recipientType: smsRecipientType,
        customerIds: audience === 'customers' && smsRecipientType === 'selected' ? Array.from(smsSelectedIds) : [],
        merchantIds: audience === 'merchants' && smsRecipientType === 'selected' ? Array.from(smsSelectedIds) : [],
        storeId: audience === 'customers' ? selectedStoreId : undefined,
      });
      setSmsSendResult(json);
      setSmsMessage('');
      setSmsSelectedIds(new Set());
    } catch (err) {
      setSmsSendError(err.message || 'Failed to send SMS.');
      console.error('SMS send error:', err);
    } finally {
      setSmsSending(false);
    }
  }, [smsMessage, audience, smsRecipientType, smsSelectedIds, selectedStoreId]);

  return (
    <div className='space-y-6 pb-8'>
      <PageHeader
        title='Newsletter'
        subtitle='Compose and send email or SMS campaigns to customers and merchants.'
      />

      <Panel className='overflow-hidden'>
        <PanelHeader
          title='Choose recipients'
          subtitle='Choose who receives this campaign and how to reach them.'
        />
        <div className='space-y-5 p-5 sm:p-6'>
          <fieldset className='grid gap-3 sm:grid-cols-2' disabled={emailSending || smsSending}>
            <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
              audience === 'customers' ? 'border-blue-300 bg-blue-50 shadow-sm' : 'border-slate-200 bg-white hover:border-slate-300'
            }`}>
                <input
                  type='radio'
                  name='newsletterAudience'
                  value='customers'
                  checked={audience === 'customers'}
                  onChange={() => selectAudience('customers')}
                  className='mt-1 h-4 w-4 accent-blue-600'
                />
                <span>
                  <span className='block text-sm font-bold text-slate-800'>Customers of a merchant</span>
                  <span className='mt-1 block text-xs leading-5 text-slate-500'>Target customers belonging to one selected store.</span>
                </span>
            </Label>
            <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition ${
              audience === 'merchants' ? 'border-blue-300 bg-blue-50 shadow-sm' : 'border-slate-200 bg-white hover:border-slate-300'
            }`}>
                <input
                  type='radio'
                  name='newsletterAudience'
                  value='merchants'
                  checked={audience === 'merchants'}
                  onChange={() => selectAudience('merchants')}
                  className='mt-1 h-4 w-4 accent-blue-600'
                />
                <span>
                  <span className='block text-sm font-bold text-slate-800'>Platform merchants</span>
                  <span className='mt-1 block text-xs leading-5 text-slate-500'>Send directly to merchant account contacts.</span>
                </span>
            </Label>
          </fieldset>
          {audience === 'customers' ? (
            <div className='max-w-xl'>
                <Label className='mb-2 block text-sm font-semibold text-slate-700'>Merchant</Label>
                <Select
                  value={selectedStoreId || ''}
                  onChange={selectStore}
                  placeholder='Select a merchant...'
                  options={[{ value: '', label: 'Select a merchant...' }, ...merchantOptions]}
                  disabled={merchants.loading}
                />
                {merchants.error && (
                  <ErrorBanner error={merchants.error} onRetry={merchants.reload} />
                )}
            </div>
          ) : (
            <Alert tone='info' className='rounded-xl border border-blue-100 border-l-4'>
              Merchant campaigns use each platform merchant's registered email address or phone number.
            </Alert>
          )}
          {audience === 'customers' && !selectedStoreId && (
            <Alert tone='warning' className='rounded-xl border border-amber-100 border-l-4'>
              Select a merchant to see their customers and send newsletters or SMS.
            </Alert>
          )}
        </div>
      </Panel>

      {audience === 'merchants' || selectedStoreId ? (
        <>
      <div className='grid items-start gap-5 xl:grid-cols-2'>
      <Panel className='overflow-hidden'>
        <PanelHeader
          title='Email Newsletter'
          subtitle={`Send email campaigns to ${recipientLabel} with email addresses`}
        />
        <div className='space-y-5 p-5 sm:p-6'>
            <div>
              <label className='mb-2 block text-sm font-semibold text-slate-700' htmlFor='emailTemplate'>Start with a template</label>
              <select
                id='emailTemplate'
                value={emailTemplateId}
                onChange={(e) => applyEmailTemplate(e.target.value)}
                disabled={emailSending}
                className={`${CONTROL_CLASS} cursor-pointer`}
              >
                <option value=''>Custom email</option>
                {EMAIL_NEWSLETTER_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
              </select>
              <p className='mt-2 text-xs leading-5 text-slate-500'>
                Templates are editable. <code>{'{{name}}'}</code> and <code>{'{{store}}'}</code> are filled in per recipient; replace bracketed instructions before sending.
              </p>
            </div>
            <div>
              <label className='mb-2 block text-sm font-semibold text-slate-700'>Subject <span className='font-normal text-slate-400'>(required)</span></label>
              <Input
                value={emailSubject}
                onChange={e => setEmailSubject(e.target.value)}
                placeholder='Write a clear subject'
                disabled={emailSending}
                className={CONTROL_CLASS}
              />
            </div>
            <div>
              <label className='mb-2 block text-sm font-semibold text-slate-700'>Message</label>
              <Textarea
                value={emailMessage}
                onChange={e => setEmailMessage(e.target.value)}
                placeholder='Write your message. You can use {{name}} and {{store}}.'
                rows={6}
                disabled={emailSending}
                className={`${CONTROL_CLASS} min-h-40 resize-y leading-6`}
              />
            </div>
            <fieldset disabled={emailSending} className='grid gap-2 sm:grid-cols-2'>
                <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${
                  emailRecipientType === 'all' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 hover:border-slate-300'
                }`}>
                  <input
                    type='radio'
                    name='emailRecipientType'
                    value='all'
                    checked={emailRecipientType === 'all'}
                    onChange={(e) => setEmailRecipientType(e.target.value)}
                    className='mt-1 h-4 w-4 accent-blue-600'
                  />
                  <span className='text-sm font-semibold text-slate-700'>All {recipientLabel}</span>
                </Label>
                <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${
                  emailRecipientType === 'selected' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 hover:border-slate-300'
                }`}>
                  <input
                    type='radio'
                    name='emailRecipientType'
                    value='selected'
                    checked={emailRecipientType === 'selected'}
                    onChange={(e) => setEmailRecipientType(e.target.value)}
                    className='mt-1 h-4 w-4 accent-blue-600'
                  />
                  <span className='text-sm font-semibold text-slate-700'>Selected {recipientLabel}</span>
                </Label>
            </fieldset>
            {!emailHasRecipients && (
              <Alert tone='warning' className='rounded-xl border border-amber-100 border-l-4'>
                No recipients selected. Select {recipientLabel} from the table below, or choose Send to all {recipientLabel}.
              </Alert>
            )}
            {emailSendError && (
              <Alert tone='danger' className='rounded-xl border border-red-100 border-l-4'>{emailSendError}</Alert>
            )}
            {emailSendResult && (
              <Alert tone='success' className='rounded-xl border border-emerald-100 border-l-4'>
                {emailSendResult.message}
              </Alert>
            )}
            <Button
              tone='primary'
              className='w-full rounded-xl py-3 text-sm shadow-sm'
              disabled={emailSending || !emailSubject.trim() || !emailMessage.trim() || !emailHasRecipients}
              onClick={sendEmailNewsletter}
            >
              {emailSending ? 'Sending email...' : 'Send email newsletter'}
            </Button>
        </div>
      </Panel>

      {/* SMS Newsletter section */}
      <Panel className='overflow-hidden'>
        <PanelHeader
          title='SMS'
          subtitle={`Send bulk messages to ${recipientLabel} with phone numbers`}
        />
        <div className='space-y-5 p-5 sm:p-6'>
            <div>
              <label className='mb-2 block text-sm font-semibold text-slate-700' htmlFor='smsTemplate'>Start with a template</label>
              <select
                id='smsTemplate'
                value={smsTemplateId}
                onChange={(e) => applySmsTemplate(e.target.value)}
                disabled={smsSending}
                className={`${CONTROL_CLASS} cursor-pointer`}
              >
                <option value=''>Custom SMS</option>
                {SMS_NEWSLETTER_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
              </select>
              <p className='mt-2 text-xs leading-5 text-slate-500'>
                Templates are editable. <code>{'{{name}}'}</code> and <code>{'{{store}}'}</code> are personalized; replace bracketed instructions before sending.
              </p>
            </div>
            <div>
              <label className='mb-2 block text-sm font-semibold text-slate-700'>Message <span className='font-normal text-slate-400'>(no subject)</span></label>
              <Textarea
                value={smsMessage}
                onChange={e => setSmsMessage(e.target.value)}
                placeholder='Write your message. You can use {{name}} and {{store}}.'
                rows={6}
                disabled={smsSending}
                className={`${CONTROL_CLASS} min-h-40 resize-y leading-6`}
              />
            </div>
            <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3.5 py-3 text-xs font-medium text-slate-600'>
              <span>{smsCharCount} characters</span>
              <span>Estimated segments: {smsSegments} <span className='font-normal text-slate-400'>(140 characters each; personalization may change this)</span></span>
            </div>
            <fieldset disabled={smsSending} className='grid gap-2 sm:grid-cols-2'>
                <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${
                  smsRecipientType === 'all' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 hover:border-slate-300'
                }`}>
                  <input
                    type='radio'
                    name='smsRecipientType'
                    value='all'
                    checked={smsRecipientType === 'all'}
                    onChange={(e) => setSmsRecipientType(e.target.value)}
                    className='mt-1 h-4 w-4 accent-blue-600'
                  />
                  <span className='text-sm font-semibold text-slate-700'>All {recipientLabel}</span>
                </Label>
                <Label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition ${
                  smsRecipientType === 'selected' ? 'border-blue-300 bg-blue-50' : 'border-slate-200 hover:border-slate-300'
                }`}>
                  <input
                    type='radio'
                    name='smsRecipientType'
                    value='selected'
                    checked={smsRecipientType === 'selected'}
                    onChange={(e) => setSmsRecipientType(e.target.value)}
                    className='mt-1 h-4 w-4 accent-blue-600'
                  />
                  <span className='text-sm font-semibold text-slate-700'>Selected {recipientLabel} ({smsSelectedIds.size})</span>
                </Label>
            </fieldset>
            {!smsHasRecipients && (
              <Alert tone='warning' className='rounded-xl border border-amber-100 border-l-4'>
                No recipients selected. Select {recipientLabel} from the table below, or choose Send to all {recipientLabel}.
              </Alert>
            )}
            {smsSendError && (
              <Alert tone='danger' className='rounded-xl border border-red-100 border-l-4'>{smsSendError}</Alert>
            )}
            {smsSendResult && (
              <Alert tone='success' className='rounded-xl border border-emerald-100 border-l-4'>
                {smsSendResult.message}
              </Alert>
            )}
            <Button
              tone='primary'
              className='w-full rounded-xl py-3 text-sm shadow-sm'
              disabled={smsSending || !smsMessage.trim() || !smsHasRecipients}
              onClick={sendSmsNewsletter}
            >
              {smsSending ? 'Sending SMS...' : 'Send bulk SMS'}
            </Button>
        </div>
      </Panel>
      </div>

      {/* Recipient selector table */}
      <Panel className='overflow-hidden'>
        <PanelHeader
          title={`Send to ${recipientLabel}`}
          subtitle={`Check the boxes to select ${recipientLabel} for a specific campaign`}
        />
        <div className='p-5 sm:p-6'>
          {audience === 'merchants' && (
            <div className='mb-5 max-w-md'>
              <Label className='mb-2 block text-sm font-semibold text-slate-700'>Search merchants</Label>
              <Input
                value={merchants.term}
                onChange={(event) => merchants.setTerm(event.target.value)}
                placeholder='Search by merchant name, email or phone'
                className={CONTROL_CLASS}
              />
            </div>
          )}
          {(audience === 'customers' ? customers.error : merchants.error) ? (
            <div className='p-5'>
              <ErrorBanner
                error={audience === 'customers' ? customers.error : merchants.error}
                onRetry={audience === 'customers' ? customers.reload : merchants.reload}
              />
            </div>
          ) : (audience === 'customers' ? customers.loading : merchants.loading) ? (
            <LoadingBlock label={`Loading ${recipientLabel}...`} />
          ) : (
            <>
              {audience === 'merchants' && merchants.total > 0 && (
                <p className='mb-3 text-sm text-slate-500'>
                  {merchants.total.toLocaleString()} merchant{merchants.total === 1 ? '' : 's'} available.
                  {merchants.pages > 1 ? ' Selected recipients can be chosen across pages.' : ''}
                </p>
              )}
              <DataTable
                rows={audience === 'customers' ? customers.rows : merchants.rows}
                empty={<EmptyState title={`No ${recipientLabel} found.`} />}
                columns={[
                  {
                    key: 'name',
                    label: audience === 'customers' ? 'Customer' : 'Merchant / owner',
                    render: (row) => audience === 'customers'
                      ? row.name || 'Unnamed'
                      : `${row.ownerName ? `${row.ownerName} - ` : ''}${row.name || 'Unnamed'}`,
                  },
                  {
                    key: 'emailSelection',
                    label: 'Email',
                    render: (row) => (
                      <label className='flex items-center gap-2'>
                        <input
                          type='checkbox'
                          checked={isEmailSelected(row.id)}
                          onChange={() => toggleEmailSelection(row.id)}
                          className='h-4 w-4 cursor-pointer accent-blue-600'
                          disabled={emailSending || !row.email}
                        />
                        <span className='text-xs text-slate-500'>{row.email ? 'Select' : 'No email'}</span>
                      </label>
                    ),
                  },
                  {
                    key: 'smsSelection',
                    label: 'SMS',
                    render: (row) => (
                      <label className='flex items-center gap-2'>
                        <input
                          type='checkbox'
                          checked={isSmsSelected(row.id)}
                          onChange={() => toggleSmsSelection(row.id)}
                          className='h-4 w-4 cursor-pointer accent-blue-600'
                          disabled={smsSending || !row.phone}
                        />
                        <span className='text-xs text-slate-500'>{row.phone ? 'Select' : 'No phone'}</span>
                      </label>
                    ),
                  },
                  {
                    key: 'contact',
                    label: 'Contact details',
                    render: (row) => (
                      <span className='block'>
                        <span className='block'>{row.email || <span className='text-slate-400'>No email</span>}</span>
                        <span className='block text-xs text-slate-500'>{row.phone || 'No phone'}</span>
                      </span>
                    ),
                  },
                ]}
              />
              {audience === 'merchants' && merchants.pages > 1 && (
                <div className='flex items-center justify-end gap-3 border-t border-slate-100 px-3 py-3'>
                  <Button
                    tone='ghost'
                    disabled={merchants.page <= 1}
                    onClick={() => merchants.setPage(merchants.page - 1)}
                  >
                    Previous
                  </Button>
                  <span className='text-xs font-bold text-slate-600'>
                    Page {merchants.page} of {merchants.pages}
                  </span>
                  <Button
                    tone='ghost'
                    disabled={merchants.page >= merchants.pages}
                    onClick={() => merchants.setPage(merchants.page + 1)}
                  >
                    Next
                  </Button>
                </div>
              )}
              <div className='mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-4 py-3'>
                <span className='text-xs font-medium text-slate-600'>
                  {emailSelectedIds.size} {recipientLabel} selected for email
                </span>
                <span className='text-xs font-medium text-slate-600'>
                  {smsSelectedIds.size} {recipientLabel} selected for SMS
                </span>
              </div>
            </>
          )}
        </div>
      </Panel>
        </>
      ) : null}
    </div>
  );
}
