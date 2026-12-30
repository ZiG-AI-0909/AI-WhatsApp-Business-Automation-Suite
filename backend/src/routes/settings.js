const express = require('express');
const router = express.Router();
const aiService = require('../ai/aiService');
const resendService = require('../email/resendService');
const emailSender = require('../email/emailSender');
const db = require('../database/db');
const { requireDataOwnerSelf } = require('../middleware/auth');
const { encryptSettingIfSecret, decryptSettingIfSecret } = require('../utils/encryption');
const { COUNTRIES, FALLBACK_COUNTRY_CODE, sanitizeDialCode } = require('../utils/countryCodes');

// Settings persistence now uses Supabase app_settings table
// instead of local settings.json file (which doesn't survive Render free tier restarts)

const fieldKeys = {
    AI_API_KEY: 'aiApiKey',
    AI_BASE_URL: 'aiBaseURL',
    AI_MODEL: 'aiModel',
    BUSINESS_NAME: 'businessName',
    BUSINESS_TAGLINE: 'businessTagline',
    COMPANY_ADDRESS: 'companyAddress',
    COMPANY_STATE: 'companyState',
    COMPANY_GSTIN: 'companyGstin',
    COMPANY_PHONE: 'companyPhone',
    COMPANY_EMAIL: 'companyEmail',
    COMPANY_LOGO: 'companyLogo',
    COMPANY_BANK_DETAILS: 'companyBankDetails',
    // Per-user Resend (email campaigns) — same bring-your-own-key pattern
    // as the AI settings above.
    RESEND_API_KEY: 'resendApiKey',
    RESEND_FROM_EMAIL: 'resendFromEmail',
    RESEND_FROM_NAME: 'resendFromName',
    // Free bulk email over SMTP (Gmail App Password, Outlook, Zoho, Brevo…).
    EMAIL_PROVIDER: 'emailProvider',
    SMTP_HOST: 'smtpHost',
    SMTP_PORT: 'smtpPort',
    SMTP_USER: 'smtpUser',
    SMTP_PASS: 'smtpPass',
    SMTP_FROM_NAME: 'smtpFromName',
    // Free HTTPS email API — works where SMTP ports are blocked (Render free).
    BREVO_API_KEY: 'brevoApiKey',
    // Default country code for phone normalization on new contacts
    // (Excel uploads without a per-upload override, manual contact creation).
    DEFAULT_COUNTRY_CODE: 'defaultCountryCode',
};

// Reverse mapping for lookups
const fieldKeysReverse = {};
for (const [envKey, fieldKey] of Object.entries(fieldKeys)) {
    fieldKeysReverse[fieldKey] = envKey;
}

// Settings are now PER-USER (multi-tenant): app_settings rows are owned by
// user_id, and the composite primary key is (user_id, key). Stored tenant
// settings take precedence over process.env defaults. process.env is never
// written from a tenant's PUT (that would leak one tenant's configuration
// into every other tenant's GET fallback); applying per-tenant settings at
// runtime (e.g. per-user AI keys) is Phase 3 work.
async function loadSettings(userId) {
    if (!db.isAvailable()) return null;
    try {
        const rows = await db.select('app_settings', '*', 'user_id = ?', [userId], 'key', 100, 0);
        const settings = {};
        for (const row of rows) {
            // Secret-bearing values (API keys) are stored encrypted; decrypt
            // on read. Legacy plaintext values pass through until migrated.
            settings[row.key] = decryptSettingIfSecret(row.key, row.value);
        }
        return settings;
    } catch (error) {
        console.error('[settings] Error loading settings from Supabase:', error.message);
        return null;
    }
}

async function saveSetting(userId, key, value) {
    if (!db.isAvailable()) {
        throw new Error('Supabase is not configured');
    }
    const storedValue = encryptSettingIfSecret(key, value); // API keys never stored as plaintext
    try {
        await db.insert('app_settings', {
            key,
            value: storedValue,
            user_id: userId,
            updated_at: new Date(),
        });
    } catch (insertError) {
        // Existing settings are updated on the composite-key conflict. Wait
        // for this write before returning so an immediate email test reads the
        // newly saved credential instead of the previous one.
        const updated = await db.update('app_settings', {
            value: storedValue,
            updated_at: new Date(),
        }, 'user_id = ? AND key = ?', [userId, key]);
        if (!updated.length) throw insertError;
    }
}

async function mergedSetting(key, userId) {
    // Stored (per-user) settings take precedence over process.env defaults
    const stored = await loadSettings(userId);
    if (stored && typeof stored[key] === 'string' && stored[key].trim()) {
        return stored[key].trim();
    }
    return (process.env[key] || '').trim();
}

