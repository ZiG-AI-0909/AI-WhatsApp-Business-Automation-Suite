// =============================================================
// Team & access — what super admins change on the "Team & access" screen
// (routes/team.js). Accounts are found by their registered email; only
// the backend's service role can read auth.users (team_list_accounts /
// team_find_account in supabase-team-access-migration.sql).
// =============================================================
const { supabase } = require('../database/supabaseClient');
const access = require('./teamAccess');

class TeamError extends Error {
    constructor(message, statusCode = 400, code = 'TEAM_ERROR', fields) {
        super(message);
        this.statusCode = statusCode;
        this.code = code;
        this.fields = fields;
    }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function dbError(error, message) {
    if (['42P01', 'PGRST205', 'PGRST202', '42883', 'PGRST204', '42703'].includes(error?.code)) {
        return new TeamError('Team & access needs a database update: run supabase-team-access-migration.sql in the Supabase SQL Editor.', 503, 'TEAM_MIGRATION_PENDING');
    }
    console.error(`[team] ${message}: ${error?.code || ''} ${error?.message || error}`);
    return new TeamError(message, 500, 'TEAM_DB_ERROR');
}

/** Known areas only, each once, in the standard order. */
function cleanPermissions(list) {
    if (!Array.isArray(list)) throw new TeamError('Choose the areas this person may open.', 400, 'TEAM_INVALID', { permissions: 'Choose from the list.' });
    const unknown = list.filter((item) => !access.MODULES.includes(item));
    if (unknown.length) throw new TeamError(`Unknown area: ${unknown.join(', ')}.`, 400, 'TEAM_INVALID', { permissions: 'Choose from the list.' });
    return access.MODULES.filter((module) => list.includes(module));
}

async function authAdmin() {
    const { supabaseAdmin } = require('../middleware/auth');
    return supabaseAdmin ? supabaseAdmin.auth.admin : null;
}

/** Every auth user (with app_metadata), for spotting accounts removed by fallback. */
async function listAuthUsers() {
    const admin = await authAdmin();
    if (!admin) return [];
    const users = [];
    for (let page = 1; page <= 100; page += 1) {
        const { data, error } = await admin.listUsers({ page, perPage: 1000 });
        if (error) throw error;
        const batch = data?.users || [];
        users.push(...batch);
        if (batch.length < 1000 || (data?.lastPage && page >= data.lastPage)) break;
    }
    return users;
}

async function listAccounts() {
    const settings = await access.teamSettings();
    const [{ data: accounts, error: accountsError }, { data: members, error: membersError }] = await Promise.all([
        supabase.rpc('team_list_accounts'),
        supabase.from('team_members').select('user_id, is_super_admin, permissions, personal_workspace, updated_at, updated_by_email'),
    ]);
    if (accountsError) throw dbError(accountsError, 'Could not load the accounts.');
    if (membersError) throw dbError(membersError, 'Could not load team access.');
    const envAdmins = access.superAdminEmails();
    const hiddenAdmins = access.hiddenSuperAdminEmails();
    const byUser = new Map((members || []).map((row) => [row.user_id, row]));
    // Accounts whose hard delete was blocked by references elsewhere are
    // disabled and marked in auth app_metadata; keep them off this screen too.
    let removedIds = new Set();
    try {
        const authUsers = await listAuthUsers();
        removedIds = new Set(authUsers.filter((user) => user?.app_metadata?.team_removed).map((user) => user.id));
    } catch (error) {
        console.warn('[team] could not check removed accounts:', error?.message || error);
    }
    // Hidden super admins keep all access but never appear on this screen.
    const rows = (accounts || [])
        .filter((account) => !hiddenAdmins.includes(String(account.email || '').trim().toLowerCase()) && !removedIds.has(account.user_id))
        .map((account) => {
        const member = byUser.get(account.user_id);
        const envSuperAdmin = access.isServerSuperAdmin(account.email);
        const superAdmin = envSuperAdmin || Boolean(member?.is_super_admin);
        return {
            user_id: account.user_id,
            email: account.email,
            created_at: account.created_at,
            last_sign_in_at: account.last_sign_in_at,
            super_admin: superAdmin,
            env_super_admin: envSuperAdmin,
            permissions: superAdmin ? [...access.MODULES] : access.MODULES.filter((module) => (member?.permissions || []).includes(module)),
            personal_workspace: Boolean(member?.personal_workspace),
            company_owner: account.user_id === settings.companyOwnerId,
            updated_at: member?.updated_at || null,
            updated_by_email: member?.updated_by_email || null,
        };
    });
    const owner = rows.find((row) => row.company_owner) || null;
    return {
        enforced: settings.enforced,
        modules: access.MODULES.map((key) => ({ key, label: access.AREA_LABELS[key] })),
        company_owner: owner ? { user_id: owner.user_id, email: owner.email } : null,
        accounts: rows,
    };
}

async function accountById(userId) {
    if (!UUID.test(String(userId || ''))) throw new TeamError('Account not found.', 404, 'TEAM_NOT_FOUND');
    const { data, error } = await supabase.rpc('team_list_accounts');
    if (error) throw dbError(error, 'Could not load the account.');
    const account = (data || []).find((row) => row.user_id === userId);
    if (!account) throw new TeamError('Account not found.', 404, 'TEAM_NOT_FOUND');
    return { id: account.user_id, email: account.email };
}

/**
 * Set one account's areas and super-admin flag (creates the row if needed).
 * An env super admin cannot be demoted; nobody can demote themselves (so a
 * super admin can never lock themselves out by accident).
 */
async function setAccess(account, { permissions, is_super_admin: superAdmin, personal_workspace: personalWorkspace }, actor) {
    const clean = cleanPermissions(permissions ?? []);
    if (personalWorkspace !== undefined && typeof personalWorkspace !== 'boolean') {
        throw new TeamError('Choose whether this person uses a separate personal workspace.', 400, 'TEAM_INVALID', { personal_workspace: 'Choose true or false.' });
    }
    const envAdmin = access.isServerSuperAdmin(account.email);
    const makeSuper = Boolean(superAdmin);
    if (envAdmin && !makeSuper) {
        throw new TeamError(`${account.email} is a super admin set on the server (SUPER_ADMIN_EMAILS) and cannot be changed here.`, 400, 'TEAM_ENV_SUPER_ADMIN');
    }
    if (account.id === actor.authId && !makeSuper) {
        throw new TeamError('You cannot remove your own super admin access. Ask another super admin.', 400, 'TEAM_SELF_DEMOTE');
    }
    const { data: existing, error: lookupError } = await supabase.from('team_members').select('user_id, personal_workspace').eq('user_id', account.id).maybeSingle();
    if (lookupError) throw dbError(lookupError, 'Could not save team access.');
    const row = {
        is_super_admin: makeSuper && !envAdmin,
        permissions: clean,
        personal_workspace: personalWorkspace ?? Boolean(existing?.personal_workspace),
        updated_at: new Date().toISOString(),
        updated_by_email: actor.email || null,
    };
    const { error } = existing
        ? await supabase.from('team_members').update(row).eq('user_id', account.id)
        : await supabase.from('team_members').insert({ user_id: account.id, ...row });
    if (error) throw dbError(error, 'Could not save team access.');
    access.clearTeamCache();
    console.log(`[team] ${actor.email || actor.authId} set access for ${account.email}: ${makeSuper ? 'super admin' : clean.join(', ') || 'none'}`);
}

/** Give access to the account registered with `email`. */
async function addByEmail({ email, permissions, is_super_admin: superAdmin, personal_workspace: personalWorkspace }, actor) {
    const address = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) throw new TeamError('Enter the email this person signed up with.', 400, 'TEAM_INVALID', { email: 'Enter a valid email.' });
    let account;
    try {
        account = await access.findAccountByEmail(address);
    } catch (error) {
        throw dbError(error, 'Could not look up the email.');
    }
    if (!account) {
        throw new TeamError('No account is registered with this email yet. Ask them to sign up in the app first, then add them here.', 404, 'TEAM_NO_ACCOUNT', { email: 'No account with this email.' });
    }
    await setAccess(account, { permissions, is_super_admin: superAdmin, personal_workspace: personalWorkspace }, actor);
    return account;
}

