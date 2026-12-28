import { useEffect, useRef } from 'react';
import { LockKeyhole } from 'lucide-react';
import type { AgentReviewPhase } from './webmcp';
import './agent-review.css';

export function AgentReview({ phase, useAI, onApprove, onCancel }: { phase: Exclude<AgentReviewPhase, null>; useAI: boolean; onApprove: () => void; onCancel: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: 'center', behavior: 'instant' }); }, [phase]);
  return <section className="agent-review" aria-labelledby="agent-review-heading">
    <div className="agent-review-heading"><LockKeyhole size={20} /><h3 ref={heading} tabIndex={-1} id="agent-review-heading">{phase === 'approval' ? 'Share a review with your assistant?' : phase === 'ready' ? 'Summary ready for your assistant' : 'Checking for your assistant'}</h3></div>
    {phase === 'ready' ? <p role="status">Your summary is ready for your assistant to retrieve once. It has not been shared yet. Return to your assistant to continue, or cancel sharing below.</p> : <p>Your browser assistant requested a check of the bill and EOB currently on this page. Approval sends the entered text to this app’s server and allows that assistant to retrieve a short result once.</p>}
    <p>The shared result includes dollar amounts, error categories, line numbers, confidence and general billing-office questions. It leaves out the document text, your name, service descriptions, billing codes and dates.</p>
    <p>{useAI ? 'You enabled optional AI-assisted checks above; that choice also applies to this check. ' : 'This check uses the built-in checks; optional AI remains off. '}Your assistant’s provider may retain the shared result under its own policies. Only approve a request you expected.</p>
    <p>You can cancel until the assistant retrieves the result. Editing or clearing the bill also cancels sharing. This permission expires five minutes after the request.</p>
    <div className="agent-review-actions">{phase === 'approval' ? <><button type="button" className="secondary-button" onClick={onCancel}>Don’t share</button><button type="button" className="primary-button" onClick={onApprove}>Check and allow sharing</button></> : <>{phase === 'checking' && <p role="status">Waiting for the check. Nothing has been shared with your assistant yet.</p>}<button type="button" className="secondary-button" onClick={onCancel}>Cancel sharing</button></>}</div>
  </section>;
}