// Shared response shape for GET / and PUT /
async function getSettings(userId) {
    const stored = await loadSettings(userId);
    const [email, emailSending] = await Promise.all([resendService.getConfig(userId), emailSender.getConfig(userId)]);
    return {
        ai: {
            available: aiService.isAvailable(),
            model: (stored?.AI_MODEL || process.env.AI_MODEL || '').trim() || aiService.getModel(),
            baseURL: (stored?.AI_BASE_URL || process.env.AI_BASE_URL || '').trim(),
        },
        business: {
            name: (stored?.BUSINESS_NAME || process.env.BUSINESS_NAME || '').trim() || 'Sudarshan Pipes',
            tagline: (stored?.BUSINESS_TAGLINE || process.env.BUSINESS_TAGLINE || '').trim(),
            address: (stored?.COMPANY_ADDRESS || '').trim(),
            state: (stored?.COMPANY_STATE || '').trim(),
            gstin: (stored?.COMPANY_GSTIN || '').trim(),
            phone: (stored?.COMPANY_PHONE || '').trim(),
            email: (stored?.COMPANY_EMAIL || '').trim(),
            logo: (stored?.COMPANY_LOGO || '').trim(),
            bankDetails: (stored?.COMPANY_BANK_DETAILS || '').trim(),
        },
        // Default country code used to normalize phone numbers. Existing
        // accounts with no stored value resolve to India (+91), which
        // preserves the historical DEFAULT_COUNTRY_CODE=91 behavior.
        countries: COUNTRIES,
        defaultCountryCode: sanitizeDialCode(stored?.DEFAULT_COUNTRY_CODE) || sanitizeDialCode(process.env.DEFAULT_COUNTRY_CODE) || FALLBACK_COUNTRY_CODE,
        // Email (Resend) — mirrors the `ai` section's shape: booleans for
        // secret presence, plain values for sender identity fields.
        email,
        // Which account bulk email campaigns send from (SMTP or Resend).
        emailSending,
    };
}

// GET /api/settings
router.get('/', async (req, res) => {
    try {
        res.json(await getSettings(req.user.id));
    } catch (error) {
        console.error('[settings] GET error:', error);
        res.status(500).json({ error: 'Failed to load settings' });
    }
});

// Writing settings (AI/email keys, company profile) is owner-only.
router.put('/', requireDataOwnerSelf, async (req, res) => {
    try {
        if (req.body?.brevoApiKey === null || req.body?.clearBrevoKey === true) {
            if (db.isAvailable()) {
                await db.del('app_settings', 'user_id = ? AND key = ?', [req.user.id, 'BREVO_API_KEY']);
            }
        }

        const provided = Object.entries(fieldKeys)
            .map(([key, field]) => [key, req.body?.[field]])
            .filter(([, value]) => typeof value === 'string' && value.trim());

        if (!provided.length) {
            return res.json(await getSettings(req.user.id));
        }

        for (const [key, value] of provided) {
            const trimmedValue = value.trim();
            // Store per-user (multi-tenant isolation); do NOT write process.env
            await saveSetting(req.user.id, key, trimmedValue);
        }

        aiService.reconfigure();

        // Return updated settings
        res.json(await getSettings(req.user.id));
    } catch (error) {
        console.error('[settings] PUT error:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/settings/email/test — send a test email to the logged-in
// user's own Supabase auth email using their SAVED Resend credentials.
// Mirrors POST /api/whatsapp/business/test. On failure the response
// carries Resend's actual error message (e.g. "domain not verified"),
// not a generic error.
router.post('/email/test', requireDataOwnerSelf, async (req, res) => {
    try {
        const recipient = req.user.email;
        if (!recipient) {
            return res.status(400).json({ error: 'Your account has no email address to send the test to.' });
        }
        const result = await resendService.sendTestEmail(req.user.id, recipient);
        res.json(result);
    } catch (error) {
        console.error('[settings] email test error:', error.message);
        res.status(400).json({ error: error.message });
    }
});

// POST /api/settings/email/smtp-test — log in to the saved SMTP account and
// send one test email to the logged-in user's own address.
router.post('/email/smtp-test', requireDataOwnerSelf, async (req, res) => {
    try {
        const recipient = req.user.email;
        if (!recipient) return res.status(400).json({ error: 'Your account has no email address to send the test to.' });
        await emailSender.verify(req.user.id);
        const html = '<p>This is a test email from your campaign system.</p><p>If you can read this, your email account is connected and ready for bulk email campaigns.</p>';
        await emailSender.send(req.user.id, { to: recipient, subject: 'Test email — your email account works', html, text: 'This is a test email from your campaign system. Your email account is connected.' });
        res.json({ success: true, message: `Test email sent to ${recipient}. Check your inbox (and spam folder).` });
    } catch (error) {
        console.error('[settings] smtp test error:', error.message);
        res.status(400).json({ error: error.message });
    }
});

module.exports = router;
