#!/usr/bin/env node
'use strict';

// Keep-alive ping for the Sudarshan Portal backend.
//
// Run this from a scheduler that can execute Node commands (Render Cron Job,
// Windows Task Scheduler, GitHub Actions, cron). For HTTP-only schedulers such
// as cron-job.org, configure the scheduler to GET the health URL directly with
// a 60 s timeout instead.
//
// Environment:
//   HEALTH_URL        Full health URL (default: derived from API_BASE_URL + /health)
//   API_BASE_URL      Service URL, e.g. https://sudarshan-pipes-api.onrender.com
//   PING_TIMEOUT_MS   Per-attempt timeout in ms (default 45000; cold start can be slow)
//   PING_RETRIES      Retries after the first failed attempt (default 2 -> 3 attempts)
//   PING_BACKOFF_MS   First retry delay in ms (default 5000; doubles each retry, max 60000)
//   PING_LOCK_STALE_MS  Treat a lock file older than this as stale (default 600000)
//
// Exit codes: 0 = healthy (or skipped because another ping is already running),
//             1 = failed (never reported as success).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const TIMEOUT_MS = Math.max(100, Number(process.env.PING_TIMEOUT_MS || 45000));
const RETRIES = Math.max(0, Number(process.env.PING_RETRIES ?? 2));
const BACKOFF_MS = Math.max(0, Number(process.env.PING_BACKOFF_MS || 5000));
const MAX_BACKOFF_MS = 60000;
const LOCK_STALE_MS = Math.max(1000, Number(process.env.PING_LOCK_STALE_MS || 600000));

function log(event, fields = {}) {
    const parts = Object.entries(fields).map(([key, value]) => `${key}=${value}`);
    console.log(`${new Date().toISOString()} [keepalive] ${event}${parts.length ? ' ' + parts.join(' ') : ''}`);
}

function resolveHealthUrl() {
    if (process.env.HEALTH_URL) return process.env.HEALTH_URL.trim();
    const base = (process.env.API_BASE_URL || '').trim();
    if (!base) throw new Error('Set HEALTH_URL or API_BASE_URL.');
    return `${base.replace(/\/+$/, '').replace(/\/api$/i, '')}/health`;
}

function validateUrl(raw) {
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new Error(`Invalid health URL: "${raw}" is not a valid URL.`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        throw new Error(`Unsupported URL protocol "${url.protocol}". Use http:// or https://.`);
    }
    if (!url.hostname) throw new Error(`Invalid health URL: "${raw}" has no host name.`);
    return url;
}

function lockPathFor(url) {
    const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 12);
    return path.join(os.tmpdir(), `sudarshan-keepalive-${hash}.lock`);
}

// Prevent overlapping runs. Returns a release function, or null when another
// run holds a fresh lock (caller skips this run).
function acquireLock(lockPath) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const fd = fs.openSync(lockPath, 'wx');
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
            fs.closeSync(fd);
            return () => {
                try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
            };
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            let ageMs = 0;
            try {
                ageMs = Date.now() - fs.statSync(lockPath).mtimeMs;
            } catch {
                continue; // vanished between checks; retry acquisition
            }
            if (ageMs < LOCK_STALE_MS) return null;
            log('stale_lock_removed', { lockAgeMs: Math.round(ageMs) });
            try { fs.unlinkSync(lockPath); } catch { /* raced with another process */ }
        }
    }
    return null;
}

function classifyError(error) {
    const code = error?.cause?.code || error?.code || '';
    if (error?.name === 'AbortError' || code === 'ABORT_ERR') return { kind: 'timeout', code: 'TIMEOUT' };
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { kind: 'dns', code };
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
        return { kind: 'connection', code };
    }
    if (/CERT|SSL|TLS/i.test(code)) return { kind: 'tls', code };
    return { kind: 'network', code: code || error?.name || 'ERROR' };
}

function isRetryableStatus(status) {
    return status >= 500 || status === 408 || status === 425 || status === 429;
}

async function attemptOnce(url, attempt) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const startedAt = Date.now();
    try {
        const response = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json', 'User-Agent': 'sudarshan-keepalive/1.0' },
            signal: controller.signal,
            redirect: 'follow',
        });
        const body = await response.text();
        const elapsedMs = Date.now() - startedAt;
        let payload = null;
        try { payload = JSON.parse(body); } catch { /* non-JSON body */ }
        const statusField = payload && typeof payload.status === 'string' ? payload.status.toLowerCase() : null;
        const healthyStatus = statusField === 'healthy' || statusField === 'ok';
        if (response.ok && healthyStatus) {
            log('ok', { attempt, status: response.status, responseMs: elapsedMs, bodyMs: elapsedMs });
            return { ok: true };
        }
        const reason = response.ok
            ? `HTTP ${response.status} but body is not a healthy JSON health response (status=${statusField || 'missing'})`
            : `HTTP ${response.status}`;
        log('failed_response', { attempt, status: response.status, responseMs: elapsedMs, reason: JSON.stringify(reason) });
        return { ok: false, retryable: isRetryableStatus(response.status), status: response.status };
    } catch (error) {
        const elapsedMs = Date.now() - startedAt;
        const { kind, code } = classifyError(error);
        log('failed_request', { attempt, error: kind, code, responseMs: elapsedMs, message: JSON.stringify(error.message) });
        return { ok: false, retryable: true };
    } finally {
        clearTimeout(timer);
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
    let url;
    try {
        url = validateUrl(resolveHealthUrl());
    } catch (error) {
        log('config_error', { message: JSON.stringify(error.message) });
        process.exitCode = 1;
        return;
    }

    const lockPath = lockPathFor(url.href);
    let releaseLock;
    try {
        releaseLock = acquireLock(lockPath);
    } catch (error) {
        log('lock_error', { message: JSON.stringify(error.message) });
        process.exitCode = 1;
        return;
    }
    if (!releaseLock) {
        log('skipped_overlap', { url: url.href, reason: 'another ping is still running' });
        return;
    }

    const totalAttempts = RETRIES + 1;
    try {
        log('start', { url: url.href, timeoutMs: TIMEOUT_MS, maxAttempts: totalAttempts });
        let delay = BACKOFF_MS;
        for (let attempt = 1; attempt <= totalAttempts; attempt++) {
            const result = await attemptOnce(url.href, attempt);
            if (result.ok) {
                log('result', { ok: true, attempts: attempt });
                return;
            }
            if (!result.retryable || attempt === totalAttempts) {
                log('result', { ok: false, attempts: attempt, reason: result.retryable ? 'attempts exhausted' : 'non-retryable response' });
                process.exitCode = 1;
                return;
            }
            const waitMs = Math.min(delay, MAX_BACKOFF_MS);
            log('retry_scheduled', { nextAttempt: attempt + 1, waitMs });
            await sleep(waitMs);
            delay *= 2;
        }
    } finally {
        releaseLock();
    }
}

main().catch((error) => {
    log('unexpected_error', { message: JSON.stringify(error?.message || String(error)) });
    process.exitCode = 1;
});
