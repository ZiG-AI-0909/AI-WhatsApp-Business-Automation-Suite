// ─── Environment ────────────────────────────────────────────────────────────
// The ONE dotenv load point for the whole backend process: backend/.env,
// colocated with package.json. Every module required below sees the env
// vars in process.env — individual modules must NOT call dotenv themselves.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const path = require('path');

const sessionManager = require('./whatsapp/sessionManager');
const messageQueue = require('./campaigns/messageQueue');
const schedulerService = require('./campaigns/schedulerService');
const { requireAuth } = require('./middleware/auth');
// Team & access: each route group needs its area (security/teamAccess.js).
const { requireModule, onlyFor } = require('./security/teamAccess');
const allowSettingsRead = (req, res, next) => (req.method === 'GET' ? next() : requireModule('settings')(req, res, next));
const { attachRealtimeAuth, isAllowedOrigin } = require('./realtime');
const { assertEncryptionKey } = require('./utils/encryption');
const { startCampaignReliabilityMigrationGuard } = require('./database/campaignReliabilityMigrationGuard');
const { startQuotationMigrationGuard } = require('./database/quotationMigrationGuard');
const { startCampaignDeliveryMigrationGuard } = require('./database/campaignDeliveryMigrationGuard');
const { ensureCampaignMediaBucket } = require('./campaigns/campaignMediaStorage');

const app = express();
const server = http.createServer(app);
const PORT = Number(process.env.PORT || 3000);
const FRONTEND_DIST = path.join(__dirname, '..', '..', 'frontend', 'dist');
server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use. Stop the existing backend before starting another one.`);
        process.exit(1);
    }
    console.error('Server error:', error);
    process.exit(1);
});

const io = new Server(server, {
    cors: {
        origin: (origin, callback) => {
            if (isAllowedOrigin(origin)) return callback(null, true);
            callback(null, false);
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    },
});

app.set('io', io);
// Render (and most hosts) put one reverse proxy in front of the app. Without
// this, req.ip is the proxy's address and every visitor shares ONE
// IP-keyed rate-limit bucket (public KYC form, webhook). Trust exactly the
// configured number of hops — never `true`, which lets clients spoof
// X-Forwarded-For. Set TRUST_PROXY_HOPS=0 when running with no proxy.
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS ?? 1));
app.use(cors({
    origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) return callback(null, true);
        return callback(null, false);
    },
    credentials: true,
}));
app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !isAllowedOrigin(origin)) return res.status(403).json({ error: 'Origin not allowed' });
    next();
});
app.use(express.json({
    limit: '10mb',
    verify: (req, _res, buf) => { req.rawBody = buf; }, // raw bytes for webhook HMAC
}));
app.use(express.urlencoded({ extended: true }));

// ─── HTTP caching policy ─────────────────────────────────────────────────────
// Express's default ETag header makes browsers revalidate every GET with
// If-None-Match; identical API responses then come back as a body-less 304.
// apiFetch() treats any non-2xx as an error (response.json() → {}), so a 304
// surfaced to the UI as "Request failed (304) / trouble connecting" even
// though nothing was wrong. Everything under /api is user-scoped, mutable
// data that must never be cached by shared caches either, so: no ETag on API
// responses, and Cache-Control: no-store so no intermediary serves a stale
// copy. The static frontend bundle keeps default ETag caching — it is
// content-hashed by Vite and safe to revalidate.
app.set('etag', false);
app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

// Keep the RAW request body for the Meta webhook: X-Hub-Signature-256 is
// an HMAC over the exact bytes Meta sent, so signature verification uses
// req.rawBody (captured by body-parser's verify callback), never the
// re-serialized parsed body.

app.use((req, _res, next) => {
    console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl}`);
    next();
});

