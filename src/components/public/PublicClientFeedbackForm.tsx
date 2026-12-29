import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Check, CheckCircle2, ChevronRight, Loader2, LockKeyhole, MessageSquare, RefreshCw, Star } from 'lucide-react';
import { FeedbackAnswers, PublicFeedback, SATISFACTION, answerLabel, EXPERIENCE_VERSION, FEEDBACK_QUESTIONS, FEEDBACK_REASONS, feedbackRequest } from '../../services/feedbackPortalService';
import usePageTitle from '../../hooks/usePageTitle';
import logo from '../../assets/logo-colin-dark-mode.png';
import '../clientExperience/client-experience.css';

export default function PublicClientFeedbackForm() {
  const { token = '' } = useParams();
  const [form, setForm] = useState<PublicFeedback | null>(null);
  const [answers, setAnswers] = useState<FeedbackAnswers>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draftError, setDraftError] = useState('');
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [result, setResult] = useState<{ reference: string } | null>(null);
  const revision = useRef(0), saving = useRef(false), submitting = useRef(false), dirty = useRef(false);
  const latestAnswers = useRef<FeedbackAnswers>({});
  const loadVersion = useRef(0);
  const errorRef = useRef<HTMLDivElement>(null);
  usePageTitle('Client feedback');
  const load = async () => {
    const request = ++loadVersion.current;
    setLoading(true); setError('');
    try {
      const data = await feedbackRequest<PublicFeedback>('/public/form', 'POST', {}, token);
      if (request !== loadVersion.current) return;
      setResult(null);
      setForm(data);
      if (data.submitted) setResult({ reference: data.reference });
      else { setAnswers(data.draft); latestAnswers.current = data.draft; revision.current = data.draftRevision; setSavedAt(data.draftSavedAt || ''); dirty.current = false; }
    } catch (reason: any) { if (request === loadVersion.current) setError(reason.message); }
    finally { if (request === loadVersion.current) setLoading(false); }
  };
  useEffect(() => { void load(); return () => { loadVersion.current++; }; }, [token]);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  const update = (patch: Partial<FeedbackAnswers>) => {
    const next = { ...latestAnswers.current, ...patch };
    latestAnswers.current = next; dirty.current = true; setAnswers(next); setDraftError('');
  };
  const saveDraft = async () => {
    if (!form || result || !dirty.current || saving.current || submitting.current) return;
    saving.current = true;
    const snapshot = latestAnswers.current;
    const request = loadVersion.current;
    try {
      const data = await feedbackRequest<{ revision: number; savedAt: string }>('/public/draft', 'PUT', { revision: revision.current, answers: snapshot }, token);
      if (request !== loadVersion.current) return;
      revision.current = data.revision; setSavedAt(data.savedAt); setDraftError('');
      if (latestAnswers.current === snapshot) dirty.current = false;
    } catch (reason: any) { if (request === loadVersion.current) setDraftError(reason.message); }
    finally { saving.current = false; if (request === loadVersion.current && latestAnswers.current !== snapshot && dirty.current) setTimeout(() => void saveDraft(), 200); }
  };
  useEffect(() => {
    if (!form || result) return;
    const timer = setTimeout(() => void saveDraft(), 1200);
    return () => clearTimeout(timer);
  }, [answers, form, result]);
  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => { if (dirty.current && !submitting.current && !result) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [result]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form || submitting.current) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      const data = await feedbackRequest<{ reference: string }>('/public/submit', 'POST', { version: form.version, answers: latestAnswers.current, acknowledged }, token);
      dirty.current = false; setResult(data);
    } catch (reason: any) { setError(reason.message); }
    finally { submitting.current = false; setBusy(false); }
  };
  const lost = form?.feedbackType === 'LOST_PROSPECT_FEEDBACK';
  const modern = form?.version === EXPERIENCE_VERSION;
  const mid = modern && form?.feedbackType === 'MID_MATTER_FEEDBACK';
  const completion = modern && form?.feedbackType === 'MATTER_COMPLETION_FEEDBACK';
  return <main className="cx-public">
    <header className="cx-public-brand"><img src={logo} alt="Colin & Colin Legal Solutions" /><span>Client feedback</span></header>
    <div className="cx-public-layout">
      <section className="cx-public-card" aria-busy={loading || busy}>
        {loading ? <div className="cx-empty" role="status"><Loader2 className="cx-spin" />Loading feedback form…</div> : result ? <div className="cx-thank-you"><span><CheckCircle2 size={38} /></span><h1>Thank you for sharing.</h1><p>Your feedback has been received.</p><div className="cx-reference"><small>Reference</small><strong>{result.reference}</strong></div></div> : !form ? <div className="cx-empty"><MessageSquare size={32} /><h1>We couldn’t open this invitation</h1><div ref={errorRef} tabIndex={-1} role="alert" className="cx-error">{error}</div><button className="cx-button secondary" onClick={() => void load()}><RefreshCw size={15} />Try again</button></div> : <form onSubmit={submit}>
          <div className="cx-public-form-heading"><h1>{lost ? 'Help us understand your decision.' : mid ? 'Mid-matter feedback' : completion ? 'Matter completion feedback' : 'How was your experience?'}</h1><p>{form.clientName}</p>{form.introduction && <p>{form.introduction}</p>}</div>
          {modern && lost ? <div className="cx-field">
            <label htmlFor="cx-reason">What is the primary reason you did not proceed with us? <span>*</span></label>
            <select id="cx-reason" value={answers.primaryReasonDetail || ''} required disabled={busy} onChange={event => {
              const detail = event.target.value;
              const group = FEEDBACK_REASONS.find(g => g.options.some(option => option === detail));
              update({ primaryReasonCategory: group?.category || '', primaryReasonDetail: detail });
            }}>
              <option value="">Choose one reason</option>
              {FEEDBACK_REASONS.map(group => <optgroup key={group.category} label={group.category === 'Other' ? 'Other' : group.category + ' Reasons'}>
                {group.options.map(option => <option key={option}>{option}</option>)}
              </optgroup>)}
            </select>
          </div> : mid || completion ? <>
            <fieldset className="cx-question" disabled={busy}>
              <legend>{mid ? 'How are we doing so far?' : 'Overall satisfaction'} <span>*</span></legend>
              <div className="cx-satisfaction">{[5, 4, 3, 2, 1].map(value =>
                <label key={value} className={answers.overallRating === value ? 'selected' : ''}>
                  <input name="overallRating" type="radio" required value={value} checked={answers.overallRating === value} onChange={() => update({ overallRating: value })} />
                  {SATISFACTION[value - 1]}
                </label>)}</div>
            </fieldset>
            {completion && (['wouldInstructAgain', 'wouldRecommend'] as const).map(key =>
              <fieldset key={key} className="cx-question" disabled={busy}>
                <legend>{key === 'wouldInstructAgain' ? 'Would you instruct us again?' : 'Would you recommend us?'} <span>*</span></legend>
                <div className="cx-choices cx-three">{([true, 'Maybe', false] as const).map(value =>
                  <label key={String(value)} className={answers[key] === value ? 'selected' : ''}>
                    <input type="radio" required name={key} checked={answers[key] === value} onChange={() => update({ [key]: value })} />
                    <span>{answerLabel(value)}</span>
                  </label>)}</div>
              </fieldset>)}
          </> : lost ? <><div className="cx-field"><label htmlFor="cx-reason">What is the primary reason you did not proceed with us? <span>*</span></label><select id="cx-reason" value={answers.primaryReasonCategory || ''} required disabled={busy} onChange={event => update({ primaryReasonCategory: event.target.value, primaryReasonDetail: '' })}><option value="">Select a reason category</option>{FEEDBACK_REASONS.map(group => <option key={group.category}>{group.category}</option>)}</select></div><div className="cx-field"><label htmlFor="cx-reason-detail">Which best describes your decision? <span>*</span></label><select id="cx-reason-detail" required value={answers.primaryReasonDetail || ''} disabled={busy || !answers.primaryReasonCategory} onChange={event => update({ primaryReasonDetail: event.target.value })}><option value="">Select the closest reason</option>{FEEDBACK_REASONS.find(group => group.category === answers.primaryReasonCategory)?.options.map(option => <option key={option}>{option}</option>)}</select></div></> : <>
            <fieldset className="cx-question" disabled={busy}><legend>{FEEDBACK_QUESTIONS[0].label} <span>*</span></legend><div className="cx-ratings">{[1, 2, 3, 4, 5].map(rating => <label key={rating} className={answers.overallRating === rating ? 'selected' : ''}><input type="radio" name="overallRating" required value={rating} checked={answers.overallRating === rating} onChange={() => update({ overallRating: rating })} /><Star size={24} fill={answers.overallRating === rating ? 'currentColor' : 'none'} /><strong>{rating}</strong><small>{['Poor', 'Fair', 'Good', 'Very good', 'Excellent'][rating - 1]}</small></label>)}</div></fieldset>
            {(['wouldRecommend', 'wouldInstructAgain'] as const).map((key, index) => <fieldset key={key} className="cx-question" disabled={busy}><legend>{FEEDBACK_QUESTIONS[index + 1].label} <span>*</span></legend><div className="cx-choices">{[true, false].map(value => <label key={String(value)} className={answers[key] === value ? 'selected' : ''}><input required type="radio" name={key} checked={answers[key] === value} onChange={() => update({ [key]: value })} /><span>{value ? 'Yes' : 'No'}</span>{answers[key] === value && <Check size={16} />}</label>)}</div></fieldset>)}
          </>}
          <div className="cx-field"><label htmlFor="cx-comments">{mid || completion ? 'Comments' : FEEDBACK_QUESTIONS[3].label} <small>Optional</small></label><textarea id="cx-comments" rows={4} maxLength={5000} disabled={busy} value={answers.comments || ''} onChange={event => update({ comments: event.target.value })} /></div>
          <div className="cx-public-notice"><LockKeyhole size={17} /><p>{form.notice}</p></div><label className="cx-check"><input type="checkbox" required checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} /><span>I have read the feedback notice.</span></label>
          {error && <div className="cx-error" role="alert" tabIndex={-1} ref={errorRef}>{error}</div>}
          {draftError && <div className="cx-warning" role="status">{draftError} <button type="button" onClick={() => void saveDraft()}>Retry saving</button></div>}
          <footer className="cx-public-submit"><span role="status">{savedAt && !draftError && !dirty.current ? <><Check size={14} />Progress saved</> : null}</span><button type="submit" className="cx-button" disabled={busy} aria-busy={busy}>{busy ? <Loader2 size={16} className="cx-spin" /> : <MessageSquare size={16} />}{busy ? 'Submitting…' : 'Submit feedback'}{!busy && <ChevronRight size={16} />}</button></footer>
        </form>}
      </section>
    </div><footer className="cx-public-footer">© {new Date().getFullYear()} Colin & Colin Legal Solutions</footer>
  </main>;
}
