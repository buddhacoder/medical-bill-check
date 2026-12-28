import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { analyzeBill } from './analysis.js';
import { getProvider } from './providers.js';
import { MAX_LINE_ITEMS, MAX_TEXT_LENGTH } from './parser.js';
import type { AnalyzeRequest, AnalysisReport, AppConfig } from '../shared/types.js';
import { mountPublicMarkdown, mountPublicMcp } from './public-agent.js';

const requestSchema = z.object({
  bill_text: z.string().trim().min(5).max(20_000),
  eob_text: z.string().max(20_000).optional(),
  use_ai: z.boolean().optional().default(false),
  consent: z.boolean().optional().default(false),
}).strict();

export function getConfig(): AppConfig {
  const provider = getProvider();
  return { provider, ai_available: provider !== 'local', extraction_provider: process.env.OPENAI_API_KEY?.trim() ? 'openai' : 'local', max_text_length: MAX_TEXT_LENGTH, max_line_items: MAX_LINE_ITEMS };
}

interface AppOptions {
  analyze?: (request: AnalyzeRequest) => Promise<AnalysisReport>;
  config?: () => AppConfig;
  clientDirectory?: string;
  serveClient?: boolean;
  maxConcurrent?: number;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  const analyze = options.analyze ?? analyzeBill;
  const config = options.config ?? getConfig;
  let activeAnalyses = 0;
  const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? (process.env.VERCEL === '1' ? 1 : 0));
  if (Number.isInteger(proxyHops) && proxyHops > 0 && proxyHops <= 5) app.set('trust proxy', proxyHops);
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'", "'wasm-unsafe-eval'"], styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"],
      upgradeInsecureRequests: process.env.APP_ORIGIN?.startsWith('https://') ? [] : null,
    } },
    strictTransportSecurity: process.env.APP_ORIGIN?.startsWith('https://') ? undefined : false,
    referrerPolicy: { policy: 'no-referrer' },
  }));
  const clientDirectory = options.clientDirectory ?? path.resolve('dist/client');
  app.use('/api', (_req, res, next) => {
    res.set({ 'X-BillCheck-API-Version': '1', 'Cache-Control': 'no-store, private', 'Pragma': 'no-cache', 'X-Robots-Tag': 'noindex, nofollow', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' });
    next();
  });
  mountPublicMcp(app);
  mountPublicMarkdown(app);
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  // Supported aliases share the same handlers, counters and concurrency pool.
  // Register each limiter once so switching route versions cannot reset a quota.
  const configRoutes = ['/api/v1/config', '/api/config'];
  const analyzeRoutes = ['/api/v1/analyze', '/api/analyze'];
  app.use(configRoutes, rateLimit({
    windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many configuration requests. Please wait a minute before trying again.' },
  }));
  app.get(configRoutes, (_req, res) => res.json(config()));
  app.use(analyzeRoutes, rateLimit({
    windowMs: 10 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: 'Too many checks. Please wait a few minutes before trying again.' },
  }));
  app.post(analyzeRoutes, (req, res, next) => {
    if (!req.is('application/json')) { res.status(415).json({ error: 'Send bill text as JSON.' }); return; }
    const origin = req.get('origin');
    if (origin) {
      const allowed = process.env.APP_ORIGIN?.replace(/\/$/, '');
      let originAllowed = false;
      try {
        const parsed = new URL(origin);
        const expectedOrigin = `${req.protocol}://${req.get('host')}`;
        originAllowed = allowed ? origin === allowed : origin === expectedOrigin;
        // Vite's development origin is distinct from the API's loopback port.
        if (process.env.NODE_ENV !== 'production' && ['http://127.0.0.1:5173', 'http://localhost:5173'].includes(parsed.origin)) originAllowed = true;
      } catch { /* An invalid Origin is refused without echoing it. */ }
      if (!originAllowed) { res.status(403).json({ error: 'Open Medical Bill Checker directly to check this bill.' }); return; }
    }
    next();
  }, express.json({ limit: '128kb' }), async (req, res) => {
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Add bill text between 5 and 20,000 characters. EOB text must also be under 20,000 characters.' }); return; }
    if (parsed.data.use_ai && !parsed.data.consent) { res.status(400).json({ error: 'Please confirm AI processing before sending your bill to the configured providers.' }); return; }
    if (parsed.data.use_ai && !config().ai_available) { res.status(503).json({ error: 'AI is not configured. Turn off AI processing to use basic checks.' }); return; }
    if (activeAnalyses >= (options.maxConcurrent ?? 3)) { res.status(503).json({ error: 'Medical Bill Checker is busy. Please try again shortly.' }); return; }
    activeAnalyses++;
    try {
      const report = await analyze(parsed.data);
      if (!res.destroyed) res.json(report);
    } catch (error: unknown) {
      // Only known local validation messages may be returned; never expose upstream content.
      const known = error instanceof Error && error.name === 'BillInputError';
      const message = known ? error.message : 'This bill could not be checked. Check the text and try basic checks, or try AI again later.';
      if (!res.destroyed) res.status(known ? 422 : 502).json({ error: message });
    } finally { activeAnalyses--; }
  });
  app.use('/api', (_req, res) => res.status(404).json({ error: 'This API route does not exist.' }));

  if (options.serveClient !== false && existsSync(path.join(clientDirectory, 'index.html'))) {
    app.use('/.well-known', express.static(path.join(clientDirectory, '.well-known'), {
      etag: false, setHeaders: (res, filename) => {
        res.setHeader('Cache-Control', 'no-cache');
        if (filename.endsWith('/api-catalog')) res.setHeader('Content-Type', 'application/linkset+json; charset=utf-8');
        if (filename.endsWith('/mcp')) res.setHeader('Content-Type', 'application/mcp-server-card+json; charset=utf-8');
        if (filename.endsWith('/ai-catalog.json')) res.setHeader('Content-Type', 'application/ai-catalog+json; charset=utf-8');
      },
    }));
    app.use(express.static(clientDirectory, { etag: false, setHeaders: (res, filename) => {
      res.setHeader('Cache-Control', 'no-cache');
      if (filename.endsWith('/.well-known/api-catalog')) res.setHeader('Content-Type', 'application/linkset+json; charset=utf-8');
    } }));
    app.get('/{*splat}', (_req, res) => {
      res.status(404).set('X-Robots-Tag', 'noindex, nofollow');
      const notFound = path.join(clientDirectory, '404.html');
      if (existsSync(notFound)) res.sendFile(notFound);
      else res.type('text').send('Page not found.');
    });
  }
  const handleError: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const kind = typeof error === 'object' && error !== null && 'type' in error ? error.type : '';
    res.status(kind === 'entity.too.large' ? 413 : 400).json({ error: kind === 'entity.too.large' ? 'This bill is too large. Paste up to 20,000 characters from one itemized bill.' : 'The request could not be read. Please try again.' });
  };
  app.use(handleError);
  return app;
}
