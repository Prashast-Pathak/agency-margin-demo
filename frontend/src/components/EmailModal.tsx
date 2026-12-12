import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Send, X } from 'lucide-react';
import { approveAndSendEmail, buildEmailDraftForClient, postClientAction } from '../api';
import type { BriefEmailDraft, ClientRecord } from '../types';

interface Props {
  client: ClientRecord | null;
  briefId?: number;
  briefEmail?: BriefEmailDraft | null;
  periodMonth: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, isErr?: boolean) => void;
}

export function EmailModal({
  client,
  briefId,
  briefEmail,
  periodMonth,
  onClose,
  onRefresh,
  onToast,
}: Props) {
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [originalBody, setOriginalBody] = useState('');
  const [showDiff, setShowDiff] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!client) return;
    const draft = buildEmailDraftForClient(client, briefEmail);
    setTo(draft.to);
    setSubject(draft.subject);
    setBody(draft.body);
    setOriginalBody(draft.body);
    setShowDiff(false);
    setCopied(false);
  }, [client, briefEmail]);

  if (!client) return null;

  const isEdited = body !== originalBody;
  const mailtoHref = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(`To: ${to}\nSubject: ${subject}\n\n${body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast('Clipboard copy failed', true);
    }
  };

  const handleApproveAndLog = async () => {
    setSending(true);
    try {
      await approveAndSendEmail({
        brief_id: briefId,
        client_id: client.id,
        to,
        subject,
        body,
      }).catch(() => null);
      await postClientAction(
        client.id,
        { action: 'email_sent', reason: `Sent scope alignment email: ${subject}` },
        periodMonth,
      );
      await onRefresh();
      onToast(`Logged scope email for ${client.name}`);
      onClose();
    } catch (err) {
      onToast((err as Error).message, true);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Draft client email">
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em' }}>
              Scope Alignment Email — {client.name}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              Review, edit, copy, or open in Mail and record in client triage history
            </div>
          </div>
          <button type="button" className="close-x" onClick={onClose} aria-label="Close modal">
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div className="compose-sheet">
            <div className="compose-row">
              <label htmlFor="email-to-input" className="compose-label">To</label>
              <input
                id="email-to-input"
                className="compose-input"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <div className="compose-row">
              <label htmlFor="email-subject-input" className="compose-label">Subject</label>
              <input
                id="email-subject-input"
                className="compose-input"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
              />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <label htmlFor="email-body-input" className="field-label" style={{ marginBottom: 0 }}>
                Message Body
              </label>
              <div className="main-tab-bar" role="tablist" aria-label="Draft mode" style={{ marginBottom: 0 }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!showDiff}
                  className={`main-tab-btn ${!showDiff ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => setShowDiff(false)}
                >
                  Edit Draft
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showDiff}
                  className={`main-tab-btn ${showDiff ? 'active' : ''}`}
                  style={{ padding: '4px 10px', fontSize: 12 }}
                  onClick={() => setShowDiff(true)}
                >
                  Compare {isEdited ? '(edited)' : ''}
                </button>
              </div>
            </div>
            {showDiff ? (
              <div className="section-box" style={{ fontSize: 12.5, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                {!isEdited ? (
                  <span style={{ color: 'var(--text-muted)' }}>No edits made to the generated draft yet.</span>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="diff-pane removed">
                      <div className="diff-pane-tag">Original</div>
                      {originalBody}
                    </div>
                    <div className="diff-pane added">
                      <div className="diff-pane-tag">Updated Draft</div>
                      {body}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <textarea
                id="email-body-input"
                className="field-input"
                rows={9}
                style={{ lineHeight: 1.55 }}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
            )}
          </div>
        </div>

        <div className="modal-foot" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="pill-btn sm" onClick={handleCopy}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a
              href={mailtoHref}
              className="pill-btn sm"
              style={{ textDecoration: 'none' }}
            >
              <ExternalLink size={13} />
              Open in Mail
            </a>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="pill-btn sm" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="pill-btn primary sm"
              disabled={sending}
              onClick={handleApproveAndLog}
            >
              <Send size={13} />
              {sending ? 'Logging…' : 'Approve & Log Sent'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
