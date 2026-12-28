import { h, mount } from '../utils/dom.js';
import { icon } from '../components/icons.js';
import { openModal, confirmDialog } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { getSetting, getSettings, patchSetting, setSetting, cloudStatusLabel } from '../database/settings.js';
import {
  checkConnection,
  clearCloudConfig,
  clearQueue,
  discardQueueEntry,
  fetchCloudStatus,
  getSyncStatus,
  processQueue,
  retryQueueEntry,
  saveCloudConfig,
  sendTestEmail,
} from '../services/sync.js';
import { getReminderStats } from '../services/reminders.js';
import {
  chooseBackupDirectory,
  clearBackupDirectory,
  createSnapshot,
  deleteSnapshot,
  exportBackupJson,
  getBackupDirectoryHandle,
  getLocalDataInfo,
  importBackup,
  listSnapshots,
  previewImport,
  queryDirectoryPermission,
  requestDirectoryPermission,
  restoreSnapshot,
  supportsBackupDirectory,
  wipeLocalData,
} from '../database/backups.js';
import { setThemePreference, getThemePreference } from '../services/theme.js';
import { formatDateTime, formatRelative } from '../utils/date.js';

const STATUS_TONE = {
  connected: 'success',
  authorization_required: 'warning',
  sync_failed: 'danger',
  unavailable: 'danger',
  not_configured: 'muted',
  unverified: 'warning',
};

const DIRECTORY_STATUS = {
  not_selected: 'No folder selected. Snapshots stay inside the app database.',
  connected: 'Folder connected. New snapshots are also written there.',
  permission_required: 'Folder selected, but the browser needs your permission again.',
  denied: 'Folder permission was denied. Snapshots stay inside the app database.',
  error: 'The last write to the folder failed. Snapshots are still stored in the app database.',
};

function statusPill(status) {
  return h(
    'span',
    { class: `status-pill ${STATUS_TONE[status] ?? 'muted'}` },
    h('span', { class: 'status-dot', 'aria-hidden': 'true' }),
    cloudStatusLabel(status),
  );
}

function section({ id, iconName, title, description, body, className = '' }) {
  return h(
    'section',
    { class: `settings-card ${className}`.trim(), id },
    h(
      'header',
      { class: 'settings-card-header' },
      h('span', { class: 'settings-icon', html: icon(iconName, 18) }),
      h('div', {}, h('h2', { class: 'settings-title' }, title), description ? h('p', { class: 'settings-description' }, description) : null),
    ),
    h('div', { class: 'settings-card-body' }, body),
  );
}