// Public health endpoints — no auth, no rate limit, no database query. Used by
// Render's health check and an external keep-alive Cron Job. GET /health is
// the lightweight keep-alive endpoint; GET /api/health is kept for existing
// callers and the cache-header smoke test (status: 'ok').
function healthResponse(shape) {
    return (req, res) => {
        const startedAt = process.hrtime.bigint();
        try {
            const uptime = Math.floor(process.uptime());
            const timestamp = new Date().toISOString();
            const service = process.env.SERVICE_NAME || 'Sudarshan Portal';
            const payload = shape === 'healthy'
                ? { status: 'healthy', service, uptime, timestamp }
                : {
                    status: 'ok',
                    service,
                    uptime,
                    timestamp,
                    whatsapp: { mode: 'per-user', note: 'WhatsApp connection status is scoped per user. Use GET /api/whatsapp/status with an auth token.' },
                };
            res.set('Cache-Control', 'no-store');
            res.status(200).json(payload);
            const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
            console.log(`${new Date().toISOString()} [health] ${req.method} ${req.originalUrl} 200 ${elapsedMs.toFixed(1)}ms uptime=${uptime}s`);
        } catch (error) {
            console.error(`${new Date().toISOString()} [health] ${req.method} ${req.originalUrl} failed: ${error.message}`);
            if (!res.headersSent) {
                res.status(503).json({ status: 'unhealthy', service: process.env.SERVICE_NAME || 'Sudarshan Portal', timestamp: new Date().toISOString() });
            }
        }
    };
}
app.get('/health', healthResponse('healthy'));
app.get('/api/health', healthResponse('ok'));

