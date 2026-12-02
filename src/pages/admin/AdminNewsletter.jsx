import { useState, useCallback } from 'react';
import { adminApi } from '../../api.js';
import {
  Button, Panel, PageHeader, Toolbar, DataTable, EmptyState, ErrorBanner,
  LoadingBlock,
  Input, Textarea, Label, Alert, Select,
} from '../../components/admin/ui.jsx';
import { useAdminList } from '../../components/admin/useAdminList.js';
import {
  EMAIL_NEWSLETTER_TEMPLATES, SMS_NEWSLETTER_TEMPLATES,
} from './newsletterTemplates.js';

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
    <>
      <PageHeader
        title='Newsletter'
        subtitle='Email and SMS campaigns'
      />

      <Panel className='mt-6'>
        <PageHeader title='Choose Recipients' subtitle='Send campaigns to customers or platform merchants' />
        <Panel className='mt-6 p-6'>
          <div className='space-y-4'>
            <fieldset className='flex flex-wrap gap-4' disabled={emailSending || smsSending}>
              <Label className='flex items-center gap-2'>
                <input
                  type='radio'
                  name='newsletterAudience'
                  value='customers'
                  checked={audience === 'customers'}
                  onChange={() => selectAudience('customers')}
                  className='peer cursor-pointer'
                />
                <span className='text-sm font-medium'>Customers of a merchant</span>
              </Label>
              <Label className='flex items-center gap-2'>
                <input
                  type='radio'
                  name='newsletterAudience'
                  value='merchants'
                  checked={audience === 'merchants'}
                  onChange={() => selectAudience('merchants')}
                  className='peer cursor-pointer'
                />
                <span className='text-sm font-medium'>Platform merchants</span>
              </Label>
            </fieldset>
            {audience === 'customers' ? (
              <div>
                <Label>Merchant</Label>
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
              <Alert tone='info'>
                Merchant campaigns use each platform merchant's registered email address or phone number.
              </Alert>
            )}
            {audience === 'customers' && !selectedStoreId && (
              <Alert tone='warning'>
                Select a merchant to see their customers and send newsletters or SMS.
              </Alert>
            )}
          </div>
        </Panel>
      </Panel>

      {audience === 'merchants' || selectedStoreId ? (
        <>
      <Panel className='drop-shadow-sm'>
        <PageHeader
          title='Email Newsletter'
          subtitle={`Send email campaigns to ${recipientLabel} with email addresses`}
        />
        <Panel className='mt-6 p-6'>
          <div className='space-y-4'>
            <div>
              <label className='block text-sm font-medium mb-2' htmlFor='emailTemplate'>Start with a template</label>
              <select
                id='emailTemplate'
                value={emailTemplateId}
                onChange={(e) => applyEmailTemplate(e.target.value)}
                disabled={emailSending}
                className='w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm'
              >
                <option value=''>Custom email</option>
                {EMAIL_NEWSLETTER_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
              </select>
              <p className='mt-1 text-xs text-slate-500'>
                Templates are editable. <code>{'{{name}}'}</code> and <code>{'{{store}}'}</code> are filled in per recipient; replace bracketed instructions before sending.
              </p>
            </div>
            <div>
              <label className='block text-sm font-medium mb-2'>Subject (required)</label>
              <Input
                value={emailSubject}
                onChange={e => setEmailSubject(e.target.value)}
                placeholder='Write a clear subject'
                disabled={emailSending}
              />
            </div>
            <div>
              <label className='block text-sm font-medium mb-2'>Message</label>
              <Textarea
                value={emailMessage}
                onChange={e => setEmailMessage(e.target.value)}
                placeholder='Write your message. You can use {{name}} and {{store}}.'
                rows={6}
                disabled={emailSending}
              />
            </div>
            <div className='flex items-center gap-3'>
              <fieldset disabled={emailSending} className='flex flex-wrap gap-4'>
                <Label className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name='emailRecipientType'
                    value='all'
                    checked={emailRecipientType === 'all'}
                    onChange={(e) => setEmailRecipientType(e.target.value)}
                    className='peer cursor-pointer'
                  />
                  <span className='text-sm font-medium'>Send to all {recipientLabel}</span>
                </Label>
                <Label className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name='emailRecipientType'
                    value='selected'
                    checked={emailRecipientType === 'selected'}
                    onChange={(e) => setEmailRecipientType(e.target.value)}
                    className='peer cursor-pointer'
                  />
                  <span className='text-sm font-medium'>Send to selected {recipientLabel}</span>
                </Label>
              </fieldset>
            </div>
            {!emailHasRecipients && (
              <Alert tone='warning' className='mt-2'>
                No recipients selected. Select {recipientLabel} from the table below, or choose Send to all {recipientLabel}.
              </Alert>
            )}
            {emailSendError && (
              <Alert tone='danger' className='mt-2'>{emailSendError}</Alert>
            )}
            {emailSendResult && (
              <Alert tone='success' className='mt-2'>
                {emailSendResult.message}
              </Alert>
            )}
            <Button
              tone='primary'
              size='lg'
              block
              disabled={emailSending || !emailSubject.trim() || !emailMessage.trim() || !emailHasRecipients}
              onClick={sendEmailNewsletter}
            >
              {emailSending ? 'Sending email...' : 'Send email newsletter'}
            </Button>
          </div>
        </Panel>
      </Panel>

      {/* SMS Newsletter section */}
      <Panel className='drop-shadow-sm mt-8'>
        <PageHeader
          title='SMS'
          subtitle={`Send bulk messages to ${recipientLabel} with phone numbers`}
        />
        <Panel className='mt-6 p-6'>
          <div className='space-y-4'>
            <div>
              <label className='block text-sm font-medium mb-2' htmlFor='smsTemplate'>Start with a template</label>
              <select
                id='smsTemplate'
                value={smsTemplateId}
                onChange={(e) => applySmsTemplate(e.target.value)}
                disabled={smsSending}
                className='w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm'
              >
                <option value=''>Custom SMS</option>
                {SMS_NEWSLETTER_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
              </select>
              <p className='mt-1 text-xs text-slate-500'>
                Templates are editable. <code>{'{{name}}'}</code> and <code>{'{{store}}'}</code> are personalized; replace bracketed instructions before sending.
              </p>
            </div>
            <div>
              <label className='block text-sm font-medium mb-2'>Message <span className='text-slate-400'>(no subject)</span></label>
              <Textarea
                value={smsMessage}
                onChange={e => setSmsMessage(e.target.value)}
                placeholder='Write your message. You can use {{name}} and {{store}}.'
                rows={6}
                disabled={smsSending}
              />
            </div>
            <div className='flex items-center justify-between text-sm text-slate-500'>
              <span>{smsCharCount} characters</span>
              <span>Estimated segments: {smsSegments} (140 characters per segment; personalization may change this)</span>
            </div>
            <div className='flex items-center gap-3'>
              <fieldset disabled={smsSending} className='flex flex-wrap gap-4'>
                <Label className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name='smsRecipientType'
                    value='all'
                    checked={smsRecipientType === 'all'}
                    onChange={(e) => setSmsRecipientType(e.target.value)}
                    className='peer cursor-pointer'
                  />
                  <span className='text-sm font-medium'>Send to all {recipientLabel}</span>
                </Label>
                <Label className='flex items-center gap-2'>
                  <input
                    type='radio'
                    name='smsRecipientType'
                    value='selected'
                    checked={smsRecipientType === 'selected'}
                    onChange={(e) => setSmsRecipientType(e.target.value)}
                    className='peer cursor-pointer'
                  />
                  <span className='text-sm font-medium'>Send to selected {recipientLabel}</span>
                  <span className='text-xs text-slate-500 ml-2'>({smsSelectedIds.size})</span>
                </Label>
              </fieldset>
            </div>
            {!smsHasRecipients && (
              <Alert tone='warning' className='mt-2'>
                No recipients selected. Select {recipientLabel} from the table below, or choose Send to all {recipientLabel}.
              </Alert>
            )}
            {smsSendError && (
              <Alert tone='danger' className='mt-2'>{smsSendError}</Alert>
            )}
            {smsSendResult && (
              <Alert tone='success' className='mt-2'>
                {smsSendResult.message}
              </Alert>
            )}
            <Button
              tone='primary'
              size='lg'
              block
              disabled={smsSending || !smsMessage.trim() || !smsHasRecipients}
              onClick={sendSmsNewsletter}
            >
              {smsSending ? 'Sending SMS...' : 'Send bulk SMS'}
            </Button>
          </div>
        </Panel>
      </Panel>

      {/* Recipient selector table */}
      <Panel className='mt-8'>
        <PageHeader
          title={`Send to ${recipientLabel}`}
          subtitle={`Check the boxes to select ${recipientLabel} for a specific campaign`}
        />
        <Panel className='mt-6 p-6'>
          {audience === 'merchants' && (
            <div className='mb-4 max-w-md'>
              <Label>Search merchants</Label>
              <Input
                value={merchants.term}
                onChange={(event) => merchants.setTerm(event.target.value)}
                placeholder='Search by merchant name, email or phone'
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
                          className='cursor-pointer'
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
                          className='cursor-pointer'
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
                <div className='flex items-center justify-end gap-3 border-t mt-3 px-3 py-2'>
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
              <div className='flex items-center justify-between px-3 py-2 border-t mt-3'>
                <span className='text-sm text-slate-600'>
                  {emailSelectedIds.size} {recipientLabel} selected for email
                </span>
                <span className='text-sm text-slate-600'>
                  {smsSelectedIds.size} {recipientLabel} selected for SMS
                </span>
              </div>
            </>
          )}
        </Panel>
      </Panel>
        </>
      ) : null}
    </>
  );
}
