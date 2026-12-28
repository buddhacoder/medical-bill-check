import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronDown, FileCheck2, Info, LockKeyhole, Share2 } from 'lucide-react';
import { DISCLAIMER } from '../shared/types';
import { SITE_NAME, SITE_URL } from './site-config';

/* Existing forest-and-paper world, extended with a legible fictional invoice.
   The visitor sees the input, the kind of finding, and the question it produces.
   All demonstration data is fictional. Form and report remain the primary task. */
export function SiteHeader({ home = false }: { home?: boolean }) {
  return <header className="site-header">
    <a className="wordmark" href={home ? '#' : '/'} aria-label="Medical Bill Checker home"><FileCheck2 size={29} strokeWidth={1.6} /><span>Medical Bill Checker</span></a>
    <nav className="site-nav" aria-label="Main navigation">{[['/how-it-works/', 'How it works'], ['/guides/', 'Bill guides'], ['/privacy/', 'Privacy']].map(([href, label]) => <a key={href} href={href} target={home ? '_blank' : undefined} rel={home ? 'noopener noreferrer' : undefined}>{label}{home && <span className="sr-only"> (opens in a new tab)</span>}</a>)}{!home && <a className="nav-check" href="/#checker">Check a bill<ArrowRight size={15} /></a>}</nav>
  </header>;
}

export function ShareSite() {
  const [state, setState] = useState<'idle' | 'copied' | 'fallback'>('idle');
  async function share() {
    // Deliberately never read location.href, inputs, report state or page selections.
    const payload = { title: SITE_NAME, text: 'Check an itemized medical bill for possible errors and prepare questions for your billing office.', url: `${SITE_URL}/` };
    if (typeof navigator.share === 'function') {
      try { await navigator.share(payload); return; }
      catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(`${SITE_URL}/`); setState('copied'); }
    catch { setState('fallback'); }
  }
  return <div className="site-share"><button type="button" className="text-button" onClick={() => void share()}><Share2 size={16} />Share this checker</button><span role="status">{state === 'copied' ? 'Website link copied. No bill details included.' : ''}</span>{state === 'fallback' && <p>Select and copy the website link: <a href={`${SITE_URL}/`}>{SITE_URL}/</a></p>}</div>;
}

export function SiteFooter({ home = false }: { home?: boolean }) {
  const disclaimer = useRef<HTMLElement>(null);
  useEffect(() => {
    const footer = disclaimer.current;
    if (!footer) return;
    const reserve = () => document.body.style.setProperty('--disclaimer-height', `${footer.getBoundingClientRect().height + 18}px`);
    reserve();
    const observer = new ResizeObserver(reserve); observer.observe(footer);
    return () => { observer.disconnect(); document.body.style.removeProperty('--disclaimer-height'); };
  }, []);
  return <>
    <footer className="site-footer"><div><strong>Medical Bill Checker</strong><p>Free tools and practical explanations for reviewing U.S. medical bills.</p><p className="independence-note">An independent tool. Not an insurer, billing office, or government service.</p></div><div className="footer-links">{[['/about/', 'About Medical Bill Checker'], ['/how-it-works/', 'How the checker works'], ['/privacy/', 'Privacy & data handling'], ['/guides/', 'Medical bill guides'], ['/developers/', 'Developers & AI assistants']].map(([href, label]) => <a key={href} href={href} target={home ? '_blank' : undefined} rel={home ? 'noopener noreferrer' : undefined}>{label}{home && <span className="sr-only"> (opens in a new tab)</span>}</a>)}<ShareSite /></div></footer>
    <aside className="disclaimer" aria-label="Important limitation" ref={disclaimer}><Info size={17} aria-hidden="true" /><p>{DISCLAIMER}</p></aside>
  </>;
}

export function HomeIntro({ onExample }: { onExample: () => void }) {
  return <section className="home-intro" aria-labelledby="home-title">
    <div className="hero-copy"><h1 id="home-title">Check your medical bill for <span>possible errors.</span></h1><p><span className="desktop-intro">Take a photo, upload a file or paste your itemized charges. Get flagged charges, an estimate of amounts to investigate, and questions to ask your billing office.</span><span className="compact-intro">Photograph, upload or paste your bill. Find possible errors and get questions for your billing office.</span></p>
      <div className="hero-actions"><a className="primary-button" href="#checker">Check a bill for free<ArrowRight size={18} /></a><button type="button" className="text-button" onClick={onExample}>Try an example bill<ArrowRight size={16} /></button></div>
      <p className="hero-scope"><span><Check size={16} />No account required</span><span>Insurance EOB optional</span></p>
    </div>
    <figure className="bill-preview"><figcaption><FileCheck2 size={20} /><span className="desktop-intro">A fictional bill, explained</span><button className="preview-example" type="button" onClick={onExample}>Try this fictional bill<ArrowRight size={15} /></button></figcaption><div className="preview-paper">
      <div className="preview-title"><strong>Office visit</strong><span>August 14, 2026</span></div>
      <div className="preview-row"><span>99213 · Office visit</span><strong>$180.00</strong></div><div className="preview-row flagged-row"><span>99213 · Office visit</span><strong>$180.00</strong></div>
      <div className="preview-finding"><span className="preview-marker"><Info size={15} />Possible repeated charge</span><p>The same service appears twice on the same date.</p></div>
      <div className="preview-question"><strong>A question you can ask</strong><p>“Were these two separate visits, or was one charge added twice?”</p></div>
    </div><p className="preview-caption"><span className="desktop-intro">Example only. Repeated charges can be valid; ask the billing office to confirm.</span><span className="compact-intro">Repeated charges can be valid. Ask to confirm.</span></p></figure>
  </section>;
}

