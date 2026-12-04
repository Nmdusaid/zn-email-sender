// Setup checker: `npm run doctor`. Finds the usual configuration mistakes before you start the app.
// It never prints secret values.
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config, configProblems } from '../config.js';

let errors = 0;
let warnings = 0;
const ok = (m: string) => console.log(`  ✅ ${m}`);
const bad = (m: string, fix?: string) => {
  errors += 1;
  console.log(`  ❌ ${m}${fix ? `\n     → ${fix}` : ''}`);
};
const warn = (m: string, fix?: string) => {
  warnings += 1;
  console.log(`  ⚠️  ${m}${fix ? `\n     → ${fix}` : ''}`);
};

console.log('\nZN Synergies Smart Email Sender · setup check\n');

console.log('System');
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj > 22 || (maj === 22 && min >= 13)) ok(`Node.js ${process.versions.node}`);
else bad(`Node.js ${process.versions.node} is too old`, 'Install Node.js 22.13 or newer from https://nodejs.org');

const envCandidates = [path.resolve(process.cwd(), '.env'), path.resolve(process.cwd(), '..', '.env')];
const envFile = process.env.ENV_FILE ?? envCandidates.find((p) => existsSync(p));
if (envFile && existsSync(envFile)) ok(`.env file found (${envFile})`);
else bad('.env file not found', 'Copy .env.example to .env in the project folder (Windows: copy .env.example .env)');

console.log('\nSecrets and sign-in');
const problems = configProblems();
if (problems.length === 0) ok('SESSION_SECRET, TOKEN_ENCRYPTION_KEY and ADMIN_PASSWORD_HASH look valid');
for (const p of problems) bad(p);
if (config.admin.passwordHash && !config.admin.passwordHash.startsWith('scrypt$')) {
  bad('ADMIN_PASSWORD_HASH is not a hash made by this app', 'Run: npm run hash-password -- "your password"  and paste the whole line');
}
ok(`Admin username: ${config.admin.username}`);

console.log('\nGoogle OAuth');
const { clientId, clientSecret, redirectUri } = config.google;
if (!clientId) bad('GOOGLE_CLIENT_ID is empty', 'Google Cloud Console → APIs & Services → Credentials → your OAuth client → copy Client ID');
else if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) bad('GOOGLE_CLIENT_ID does not look like a Google client ID', 'It should end with .apps.googleusercontent.com (no spaces or quotes inside)');
else ok('GOOGLE_CLIENT_ID format looks right');
if (!clientSecret) bad('GOOGLE_CLIENT_SECRET is empty', 'Copy the Client secret from the same OAuth client');
else if (!clientSecret.startsWith('GOCSPX-')) warn('GOOGLE_CLIENT_SECRET does not start with GOCSPX- (newer Google secrets do)', 'Double-check you copied the client secret, not the client ID');
else ok('GOOGLE_CLIENT_SECRET is set');

let base: URL | null = null;
try {
  base = new URL(config.appBaseUrl);
  ok(`APP_BASE_URL = ${config.appBaseUrl}`);
} catch {
  bad(`APP_BASE_URL is not a valid URL: "${config.appBaseUrl}"`, 'Example: http://localhost:5173 (development) or https://mail.your-domain.com');
}
if (base) {
  if (config.appBaseUrl.endsWith('/')) warn('APP_BASE_URL ends with a slash', 'Remove the trailing slash');
  const isLocal = ['localhost', '127.0.0.1'].includes(base.hostname);
  if (!isLocal && base.protocol !== 'https:') bad('A public APP_BASE_URL must use https://', 'Put the app behind HTTPS (see README section 6)');
  if (config.isProduction && isLocal && base.port === '5173') {
    warn('NODE_ENV=production but APP_BASE_URL points to the Vite dev server (port 5173)', 'For `npm run dev` set NODE_ENV=development. For `npm start` use http://localhost:4000');
  }
  if (!config.isProduction && isLocal && base.port === '4000') {
    warn('APP_BASE_URL uses port 4000 while NODE_ENV is development', 'With `npm run dev` the app opens on http://localhost:5173');
  }
  const expected = `${config.appBaseUrl}/api/gmail/callback`;
  if (redirectUri !== expected) {
    bad(`GOOGLE_REDIRECT_URI (${redirectUri}) does not match APP_BASE_URL`, `Set GOOGLE_REDIRECT_URI=${expected}`);
  } else ok(`GOOGLE_REDIRECT_URI = ${redirectUri}`);
}

console.log('\nStorage');
try {
  mkdirSync(config.dataDir, { recursive: true });
  accessSync(config.dataDir, constants.W_OK);
  ok(`DATA_DIR is writable (${config.dataDir})`);
} catch {
  bad(`Cannot write to DATA_DIR (${config.dataDir})`, 'Create the folder or change DATA_DIR in .env');
}

console.log('\nSending defaults');
ok(`Delay between emails: ${config.sending.defaultIntervalMs} ms · daily limit per Gmail account: ${config.sending.defaultDailyLimit}`);
if (config.sending.defaultDailyLimit > 500) warn('DAILY_SEND_LIMIT is above 500', 'Free @gmail.com accounts allow about 500 per day; only Google Workspace allows more');

console.log('\nNetwork');
try {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(8000) });
  ok(`Google OAuth server reachable (HTTP ${r.status} is expected for an empty request)`);
} catch (e) {
  warn(`Could not reach Google (${(e as Error).message})`, 'Check the internet connection, firewall or proxy');
}

if (base) {
  console.log('\nCopy these into Google Cloud Console → Credentials → your OAuth client (Web application):');
  console.log(`  Authorized JavaScript origin:  ${base.origin}`);
  console.log(`  Authorized redirect URI:       ${config.appBaseUrl}/api/gmail/callback`);
}
console.log('\nAlso check in Google Cloud: Gmail API is enabled; the consent screen has the gmail.send scope;');
console.log('and (External apps in Testing) every sender Gmail address is listed as a Test user.\n');

if (errors) {
  console.log(`Result: ${errors} problem(s) to fix${warnings ? `, ${warnings} warning(s)` : ''}.\n`);
  process.exit(1);
}
console.log(`Result: ready${warnings ? ` (${warnings} warning(s) above)` : ''}. Start with: npm run dev\n`);
