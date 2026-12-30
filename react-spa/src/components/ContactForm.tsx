import React from 'react';
import { Send, CheckCircle } from 'lucide-react';
import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { cpTrpc } from '../lib/cp-trpc';

type FormState = 'idle' | 'sending' | 'sent' | 'error';
type ContactIntent = 'quote' | 'remoteActivation' | 'demo';
type DeploymentPartnerNeed = 'no' | 'yes' | 'notSure';

export function ContactForm() {
  const t = useClassroomPathT();
  const [state, setState] = React.useState<FormState>('idle');
  const [name, setName] = React.useState('');
  const [center, setCenter] = React.useState('');
  const [email, setEmail] = React.useState('');
  const [classrooms, setClassrooms] = React.useState('');
  const [technicalOwner, setTechnicalOwner] = React.useState('');
  const [intent, setIntent] = React.useState<ContactIntent>('quote');
  const [deploymentPartnerNeed, setDeploymentPartnerNeed] =
    React.useState<DeploymentPartnerNeed>('no');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState('sending');

    try {
      await cpTrpc.contact.submit.mutate({
        name,
        center,
        email,
        classrooms: classrooms.trim() === '' ? undefined : Number(classrooms),
        technicalOwner: technicalOwner.trim() === '' ? undefined : technicalOwner.trim(),
        deploymentPartnerNeed,
        intent,
      });
      setState('sent');
    } catch {
      setState('error');
    }
  };

  if (state === 'sent') {
    return (
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-8 py-12 text-center">
        <CheckCircle size={48} className="mx-auto text-emerald-600" />
        <h3 className="mt-4 text-xl font-semibold text-slate-900">{t('contact.sent.title')}</h3>
        <p className="mt-2 text-sm text-slate-600">{t('contact.sent.body')}</p>
        <button
          type="button"
          onClick={() => setState('idle')}
          className="mt-6 text-sm font-medium text-sky-700 transition hover:text-sky-600"
        >
          {t('contact.sent.again')}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-5">
      {state === 'error' ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {t('contact.error.before')}
          <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`} className="font-medium underline">
            {PUBLIC_CONTACT_EMAIL}
          </a>
          {t('contact.error.after')}
        </p>
      ) : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="contact-name" className="block text-sm font-medium text-slate-700">
            {t('contact.name.label')}
          </label>
          <input
            id="contact-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
            placeholder={t('contact.name.placeholder')}
          />
        </div>
        <div>
          <label htmlFor="contact-center" className="block text-sm font-medium text-slate-700">
            {t('contact.center.label')}
          </label>
          <input
            id="contact-center"
            type="text"
            required
            value={center}
            onChange={(e) => setCenter(e.target.value)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
            placeholder={t('contact.center.placeholder')}
          />
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="contact-email" className="block text-sm font-medium text-slate-700">
            {t('contact.email.label')}
          </label>
          <input
            id="contact-email"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
            placeholder={t('contact.email.placeholder')}
          />
        </div>
        <div>
          <label htmlFor="contact-classrooms" className="block text-sm font-medium text-slate-700">
            {t('contact.classrooms.label')}
          </label>
          <input
            id="contact-classrooms"
            type="number"
            min="1"
            value={classrooms}
            onChange={(e) => setClassrooms(e.target.value)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
            placeholder="12"
          />
        </div>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label
            htmlFor="contact-technical-owner"
            className="block text-sm font-medium text-slate-700"
          >
            {t('contact.technicalOwner.label')}
          </label>
          <input
            id="contact-technical-owner"
            type="text"
            value={technicalOwner}
            onChange={(e) => setTechnicalOwner(e.target.value)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
            placeholder={t('contact.technicalOwner.placeholder')}
          />
        </div>
        <div>
          <label
            htmlFor="contact-deployment-partner"
            className="block text-sm font-medium text-slate-700"
          >
            {t('contact.partner.label')}
          </label>
          <select
            id="contact-deployment-partner"
            value={deploymentPartnerNeed}
            onChange={(e) => setDeploymentPartnerNeed(e.target.value as DeploymentPartnerNeed)}
            className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
          >
            <option value="no">{t('contact.no')}</option>
            <option value="yes">{t('contact.yes')}</option>
            <option value="notSure">{t('contact.notSure')}</option>
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="contact-intent" className="block text-sm font-medium text-slate-700">
          {t('contact.intent.label')}
        </label>
        <select
          id="contact-intent"
          value={intent}
          onChange={(e) => setIntent(e.target.value as ContactIntent)}
          className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-sky-500 focus:ring-2 focus:ring-sky-200"
        >
          <option value="quote">{t('contact.intent.quote')}</option>
          <option value="remoteActivation">{t('contact.intent.remoteActivation')}</option>
          <option value="demo">{t('contact.intent.demo')}</option>
        </select>
      </div>
      <button
        type="submit"
        disabled={state === 'sending'}
        className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-sky-900/25 transition hover:bg-sky-500 disabled:opacity-60"
      >
        {state === 'sending' ? (
          <>
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            {t('contact.sending')}
          </>
        ) : (
          <>
            <Send size={16} />
            {t('contact.submit')}
          </>
        )}
      </button>
    </form>
  );
}