app.use('/api/auth', require('./routes/auth'));
// Public vendor KYC form: unauthenticated, IP rate-limited in the router.
// Must stay above every app.use('/api', requireAuth, …) catch-all mount.
app.use('/api/public/kyc', require('./routes/kycPublic'));
app.use('/api/public/technician', require('./routes/technicianPublic'));
const customerPipeOrders = require('./routes/customerPipeOrdersPublic');
app.use('/api/public/customer-pipe-orders', customerPipeOrders);
app.use('/api/public/employee-registration', require('./routes/employeePublic'));
// Staff & Member Login + staff dashboard: own Staff ID + PIN sessions, not Supabase Auth.
app.use('/api/staff-portal', require('./routes/staffPortal'));
app.use('/api/public/email', require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/emailCampaigns').publicRouter);
// Storage: external cron trigger (no session; shared secret).
// Other /api/storage routes fall through to the mount below.
app.use('/api/storage', require('./routes/storage').publicRouter);
app.use('/api/workspaces', requireAuth, require('./routes/workspaces'));
// Team & access: GET /me for everyone signed in; the rest super admins only.
app.use('/api/team', requireAuth, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/team'));
app.use('/api/whatsapp', requireAuth, requireModule('whatsapp'), require('./routes/whatsapp'));
app.use('/api/webhooks/whatsapp', require('./middleware/rateLimiterMiddleware').webhookLimiter, require('./routes/whatsappWebhook'));
app.use('/api/contacts', requireAuth, requireModule('whatsapp'), require('./routes/contacts'));
app.use('/api/conversations', requireAuth, requireModule('whatsapp'), require('./middleware/rateLimiterMiddleware').sendLimiter, require('./routes/conversations'));
app.use('/api/campaigns', requireAuth, requireModule('whatsapp'), require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/campaigns'));
// Bulk email campaigns (own tables; never touches the WhatsApp queue).
app.use('/api/email-campaigns', requireAuth, requireModule('whatsapp'), require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/emailCampaigns'));
app.use('/api/templates', requireAuth, requireModule('whatsapp'), require('./routes/templates'));
app.use('/api/knowledge', requireAuth, requireModule('whatsapp'), require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/knowledge'));
app.use('/api/analytics', requireAuth, requireModule('whatsapp'), require('./routes/analytics'));
app.use('/api/settings', requireAuth, allowSettingsRead, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/settings'));
app.use('/api/schedules', requireAuth, requireModule('whatsapp'), require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/schedules'));
app.use('/api/image-extractor', requireAuth, requireModule('documents'), require('./middleware/rateLimiterMiddleware').aiExtractLimiter, require('./routes/imageExtractor'));
app.use('/api/ask-ai', requireAuth, requireModule('ask_ai'), require('./middleware/rateLimiterMiddleware').aiQueryLimiter, require('./routes/askAi'));
// Quotations: /api/boq/:id/quotation and /api/quotations/*. Registered before
// the BOQ router so POST /api/boq/:id/quotation is not taken by boq's '/:id'.
// Mounted on /api itself, so its area check only covers its own paths.
app.use('/api', requireAuth, onlyFor(/^\/(quotations(\/|$)|boq\/[^/]+\/quotation$)/, requireModule('documents')), require('./routes/quotations'));
app.use('/api/boq', requireAuth, requireModule('documents'), require('./routes/boq').router);
// Copilot briefs appear in the Inbox and Contacts as well as in Ask AI.
app.use('/api/copilot', requireAuth, requireModule('ask_ai', 'whatsapp'), require('./middleware/rateLimiterMiddleware').aiQueryLimiter, require('./routes/copilot'));
// Proforma Invoice Maker: any signed-in user; no mutation limiter (like
// quotations) because the form previews on every edit (see routes/proforma.js).
app.use('/api/proforma', requireAuth, requireModule('proforma'), require('./routes/proforma'));
// Vendor KYC review/export, technician registrations and storage check
// their own area inside the router (vendor_kyc / technicians / storage).
// Vendor KYC review/export: see routes/kyc.js.
app.use('/api/kyc', requireAuth, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/kyc'));
// Mechanic / technician registrations: same KYC reviewers.
app.use('/api/technicians', requireAuth, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/technicians'));
// Storage monitoring / alerts / download + clean up (see routes/storage.js).
app.use('/api/storage', requireAuth, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/storage').router);
app.use('/api/stock', requireAuth, requireModule('stock'), require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/stock'));
app.use('/api/customer-pipe-orders', requireAuth, customerPipeOrders.staffRouter);
// Factory ERP is deployed dark. Its independent role and department checks
// live in the factory router; it does not use stock/team workspace ownership.
// HR attendance ingestion is machine-to-machine: no portal session, a
// per-source API key instead. Must be registered before the authenticated
// factory mounts so the key check runs first.
app.use('/api/factory/ingest', (req, res, next) => {
    if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
    next();
}, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/factoryPunchIngest'));
app.use('/api/factory', requireAuth, (req, res, next) => {
    if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
    next();
}, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/factory'));
app.use('/api/factory/attendance', requireAuth, (req, res, next) => {
  if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
  next();
}, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/factoryAttendance'));
app.use('/api/factory/allocations', requireAuth, (req, res, next) => {
  if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
  next();
}, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/factoryAllocations'));
app.use('/api/factory/reports', requireAuth, (req, res, next) => {
  if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
  next();
}, require('./middleware/rateLimiterMiddleware').mutationLimiter, require('./routes/factoryReports'));
app.use('/api/factory/production', requireAuth, (req, res, next) => {
  if (process.env.FACTORY_MODULE_ENABLED !== 'true') return res.status(404).json({ error: 'Factory ERP is not enabled.', code: 'FACTORY_MODULE_DISABLED' });
  next();
}, require('./middleware/rateLimiterMiddleware').aiExtractLimiter, require('./routes/factoryProduction'));

app.use('/api', requireAuth, (req, res) => {
    res.status(404).json({ error: 'Route not found' });
});

if (require('fs').existsSync(FRONTEND_DIST)) {
    app.use(express.static(FRONTEND_DIST));
    app.get('*', (_req, res) => {
        res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
    });
} else {
    app.get('/', (_req, res) => {
        res.json({
            app: 'Sudarshan Pipes AI Assistant',
            message: 'Frontend build not generated yet. Run the Vite app separately or build the frontend.',
        });
    });
}

// SECURITY: per-user rooms with JWT verification. A socket without a
// valid Supabase JWT never joins a room and never receives events.
attachRealtimeAuth(io);

messageQueue.setIO(io);
require('./campaigns/deliveryTracker').setIO(io);
require('./whatsapp/sessionManager').setIO(io);

const STARTUP_CHECK_TIMEOUT_MS = Number(process.env.STARTUP_CHECK_TIMEOUT_MS || 15000);

function withStartupTimeout(label, promise, timeoutMs = STARTUP_CHECK_TIMEOUT_MS) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

async function runStartupChecks() {
    const { isAvailable } = require('./database/supabaseClient');
    const dbState = () => (isAvailable() ? 'configured' : 'not configured');
    const checksStartedAt = Date.now();
    console.log(`${new Date().toISOString()} [startup] database checks started (supabase=${dbState()})`);

    const checks = [
        ['campaign reliability migration guard', () => startCampaignReliabilityMigrationGuard()],
        ['quotation migration guard', () => startQuotationMigrationGuard()],
        // Optional: enables delivery receipts, opt-out records and rate-limit
        // cooldowns once supabase-campaign-delivery-migration.sql has run.
        ['campaign delivery migration guard', () => startCampaignDeliveryMigrationGuard()],
        ['campaign media bucket', () => ensureCampaignMediaBucket()],
    ];
    for (const [label, run] of checks) {
        try {
            await withStartupTimeout(label, run());
        } catch (error) {
            console.error(`${new Date().toISOString()} [startup] ${label} failed: ${error.message}`);
        }
    }
    console.log(`${new Date().toISOString()} [startup] database checks finished in ${Date.now() - checksStartedAt} ms (supabase=${dbState()})`);

    // Sessions are created lazily per user on demand — nothing global
    // to initialize at startup. Interrupted campaigns resume per owner.
    // Boot resilience: if the DB read fails (transient outage), retry
    // with exponential backoff — 5s, doubling, capped at 60s, stopping
    // after success.
    const startResumeRetries = () => {
        let delay = 5000;
        const attempt = async () => {
            try {
                const result = await messageQueue.resumeInterrupted(io);
                if (result?.ok) {
                    if (result.resumed) console.log(`[boot] interrupted campaign ${result.resumed} resumed.`);
                    return; // done (success or nothing to resume)
                }
                throw new Error(result?.error || 'resume failed');
            } catch (error) {
                const wait = delay;
                delay = Math.min(delay * 2, 60000);
                console.error(`[boot] resume retry in ${Math.round(wait / 1000)}s: ${error.message}`);
                setTimeout(attempt, wait);
            }
        };
        attempt(); // never awaited — retries continue in the background
    };
    startResumeRetries();
    // Bulk email: continue campaigns that were sending before the restart.
    // Independent of WhatsApp; a missing migration is reported, not fatal.
    require('./email/emailCampaignService').resumeInterrupted()
        .then(r => { if (r.resumed) console.log(`[boot] ${r.resumed} email campaign(s) resumed.`); })
        .catch(error => console.error('[boot] email campaign resume failed:', error.message));
    schedulerService.startPolling(io);
    require('./storage/storageJobs').start(io);
    if (process.env.FACTORY_MODULE_ENABLED === 'true') {
        const { supabase, isAvailable } = require('./database/supabaseClient');
        const closeExpiredFactoryAllocations = async () => {
            if (!isAvailable() || !supabase) return;
            try {
                const { error } = await supabase.rpc('factory_close_expired_allocations', { p_actor_id: null, p_now: new Date().toISOString() });
                if (error && !/function .* does not exist|schema cache/i.test(error.message || '')) console.error('[factory] allocation auto-close failed:', error.message);
            } catch (error) { console.error('[factory] allocation auto-close failed:', error.message); }
        };
        closeExpiredFactoryAllocations();
        const factoryAllocationTimer = setInterval(closeExpiredFactoryAllocations, 60 * 1000);
        factoryAllocationTimer.unref?.();
    }
}

async function startServer() {
    try {
        // SECURITY: refuse to start without ENCRYPTION_KEY — secrets would
        // otherwise be stored as plaintext. Intentional fail-loud behavior:
        // set ENCRYPTION_KEY (64 hex chars) in the environment first.
        assertEncryptionKey();
    } catch (error) {
        console.error(`${new Date().toISOString()} [startup] failed: ${error.message}`);
        process.exit(1);
    }

    // Bind the port FIRST so Render's port scan and health checks succeed
    // even when database checks are slow or Supabase is unreachable. All
    // database work runs in the background with a timeout per check.
    server.listen(PORT, () => {
        console.log(`${new Date().toISOString()} [startup] Sudarshan Portal API listening on port ${PORT} pid=${process.pid} env=${process.env.NODE_ENV || 'development'} uptime=${Math.floor(process.uptime())}s`);
        console.log('📱 WhatsApp sessions: per-user (lazy) — users connect via their own QR.');
    });

    runStartupChecks().catch((error) => {
        console.error(`${new Date().toISOString()} [startup] background init failed: ${error.message}`);
    });
}

startServer();

// DEBUG: never let background promise rejections disappear silently.
process.on('unhandledRejection', (reason) => {
    console.error(`${new Date().toISOString()} [process] UNHANDLED REJECTION uptime=${Math.floor(process.uptime())}s:`, reason);
});
process.on('uncaughtException', (error) => {
    console.error(`${new Date().toISOString()} [process] UNCAUGHT EXCEPTION uptime=${Math.floor(process.uptime())}s:`, error);
});

function shutdown(signal) {
    console.log(`${new Date().toISOString()} [shutdown] ${signal} received uptime=${Math.floor(process.uptime())}s — closing HTTP server`);
    const forceExit = setTimeout(() => {
        console.error(`${new Date().toISOString()} [shutdown] forced exit after 10s`);
        process.exit(1);
    }, 10000);
    server.close(() => {
        clearTimeout(forceExit);
        console.log(`${new Date().toISOString()} [shutdown] HTTP server closed`);
        process.exit(0);
    });
    sessionManager.shutdown()
        .catch((error) => console.error(`${new Date().toISOString()} [shutdown] session shutdown failed: ${error.message}`));
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { app, server, io };