const FAQS = [
  ['Is this medical bill checker free?', 'Yes. You can check a bill and copy the review questions without an account or payment.'],
  ['What is an itemized medical bill?', 'An itemized bill lists each service and its charge, usually with a date and billing code. A statement showing only a balance due is not enough for these checks. Ask your billing office for an itemized bill.'],
  ['Do I need an Explanation of Benefits (EOB)?', 'No. You can check repeated charges, quantities, selected code bundles and arithmetic without an EOB. A matching EOB adds a comparison with the insurer’s allowed amount. That difference may be an insurance adjustment, not money you owe.'],
  ['Can I upload a photo or scanned PDF?', 'Yes. Take a photo on a supported phone, or choose a JPEG, PNG, WebP, PDF, TXT or CSV file. Photos and scans are read on your device for printed English text. You can correct the extracted text and must confirm it before adding it to your bill. Images can be up to 15 MB; documents up to 5 MB. PDFs can contain up to 20 pages, including up to 5 scanned pages. Each bill or EOB is limited to 20,000 characters; a bill review supports up to 40 service lines.'],
  ['How do I get a readable photo?', 'Place one page flat in good light, keep the whole page in focus and avoid glare. Check dates, codes, decimal points, amounts and totals in the editable text before accepting it. Add the next page of the same bill separately. Blurry images, handwriting and complex tables can be misread; a clearer photo or pasted text may work better.'],
  ['Does the estimate tell me what I should pay?', 'No. It is an amount to investigate, not a corrected balance or guaranteed savings. Some findings cannot be priced. Even a $0 estimate does not confirm that your bill is correct. Ask the billing office to confirm adjustments, payments and your remaining balance.'],
  ['Where does my bill information go?', 'Photos and files are read on your device and are not uploaded. Review and edit the extracted text, then confirm it to add it to the form. Selecting Check my bill, or explicitly approving a compatible browser assistant’s request on the page, sends the form’s bill and optional EOB text to this app’s server for processing in memory. The app does not save bills or reports. Optional AI, when available, requires a separate opt-in. Hosting and AI providers have their own data-handling policies.'],
];

export function GuideLinks({ home = false }: { home?: boolean }) {
  return <div className="guide-links">{[['/guides/read-medical-bill/', 'Read an itemized medical bill', 'Find the charges and details worth comparing.'], ['/guides/compare-bill-and-eob/', 'Compare a bill with your EOB', 'Separate billed charges, allowed amounts and patient responsibility.'], ['/guides/question-duplicate-charge/', 'Ask about a duplicate-looking charge', 'Check the dates and prepare a specific question.']].map(([href, heading, description]) => <a key={href} href={href} target={home ? '_blank' : undefined} rel={home ? 'noopener noreferrer' : undefined}><span>{heading}{home && <span className="sr-only"> (opens in a new tab)</span>}<small>{description}</small></span><ArrowRight size={20} /></a>)}</div>;
}

export function HomeEducation() {
  return <div className="home-education">
    <section className="how-section" aria-labelledby="how-title"><div><h2 id="how-title">From a list of charges<br />to a better billing question.</h2><p>You review the findings. Your billing office confirms whether a charge needs correcting.</p><a className="inline-link" href="/how-it-works/" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">See the checks and their limits<ArrowRight size={16} /></a></div><ol className="how-steps"><li><h3>Add and check the text</h3><p>Take a photo, upload or paste your bill. Correct any misread numbers before checking. Add the matching EOB if you have it.</p></li><li><h3>Review possible problems</h3><p>Compare the flagged lines with your documents. Check any missing or misread details before using the estimate.</p></li><li><h3>Ask specific questions</h3><p>Copy the suggested questions for a call or message to the billing office. Request a corrected bill if an error is confirmed.</p></li></ol></section>
    <section className="faq-section" aria-labelledby="faq-title"><div><h2 id="faq-title">Before you check a bill</h2><p>What to bring, what the results mean, and how your information is handled.</p></div><div className="faq-list">{FAQS.map(([question, answer]) => <details key={question}><summary>{question}<ChevronDown size={18} /></summary><p>{answer}</p></details>)}<a className="inline-link" href="/privacy/" target="_blank" rel="noopener noreferrer" title="Opens in a new tab"><LockKeyhole size={15} />Read the privacy details</a></div></section>
    <section id="guides" className="home-guides" aria-labelledby="guides-title"><div className="education-heading"><h2 id="guides-title">Help with the bill in front of you</h2><a href="/guides/" target="_blank" rel="noopener noreferrer" title="Opens in a new tab">All bill guides<ArrowRight size={16} /></a></div><GuideLinks home /></section>
  </div>;
}
