/**
 * Optional Apps Script deployment helper using Google's `clasp` CLI.
 *
 * This script never accesses your Google account on its own: `clasp login`
 * opens an interactive browser authorization that only you can complete.
 * It never prints, stores or commits OAuth tokens or the shared secret.
 *
 * Usage (after creating the Sheet + bound script in Google):
 *   1. Copy google-apps-script/.clasp.json.example to
 *      google-apps-script/.clasp.json and set your Script ID.
 *   2. npm run clasp:setup               # login check, push, setup(), set recipient
 *      npm run clasp:push                # push .gs files only
 *      npm run clasp:email               # only set REMINDER_EMAIL
 *
 * Alternatively: CLASP_SCRIPT_ID=<id> npm run clasp:setup (creates the local
 * gitignored .clasp.json for you).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const ROOT = resolve(process.cwd());
const DIR = join(ROOT, 'google-apps-script');
const CONFIG = join(DIR, '.clasp.json');
const EXAMPLE = join(DIR, '.clasp.json.example');
const DEFAULT_RECIPIENT = 'novisor872@gmail.com';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const args = new Set(process.argv.slice(2));
const pushOnly = args.has('--push');
const emailOnly = args.has('--email-only');
const emailIndex = process.argv.indexOf('--email');
const recipient = (emailIndex >= 0 ? process.argv[emailIndex + 1] : DEFAULT_RECIPIENT || '').trim().toLowerCase();

function claspCommand() {
  const local = join(ROOT, 'node_modules', '.bin', 'clasp');
  if (existsSync(local)) return [local];
  const globalCheck = spawnSync('clasp', ['--version'], { shell: process.platform === 'win32', encoding: 'utf8' });
  if (globalCheck.status === 0) return ['clasp'];
  return ['npx', '--yes', '@google/clasp'];
}

function run(argsList, { cwd = DIR } = {}) {
  const [cmd, ...rest] = claspCommand();
  const result = spawnSync(cmd, [...rest, ...argsList], { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${argsList.join(' ')}`);
  }
}

function maskEmail(email) {
  const at = email.indexOf('@');
  return at > 0 ? `${email.slice(0, Math.min(2, at))}***${email.slice(at)}` : 'configured address';
}

if (!EMAIL_RE.test(recipient)) {
  console.error('Invalid recipient email address.');
  process.exit(1);
}

// Step 1: ensure local clasp script configuration exists (gitignored).
if (!existsSync(CONFIG)) {
  const scriptId = (process.env.CLASP_SCRIPT_ID ?? '').trim();
  if (!/^[A-Za-z0-9_-]{10,}$/.test(scriptId)) {
    console.error(
      `Missing ${'google-apps-script/.clasp.json'}.\n` +
        `Copy ${'google-apps-script/.clasp.json.example'} to ${'google-apps-script/.clasp.json'} and set your Apps Script ID,\n` +
        'or run: CLASP_SCRIPT_ID=<your-script-id> npm run clasp:setup\n' +
        'Find the Script ID in Apps Script → Project Settings → Script ID.',
    );
    process.exit(1);
  }
  writeFileSync(CONFIG, `${JSON.stringify({ scriptId, rootDir: '.' }, null, 2)}\n`, { mode: 0o600 });
  console.log('Created local google-apps-script/.clasp.json (gitignored).');
} else {
  const parsed = JSON.parse(readFileSync(CONFIG, 'utf8'));
  if (!parsed.scriptId || parsed.scriptId.startsWith('PASTE_')) {
    console.error('Set your real Apps Script ID in google-apps-script/.clasp.json first.');
    process.exit(1);
  }
}

try {
  // Step 2: check Google authorization (interactive; the user must complete it).
  const [cmd, ...rest] = claspCommand();
  const status = spawnSync(cmd, [...rest, 'login', '--status'], { cwd: DIR, encoding: 'utf8' });
  if (status.status !== 0) {
    console.log('\nGoogle authorization is required. Run the interactive login yourself:');
    console.log('  npx --yes @google/clasp login\n');
    console.log('Then re-run this command. No passwords, codes or tokens are requested by this script.');
    process.exit(1);
  }

  if (!emailOnly) {
    console.log('\nPushing Apps Script files...');
    run(['push', '--force']);
    if (pushOnly) {
      console.log('Push complete. Deploy a new web app version in Apps Script → Deploy → Manage deployments.');
      process.exit(0);
    }
    console.log('\nRunning setup() (creates sheets and the one-minute trigger)...');
    run(['run', 'setup']);
  }

  console.log(`\nSetting REMINDER_EMAIL to ${maskEmail(recipient)} via Script Properties...`);
  run(['run', 'configureReminderEmail', '--params', JSON.stringify([recipient])]);

  console.log(
    '\nDone. Set SHARED_SECRET in Apps Script → Project Settings → Script Properties\n' +
      'and deploy a Web app (Execute as: Me, Who has access: Anyone), then paste the\n' +
      '/exec URL and the same secret into Subq Todo → Settings → Gmail reminders.\n' +
      'Run "Send test email" to verify delivery to ' +
      maskEmail(recipient) +
      '.',
  );
} catch (error) {
  console.error(`\n${error.message}`);
  console.error('If clasp reports authorization failure, complete `npx --yes @google/clasp login` manually first.');
  process.exit(1);
}