async function updateAccess(userId, body, actor) {
    const account = await accountById(userId);
    await setAccess(account, body, actor);
    return account;
}

/** Remove every area from an account (back to "waiting for access"). */
async function removeAccess(userId, actor) {
    const account = await accountById(userId);
    if (access.isServerSuperAdmin(account.email)) {
        throw new TeamError(`${account.email} is a super admin set on the server and cannot be removed here.`, 400, 'TEAM_ENV_SUPER_ADMIN');
    }
    if (account.id === actor.authId) throw new TeamError('You cannot remove your own access.', 400, 'TEAM_SELF_DEMOTE');
    const { error } = await supabase.from('team_members').delete().eq('user_id', account.id);
    if (error) throw dbError(error, 'Could not remove access.');
    access.clearTeamCache();
    console.log(`[team] ${actor.email || actor.authId} removed all access from ${account.email}`);
    return account;
}

/**
 * Remove a registered email/account entirely (auth user deleted; their sign-in
 * and Team & access row are deleted). Server super admins, yourself and the
 * company workspace account cannot be removed here.
 */
async function removeAccount(userId, actor) {
    const account = await accountById(userId);
    if (access.isServerSuperAdmin(account.email)) {
        throw new TeamError(`${account.email} is a super admin set on the server and cannot be removed here.`, 400, 'TEAM_ENV_SUPER_ADMIN');
    }
    if (account.id === actor.authId) {
        throw new TeamError('You cannot remove your own account.', 400, 'TEAM_SELF_REMOVE');
    }
    const settings = await access.teamSettings();
    if (settings.companyOwnerId === account.id) {
        throw new TeamError(`${account.email} is the company workspace account. Choose another company workspace before removing it.`, 400, 'TEAM_COMPANY_OWNER');
    }
    const admin = await authAdmin();
    if (!admin) {
        throw new TeamError('Authentication service is not configured. Set SUPABASE_URL and SUPABASE_SECRET_KEY on the server.', 503, 'AUTH_NOT_CONFIGURED');
    }
    let error = null;
    try {
        ({ error } = await admin.deleteUser(account.id));
    } catch (deleteError) {
        error = deleteError;
    }
    let hidden = false;
    if (error) {
        // The auth user can still be referenced by app data (FK), which makes
        // the hard delete fail. Disable sign-in and hide it from Team & access
        // instead, leaving the data untouched.
        const { data: current, error: readError } = await admin.getUserById(account.id);
        if (readError) throw dbError(readError, 'Could not remove the account.');
        const app_metadata = { ...(current?.user?.app_metadata || {}), team_removed: true };
        const { error: hideError } = await admin.updateUserById(account.id, { app_metadata, ban_duration: '876000h' });
        if (hideError) throw dbError(hideError, 'Could not remove the account.');
        hidden = true;
        console.warn(`[team] could not delete ${account.email} (${error.message || error.code || error}); disabled and hid the account instead`);
    }
    access.clearTeamCache();
    console.log(`[team] ${actor.email || actor.authId} removed the account ${account.email}${hidden ? ' (hidden; delete was blocked)' : ''}`);
    return { ...account, hidden };
}

/** Whose data the team works on: the account registered with `email`. */
async function setCompanyOwner(email, actor) {
    let account;
    try {
        account = await access.findAccountByEmail(String(email || '').trim());
    } catch (error) {
        throw dbError(error, 'Could not look up the email.');
    }
    if (!account) throw new TeamError('No account is registered with this email.', 404, 'TEAM_NO_ACCOUNT', { email: 'No account with this email.' });
    const { error } = await supabase.from('team_settings')
        .update({ company_owner_id: account.id, updated_at: new Date().toISOString(), updated_by_email: actor.email || null })
        .eq('id', 1);
    if (error) throw dbError(error, 'Could not change the company workspace.');
    access.clearTeamCache();
    console.log(`[team] ${actor.email || actor.authId} set the company workspace to ${account.email}`);
    return account;
}

module.exports = { TeamError, listAccounts, addByEmail, updateAccess, removeAccess, removeAccount, setCompanyOwner, cleanPermissions };