function settingRow(label, control, hint = null) {
  return h('div', { class: 'setting-row' }, h('div', { class: 'setting-row-text' }, h('span', { class: 'setting-label' }, label), hint ? h('span', { class: 'setting-hint' }, hint) : null), h('div', { class: 'setting-row-control' }, control));
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${(value / 1024 ** 3).toFixed(2)} GB`;
}

function downloadJson(filename, json) {
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function errorModal(title, errors) {
  const modal = openModal({
    title,
    size: 'sm',
    content: h('ul', { class: 'error-list' }, ...errors.map((message) => h('li', {}, message))),
    footer: h('button', { class: 'button primary', type: 'button', onClick: () => modal.close('ok') }, 'OK'),
  });
}

function askImportMode(preview) {
  return new Promise((resolve) => {
    let mode = null;
    const summary = preview.summary ?? {};
    const modal = openModal({
      title: 'Import backup',
      subtitle: 'Choose how this backup should be applied.',
      size: 'md',
      content: h(
        'div',
        { class: 'import-preview' },
        h('dl', { class: 'summary-list' },
          h('dt', {}, 'Exported'), h('dd', {}, summary.exportedAt ? formatDateTime(summary.exportedAt) : 'unknown'),
          h('dt', {}, 'Tasks'), h('dd', {}, String(summary.tasks ?? 0)),
          h('dt', {}, 'Reminders'), h('dd', {}, String(summary.reminders ?? 0)),
          h('dt', {}, 'Completed'), h('dd', {}, String(summary.completed ?? 0)),
          h('dt', {}, 'Archived'), h('dd', {}, String(summary.archived ?? 0)),
          h('dt', {}, 'Categories'), h('dd', {}, String(summary.categories ?? 0)),
        ),
        preview.warnings?.length ? h('ul', { class: 'warning-list' }, ...preview.warnings.map((warning) => h('li', {}, warning))) : null,
        h('p', { class: 'inline-note' }, h('span', { html: icon('alert', 15) }), 'Merge keeps current tasks and adds new ones. Replace deletes every current task, reminder and queued sync operation first.'),
      ),
      footer: [
        h('button', { class: 'button ghost', type: 'button', onClick: () => modal.close('cancel') }, 'Cancel'),
        h('button', { class: 'button', type: 'button', onClick: () => { mode = 'merge'; modal.close('merge'); } }, 'Merge'),
        h('button', { class: 'button danger', type: 'button', onClick: () => { mode = 'replace'; modal.close('replace'); } }, 'Replace all'),
      ],
      onClose: () => resolve(mode),
    });
  });
}

export async function renderSettings(root) {
  const [settings, sync, reminderStats, dataInfo, snapshots] = await Promise.all([
    getSettings(),
    getSyncStatus(),
    getReminderStats(),
    getLocalDataInfo(),
    listSnapshots(),
  ]);
  const directoryHandle = await getBackupDirectoryHandle();
  const directoryPermission = directoryHandle ? await queryDirectoryPermission(directoryHandle) : 'unknown';
  const rerender = () => {
    // A slow async action (e.g. importing a backup) must not repaint Settings
    // over a page the user navigated to in the meantime.
    if (!root.querySelector('.settings-page')) return Promise.resolve();
    return renderSettings(root);
  };
  const configured = sync.configured;
  const themePreference = getThemePreference();

  /* ---------------- appearance ---------------- */
  const themeBody = h(
    'div',
    { class: 'segmented', role: 'group', 'aria-label': 'Theme' },
    ...[
      ['light', 'Light', 'sun'],
      ['dark', 'Dark', 'moon'],
      ['system', 'System', 'dashboard'],
    ].map(([value, label, iconName]) =>
      h(
        'button',
        {
          type: 'button',
          class: `segmented-option ${themePreference === value ? 'is-active' : ''}`.trim(),
          'aria-pressed': String(themePreference === value),
          onClick: async () => {
            setThemePreference(value);
            await setSetting('theme', value);
            toast(`Theme set to ${label.toLowerCase()}`, { type: 'success' });
            await rerender();
          },
        },
        h('span', { html: icon(iconName, 15) }),
        label,
      ),
    ),
  );

  /* ---------------- reminder service ---------------- */
  const endpointInput = h('input', {
    class: 'input',
    id: 'cloud-endpoint',
    type: 'url',
    placeholder: 'https://script.google.com/macros/s/…/exec',
    value: settings.cloud.endpoint,
    'aria-label': 'Apps Script web app URL',
    spellcheck: 'false',
  });
  const secretInput = h('input', {
    class: 'input',
    id: 'cloud-secret',
    type: 'password',
    placeholder: 'Shared secret (also stored in Script Properties)',
    value: settings.cloud.secret,
    'aria-label': 'Shared secret',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  const secretToggle = h(
    'button',
    {
      class: 'icon-button',
      type: 'button',
      'aria-label': 'Show or hide the shared secret',
      onClick: () => {
        secretInput.type = secretInput.type === 'password' ? 'text' : 'password';
      },
    },
    h('span', { html: icon('eye', 16) }),
  );

  const cloudBody = h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'status-line' },
      statusPill(settings.cloud.lastStatus),
      h('span', { class: 'muted' }, settings.cloud.lastCheckAt ? `Last check ${formatRelative(settings.cloud.lastCheckAt)}` : 'Not checked yet'),
      settings.cloud.lastSyncAt ? h('span', { class: 'muted' }, `· Last sync ${formatRelative(settings.cloud.lastSyncAt)}`) : null,
    ),
    settings.cloud.lastError ? h('p', { class: 'inline-note danger' }, h('span', { html: icon('alert', 15) }), settings.cloud.lastError) : null,
    h('div', { class: 'cloud-delivery' }, h('div', { id: 'cloud-status-summary', class: 'cloud-delivery-summary' }, h('span', { class: 'field-hint' }, 'Refresh to see delivery counts from your Apps Script sheet.')),
      h(
        'button',
        {
          class: 'button ghost small',
          type: 'button',
          disabled: !configured,
          onClick: async () => {
            const result = await fetchCloudStatus();
            const box = document.getElementById('cloud-status-summary');
            if (result.ok) {
              const counts = result.data?.counts ?? {};
              mount(
                box,
                ...['PENDING', 'SENT', 'FAILED', 'CANCELLED', 'EXPIRED', 'UNKNOWN']
                  .filter((key) => counts[key] !== undefined)
                  .map((key) => h('span', { class: `delivery-pill delivery-${key.toLowerCase()}` }, h('strong', {}, String(counts[key])), key.toLowerCase())),
              );
              toast('Cloud delivery status refreshed', { type: 'success' });
            } else {
              toast(result.error ?? 'Could not read cloud status.', { type: 'error' });
            }
          },
        },
        h('span', { html: icon('refresh', 14) }),
        'Cloud status',
      ),
    ),
    h('div', { class: 'form-field' }, h('label', { class: 'field-label', for: 'cloud-endpoint' }, 'Web app URL'), endpointInput),
    h('div', { class: 'form-field' }, h('label', { class: 'field-label', for: 'cloud-secret' }, 'Shared secret'), h('div', { class: 'input-with-button' }, secretInput, secretToggle)),
    h(
      'div',
      { class: 'button-row' },
      h(
        'button',
        {
          class: 'button primary small',
          type: 'button',
          onClick: async () => {
            try {
              await saveCloudConfig({ endpoint: endpointInput.value, secret: secretInput.value });
              toast('Reminder service settings saved', { type: 'success' });
              await rerender();
            } catch (error) {
              toast(error?.message || 'Could not save the settings.', { type: 'error' });
            }
          },
        },
        h('span', { html: icon('save', 15) }),
        'Save',
      ),
      h(
        'button',
        {
          class: 'button ghost small',
          type: 'button',
          disabled: !configured,
          onClick: async () => {
            const result = await checkConnection();
            toast(result.ok ? 'Reminder service is reachable' : result.error, { type: result.ok ? 'success' : 'error' });
            await rerender();
          },
        },
        h('span', { html: icon('refresh', 15) }),
        'Check connection',
      ),
      h(
        'button',
        {
          class: 'button ghost small',
          type: 'button',
          disabled: !configured,
          onClick: async () => {
            const result = await sendTestEmail();
            toast(
              result.ok ? 'Test email accepted by Google. Check the Gmail inbox.' : result.error,
              { type: result.ok ? 'success' : 'error' },
            );
            await rerender();
          },
        },
        h('span', { html: icon('mail', 15) }),
        'Send test email',
      ),
      h(
        'button',
        {
          class: 'button ghost small danger-text',
          type: 'button',
          disabled: !settings.cloud.endpoint && !settings.cloud.secret,
          onClick: async () => {
            const confirmed = await confirmDialog({
              title: 'Disconnect the reminder service?',
              message: 'The URL and shared secret will be removed from this device. Scheduled reminders in Google keep running.',
              confirmLabel: 'Disconnect',
              danger: true,
            });
            if (!confirmed) return;
            await clearCloudConfig();
            toast('Reminder service disconnected');
            await rerender();
          },
        },
        'Disconnect',
      ),
    ),
    h(
      'details',
      { class: 'setup-details' },
      h('summary', {}, h('span', { html: icon('key', 15) }), 'How to connect Google Apps Script'),
      h(
        'ol',
        { class: 'setup-steps' },
        h('li', {}, 'Create a Google Sheet and open Extensions → Apps Script.'),
        h('li', {}, 'Add the files from google-apps-script/ in this project, then set Script Properties SHARED_SECRET and REMINDER_EMAIL (the Gmail address that receives reminders).'),
        h('li', {}, 'Run setup() once and authorize Google Sheets, triggers and MailApp (send email).'),
        h('li', {}, 'Deploy → New deployment → Web app, execute as yourself, access "Anyone". The HMAC shared secret protects the endpoint.'),
        h('li', {}, 'Paste the /exec URL and the same shared secret here, then use "Check connection" and "Send test email".'),
        h('li', {}, 'Full walkthrough: google-apps-script/README.md.'),
      ),
    ),
  );

  /* ---------------- sync queue ---------------- */
  const queueEntries = sync.queue.entries.slice(0, 10);
  const queueBody = h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'mini-stats' },
      h('div', { class: 'mini-stat' }, h('strong', {}, String(sync.queue.pending)), h('span', {}, 'pending')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(sync.queue.failed)), h('span', {}, 'failed')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(reminderStats.scheduled + reminderStats.pending)), h('span', {}, 'scheduled reminders')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(reminderStats.sent)), h('span', {}, 'sent')),
      h('div', { class: 'mini-stat' }, h('strong', {}, reminderStats.nextFireAt ? formatDateTime(reminderStats.nextFireAt) : '—'), h('span', {}, 'next reminder')),
    ),
    h(
      'div',
      { class: 'button-row' },
      h(
        'button',
        {
          class: 'button small',
          type: 'button',
          disabled: !configured || !sync.online,
          onClick: async () => {
            const result = await processQueue();
            const message =
              result.skipped === 'offline'
                ? 'You are offline. The queue will sync when the connection returns.'
                : result.skipped === 'not_configured'
                  ? 'Configure the reminder service first.'
                  : result.stopped
                    ? `Sync stopped: ${result.error ?? result.stopped}`
                    : `Sync finished (${result.processed} operation${result.processed === 1 ? '' : 's'}).`;
            toast(message, { type: result.stopped ? 'warning' : 'success' });
            await rerender();
          },
        },
        h('span', { html: icon('refresh', 15) }),
        'Sync now',
      ),
      h(
        'button',
        {
          class: 'button ghost small danger-text',
          type: 'button',
          disabled: !sync.queue.total,
          onClick: async () => {
            const confirmed = await confirmDialog({
              title: 'Clear the sync queue?',
              message: 'Queued reminder changes will be forgotten. Reminders already registered in Google keep running.',
              confirmLabel: 'Clear queue',
              danger: true,
            });
            if (!confirmed) return;
            await clearQueue();
            toast('Sync queue cleared');
            await rerender();
          },
        },
        'Clear queue',
      ),
    ),
    queueEntries.length
      ? h(
          'ul',
          { class: 'queue-list' },
          ...queueEntries.map((entry) =>
            h(
              'li',
              { class: 'queue-row' },
              h('span', { class: `queue-op op-${entry.op}` }, entry.op),
              h(
                'div',
                { class: 'queue-info' },
                h('span', { class: 'queue-id' }, entry.cloudId?.startsWith('task:') ? `task ${entry.cloudId.slice(5, 13)}…` : `reminder ${String(entry.cloudId).slice(0, 8)}…`),
                entry.lastError ? h('span', { class: 'queue-error' }, entry.lastError) : h('span', { class: 'queue-meta' }, entry.status === 'failed' ? 'Failed permanently' : entry.nextAttemptAt ? `Retry ${formatRelative(entry.nextAttemptAt)}` : 'Waiting to sync'),
              ),
              h(
                'div',
                { class: 'queue-actions' },
                h(
                  'button',
                  {
                    class: 'icon-button tiny',
                    type: 'button',
                    title: 'Retry',
                    'aria-label': 'Retry queued operation',
                    onClick: async () => {
                      await retryQueueEntry(entry.id);
                      toast('Operation queued for retry');
                      await rerender();
                    },
                  },
                  h('span', { html: icon('refresh', 13) }),
                ),
                h(
                  'button',
                  {
                    class: 'icon-button tiny danger',
                    type: 'button',
                    title: 'Discard',
                    'aria-label': 'Discard queued operation',
                    onClick: async () => {
                      await discardQueueEntry(entry.id);
                      toast('Operation discarded');
                      await rerender();
                    },
                  },
                  h('span', { html: icon('trash', 13) }),
                ),
              ),
            ),
          ),
        )
      : h('p', { class: 'field-hint' }, 'The queue is empty. Reminder changes sync as soon as the service is configured.'),
  );

  /* ---------------- backups ---------------- */
  const snapshotRows = snapshots.slice(0, 8).map((snapshot) =>
    h(
      'li',
      { class: 'snapshot-row' },
      h(
        'div',
        { class: 'snapshot-info' },
        h('span', { class: 'snapshot-title' }, formatDateTime(snapshot.createdAt), h('span', { class: `badge ${snapshot.reason === 'auto' ? '' : 'accent'}` }, snapshot.reason)),
        h('span', { class: 'snapshot-meta' }, `${snapshot.taskCount} tasks · ${snapshot.reminderCount} reminders · ${formatBytes(snapshot.size)}`),
      ),
      h(
        'div',
        { class: 'snapshot-actions' },
        h(
          'button',
          {
            class: 'button ghost small',
            type: 'button',
            onClick: async () => {
              const confirmed = await confirmDialog({
                title: 'Restore this snapshot?',
                message: `All current tasks, reminders and queued operations will be replaced by the snapshot from ${formatDateTime(snapshot.createdAt)}.`,
                confirmLabel: 'Restore snapshot',
                danger: true,
              });
              if (!confirmed) return;
              await restoreSnapshot(snapshot.id);
              const theme = await getSetting('theme', 'system');
              setThemePreference(theme);
              toast('Snapshot restored', { type: 'success' });
              await rerender();
            },
          },
          'Restore',
        ),
        h(
          'button',
          {
            class: 'icon-button tiny danger',
            type: 'button',
            'aria-label': 'Delete snapshot',
            title: 'Delete snapshot',
            onClick: async () => {
              const confirmed = await confirmDialog({ title: 'Delete snapshot?', message: 'This snapshot will be removed permanently.', confirmLabel: 'Delete', danger: true });
              if (!confirmed) return;
              await deleteSnapshot(snapshot.id);
              toast('Snapshot deleted');
              await rerender();
            },
          },
          h('span', { html: icon('trash', 13) }),
        ),
      ),
    ),
  );

  const autoToggle = h('input', {
    type: 'checkbox',
    checked: Boolean(settings.backup.autoEnabled),
    role: 'switch',
    'aria-label': 'Automatic backups',
    onChange: async (event) => {
      await patchSetting('backup', { autoEnabled: event.target.checked });
      toast(event.target.checked ? 'Automatic backups enabled' : 'Automatic backups disabled');
    },
  });
  const frequencyInput = h('input', {
    class: 'input input-sm number',
    type: 'number',
    min: '1',
    max: '720',
    value: String(settings.backup.frequencyHours),
    'aria-label': 'Backup frequency in hours',
    onChange: async (event) => {
      const value = Math.max(1, Math.min(720, Number(event.target.value) || 24));
      event.target.value = String(value);
      await patchSetting('backup', { frequencyHours: value });
      toast(`Automatic backups every ${value} hour${value === 1 ? '' : 's'}`);
    },
  });
  const retentionInput = h('input', {
    class: 'input input-sm number',
    type: 'number',
    min: '1',
    max: '100',
    value: String(settings.backup.retention),
    'aria-label': 'Snapshot retention count',
    onChange: async (event) => {
      const value = Math.max(1, Math.min(100, Number(event.target.value) || 10));
      event.target.value = String(value);
      await patchSetting('backup', { retention: value });
      toast(`Keeping the last ${value} snapshot${value === 1 ? '' : 's'}`);
    },
  });

  const fileInput = h('input', {
    type: 'file',
    accept: 'application/json,.json',
    class: 'sr-only',
    'aria-hidden': 'true',
    tabindex: '-1',
    onChange: async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      let text;
      try {
        text = await file.text();
      } catch {
        toast('Could not read that file.', { type: 'error' });
        return;
      }
      const preview = previewImport(text);
      if (!preview.ok) {
        errorModal('This backup cannot be imported', preview.errors ?? ['Unknown problem.']);
        return;
      }
      const mode = await askImportMode(preview);
      if (!mode) return;
      try {
        const counts = await importBackup(text, { mode });
        const theme = await getSetting('theme', 'system');
        setThemePreference(theme);
        toast(`Imported ${counts.added + counts.updated} tasks (${mode}).`, { type: 'success' });
        await rerender();
      } catch (error) {
        errorModal('Import failed', error.errors ?? [error?.message ?? 'Unknown error']);
      }
    },
  });

  const backupBody = h(
    'div',
    { class: 'stack' },
    settingRow('Automatic local snapshots', autoToggle, 'Saved in the app database; runs when the app is open.'),
    settingRow('Frequency (hours)', frequencyInput),
    settingRow('Keep snapshots', retentionInput),
    h(
      'div',
      { class: 'setting-row' },
      h(
        'div',
        { class: 'setting-row-text' },
        h('span', { class: 'setting-label' }, 'Backup folder'),
        h('span', { class: 'setting-hint' }, DIRECTORY_STATUS[settings.backup.directoryStatus] ?? DIRECTORY_STATUS.not_selected),
        settings.backup.lastDirectoryError ? h('span', { class: 'setting-hint danger-text' }, settings.backup.lastDirectoryError) : null,
      ),
      h(
        'div',
        { class: 'setting-row-control button-row' },
        supportsBackupDirectory()
          ? [
              h(
                'button',
                {
                  class: 'button ghost small',
                  type: 'button',
                  onClick: async () => {
                    try {
                      await chooseBackupDirectory();
                      toast('Backup folder connected', { type: 'success' });
                    } catch (error) {
                      if (error?.name !== 'AbortError') toast(error?.message || 'Could not open the folder picker.', { type: 'error' });
                    }
                    await rerender();
                  },
                },
                directoryHandle ? 'Change folder' : 'Choose folder',
              ),
              directoryHandle && directoryPermission !== 'granted'
                ? h(
                    'button',
                    {
                      class: 'button ghost small',
                      type: 'button',
                      onClick: async () => {
                        try {
                          await requestDirectoryPermission();
                        } catch (error) {
                          toast(error?.message || 'Permission was not granted.', { type: 'error' });
                        }
                        await rerender();
                      },
                    },
                    'Grant access',
                  )
                : null,
              directoryHandle
                ? h(
                    'button',
                    {
                      class: 'button ghost small danger-text',
                      type: 'button',
                      onClick: async () => {
                        await clearBackupDirectory();
                        toast('Backup folder disconnected');
                        await rerender();
                      },
                    },
                    'Forget folder',
                  )
                : null,
            ]
          : h('span', { class: 'field-hint' }, 'Not supported in this browser. Snapshots stay in the app database.'),
      ),
    ),
    h(
      'div',
      { class: 'button-row' },
      h(
        'button',
        {
          class: 'button primary small',
          type: 'button',
          onClick: async () => {
            const record = await createSnapshot({ reason: 'manual' });
            toast(
              record.directoryWrite?.written
                ? `Backup created and written to ${record.directoryWrite.filename}`
                : `Backup created (${formatBytes(record.size)})`,
              { type: 'success' },
            );
            await rerender();
          },
        },
        h('span', { html: icon('save', 15) }),
        'Create backup now',
      ),
      h(
        'button',
        {
          class: 'button small',
          type: 'button',
          onClick: async () => {
            const { json, filename } = await exportBackupJson();
            downloadJson(filename, json);
            toast('Backup exported', { type: 'success' });
          },
        },
        h('span', { html: icon('download', 15) }),
        'Export JSON',
      ),
      h(
        'button',
        { class: 'button small', type: 'button', onClick: () => fileInput.click() },
        h('span', { html: icon('upload', 15) }),
        'Import JSON',
      ),
      fileInput,
    ),
    h('p', { class: 'field-hint' }, 'Exports never include the reminder shared secret or cloud endpoint.'),
    h('div', { class: 'snapshot-block' }, h('h3', { class: 'subheading' }, 'Backup history'), snapshotRows.length ? h('ul', { class: 'snapshot-list' }, ...snapshotRows) : h('p', { class: 'field-hint' }, 'No snapshots yet. Create one now or wait for the automatic backup.')),
  );

  /* ---------------- local data ---------------- */
  const localBody = h(
    'div',
    { class: 'stack' },
    h(
      'div',
      { class: 'mini-stats' },
      h('div', { class: 'mini-stat' }, h('strong', {}, String(dataInfo.tasks)), h('span', {}, 'tasks')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(dataInfo.reminders)), h('span', {}, 'reminders')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(dataInfo.queuedOperations)), h('span', {}, 'queued')),
      h('div', { class: 'mini-stat' }, h('strong', {}, String(dataInfo.snapshots)), h('span', {}, 'snapshots')),
      h('div', { class: 'mini-stat' }, h('strong', {}, dataInfo.storage.supported ? formatBytes(dataInfo.storage.usage) : 'n/a'), h('span', {}, 'estimated storage')),
    ),
    h('p', { class: 'field-hint' }, `Database: ${dataInfo.databaseName} · IndexedDB · nothing is stored on a server.`),
    h(
      'div',
      { class: 'danger-zone' },
      h('div', {}, h('span', { class: 'setting-label' }, 'Delete all local data'), h('span', { class: 'setting-hint' }, 'Tasks, reminders, queue and snapshots. This cannot be undone.')),
      h(
        'button',
        {
          class: 'button danger small',
          type: 'button',
          onClick: async () => {
            const first = await confirmDialog({
              title: 'Delete all local data?',
              message: 'Every task, reminder, queued sync operation and backup snapshot in this browser will be deleted.',
              confirmLabel: 'Continue',
              danger: true,
            });
            if (!first) return;
            const second = await confirmDialog({
              title: 'Last chance',
              message: 'Export a backup first if you might need this data. This action is irreversible.',
              confirmLabel: 'Delete everything',
              danger: true,
            });
            if (!second) return;
            await wipeLocalData({ keepTheme: true });
            toast('All local data deleted');
            await rerender();
          },
        },
        h('span', { html: icon('trash', 15) }),
        'Delete all data',
      ),
    ),
  );

  /* ---------------- about ---------------- */
  const aboutBody = h(
    'div',
    { class: 'stack' },
    h('p', { class: 'about-text' }, 'Subq Todo is a local-first personal task manager. Tasks, notes and history live in IndexedDB in this browser. Google receives only opaque reminder metadata: a random id, an opaque task reference, the scheduled UTC time and delivery status.'),
    h(
      'ul',
      { class: 'plain-list' },
      h('li', {}, 'Email content is generic and never includes task titles or notes.'),
      h('li', {}, 'Reminder emails are sent by Google Apps Script, so they keep working when this laptop is off.'),
      h('li', {}, 'Scheduler runs are approximate: Google may deliver a reminder a little late.'),
      h('li', {}, 'Emails use an HTML template with a plain-text fallback and contain no task details.'),
      h('li', {}, 'Ambiguous or interrupted sends are not retried, preventing duplicate emails at the cost of occasionally dropping one.'),
      h('li', {}, 'The shared secret is stored in this browser (IndexedDB): it protects requests, but cannot resist malicious scripts running on the same origin.'),
    ),
    h('p', { class: 'field-hint' }, 'Version 1.0.0 · No accounts · No tracking · No paid services'),
  );

  mount(
    root,
    h(
      'div',
      { class: 'page settings-page' },
      h(
        'header',
        { class: 'page-header' },
        h(
          'div',
          {},
          h('p', { class: 'eyebrow' }, 'Preferences'),
          h('h1', { class: 'page-title' }, 'Settings'),
          h('p', { class: 'page-subtitle' }, 'Appearance, Gmail reminders, backups and local data.'),
        ),
      ),
      h(
        'div',
        { class: 'settings-layout' },
        h(
          'nav',
          { class: 'settings-nav', 'aria-label': 'Settings sections' },
          ...[
            ['appearance', 'Appearance', 'sun'],
            ['reminders', 'Gmail reminders', 'bell'],
            ['sync', 'Synchronization', 'cloud'],
            ['backups', 'Backups', 'database'],
            ['local-data', 'Local data', 'folder'],
            ['about', 'Privacy & about', 'shield'],
          ].map(([id, label, iconName]) =>
            h('a', { class: 'settings-nav-link', href: `#settings-${id}`, onClick: (event) => { event.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
              h('span', { html: icon(iconName, 15) }), label),
          ),
        ),
        h(
          'div',
          { class: 'settings-sections' },
          section({ id: 'appearance', iconName: 'sun', title: 'Appearance', description: 'Theme is remembered on this device.', body: themeBody }),
        section({
          id: 'reminders',
          iconName: 'bell',
          title: 'Gmail reminders',
          description: 'Sends generic reminder emails through your own Google Apps Script deployment.',
          body: cloudBody,
        }),
        section({
          id: 'sync',
          iconName: 'cloud',
          title: 'Synchronization',
          description: 'Reminder changes queued on this device and their cloud status.',
          body: queueBody,
        }),
        section({
          id: 'backups',
          iconName: 'database',
          title: 'Backups',
          description: 'Snapshots stay local. Export JSON for a portable copy.',
          body: backupBody,
        }),
        section({ id: 'local-data', iconName: 'folder', title: 'Local data', description: 'What is stored in this browser.', body: localBody }),
          section({ id: 'about', iconName: 'shield', title: 'Privacy & about', description: 'How the pieces fit together.', body: aboutBody }),
        ),
      ),
    ),
  );
}
