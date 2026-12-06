// "Do everything": one button that checks the whole PC and fixes what is safe
// to fix, in a safe order, and returns a summary plus a short list of things
// only the user can do (BIOS settings, restarts, crash steps that need a choice).
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const { L } = require('./i18n');

// deps: everything the checkup uses, passed in by main so this stays testable.
//   platform, log, progress(label, n, total, sub?)
//   snapshotState(), scanCrashes() → cases[], security() → {checks, startup}
//   diskWear() → disks[], firmware() → {items?}, advice() → {findings}, applyAdvice(id) → {code}
//   runFix(id) → {code, note, next, aborted}, fixLabel(id), backupSets() → sets[], runBackup(id)
//   listUpdates() → {groups}, installUpdates(keys, onProgress) → {results|aborted}, health() → {score,label}
async function runCheckup(deps) {
  const { platform, log, progress } = deps;
  const win = platform === 'windows';
  const steps = [
    ['snapshot', L('Saving a record of your settings', 'Lagrer en oversikt over innstillingene')],
    ['crashes', L('Reading the logs for crashes and errors', 'Leser loggene etter krasj og feil')],
    ...(deps.sensors ? [['sensors', L('Turning on temperature sensors', 'Slår på temperatursensorer')]] : []),
    ['security', L('Checking security', 'Sjekker sikkerhet')],
    ['disks', L('Checking disk health', 'Sjekker diskhelse')],
    ['firmware', L('Checking BIOS and firmware', 'Sjekker BIOS og fastvare')],
    ['speed', L('Checking and tuning performance settings', 'Sjekker og justerer ytelsesinnstillinger')],
    ['clean', L('Cleaning up', 'Rydder opp')],
    ['backup', L('Running your backups', 'Kjører sikkerhetskopiene dine')],
    ['updates', L('Installing updates', 'Installerer oppdateringer')],
    ['scan', win ? L('Scanning the system drive', 'Skanner systemdisken') : L('Final check', 'Siste sjekk')],
  ];
  const done = [];   // { step, title, ok, note }
  const todo = [];   // { title, detail, tab?, fix? }
  let restart = false;
  const ok = (step, title, note, good = true) => done.push({ step, title, ok: good, note: note || null });

  log(L('▶ Do everything: started.', '▶ Gjør alt: startet.'));
  for (const [i, [id, label]] of steps.entries()) {
    progress(label, i + 1, steps.length);
    try {
      if (id === 'snapshot') {
        await deps.snapshotState();
        ok(id, label);
      } else if (id === 'crashes') {
        const cases = await deps.scanCrashes();
        const open = cases.filter((c) => c.status === 'new');
        ok(id, open.length ? L(`${open.length} crash case(s) need attention`, `${open.length} krasjsak(er) trenger oppmerksomhet`) : L('No new crashes', 'Ingen nye krasj'), null, !open.length);
        for (const c of open) todo.push({ title: L('Crash: ', 'Krasj: ') + c.title, detail: L('The crash assistant has a step-by-step plan for it.', 'Krasjassistenten har en plan steg for steg for det.'), tab: 'crashes' });
      } else if (id === 'sensors') {
        const r = await deps.sensors();
        if (r.already) ok(id, L('Temperature sensors are on', 'Temperatursensorene er på'));
        else if (r.missing) { ok(id, L('Temperature sensors are not set up', 'Temperatursensorer er ikke satt opp'), null, false); todo.push({ title: L('Turn on temperature sensors', 'Slå på temperatursensorer'), detail: L('Open the setup checklist in Settings.', 'Åpne oppsettslisten under Innstillinger.'), tab: 'settings' }); }
        else ok(id, label, r.code === 0 ? null : L('It did not finish. See Activity for details.', 'Det ble ikke ferdig. Se Aktivitet for detaljer.'), r.code === 0);
      } else if (id === 'security') {
        const s = await deps.security();
        const bad = (s.checks || []).filter((c) => c.ok === false);
        const sus = (s.startup || []).filter((x) => x.suspicious);
        ok(id, bad.length || sus.length ? L(`${bad.length + sus.length} security issue(s)`, `${bad.length + sus.length} sikkerhetsproblem(er)`) : L('Security looks good', 'Sikkerheten ser bra ut'), null, !bad.length && !sus.length);
        for (const c of bad) todo.push({ title: c.label, detail: c.detail, tab: 'security' });
        for (const x of sus) todo.push({ title: L('Suspicious startup item: ', 'Mistenkelig oppstartsoppføring: ') + x.name, detail: (x.reasons || []).join(', '), tab: 'security' });
      } else if (id === 'disks') {
        const disks = await deps.diskWear();
        const warn = disks.filter((d) => (d.warnings || []).length);
        ok(id, warn.length ? L(`${warn.length} disk(s) need attention`, `${warn.length} disk(er) trenger oppmerksomhet`) : L(`${disks.length} disk(s) healthy`, `${disks.length} disk(er) i god stand`), null, !warn.length);
        for (const d of warn) todo.push({ title: d.name || d.id, detail: d.warnings.join(' '), tab: 'overview' });
      } else if (id === 'firmware') {
        const f = await deps.firmware();
        const alerts = ((f && f.items) || []).filter((x) => x.outdated);
        for (const a of alerts) todo.push({ title: `${a.name}: ${a.device || ''}`.trim(), detail: [a.current && a.latest ? `${a.current} → ${a.latest}` : '', a.note].filter(Boolean).join('. '), tab: 'overview', url: a.url || null });
        const gpu = deps.gpuDriver ? await deps.gpuDriver().catch(() => null) : null;
        if (gpu && gpu.outdated) todo.push({ title: L(`New graphics driver: ${gpu.latest}`, `Ny grafikkdriver: ${gpu.latest}`), detail: L(`${gpu.gpu}: you have ${gpu.installed}. AMD drivers are installed with AMD Software (Adrenalin), not Windows Update.`, `${gpu.gpu}: du har ${gpu.installed}. AMD-drivere installeres med AMD Software (Adrenalin), ikke Windows Update.`), url: gpu.url || null });
        const n = alerts.length + (gpu && gpu.outdated ? 1 : 0);
        ok(id, n ? L(`${n} firmware or driver notice(s)`, `${n} merknad(er) om fastvare eller driver`) : L('BIOS, firmware and graphics driver checked', 'BIOS, fastvare og grafikkdriver sjekket'), null, !n);
      } else if (id === 'speed') {
        const a = await deps.advice();
        const findings = ((a && a.findings) || []).filter((f) => !f.dismissed);
        let changed = 0;
        for (const f of findings) {
          if (f.tweak && !f.tweak.confirm && f.risk === 'none') {
            const r = await deps.applyAdvice(f.id);
            if (r.code === 0) changed++; else todo.push({ title: f.title, detail: f.detail, tab: 'optimise' });
          } else if (f.impact !== 'low') todo.push({ title: f.title, detail: f.detail, tab: 'optimise' });
        }
        ok(id, changed ? L(`${changed} setting(s) improved`, `${changed} innstilling(er) forbedret`) : L('Performance settings checked', 'Ytelsesinnstillinger sjekket'));
      } else if (id === 'clean') {
        for (const fx of win ? ['win.temp'] : ['linux.paccache', 'linux.journal']) {
          const r = await deps.runFix(fx);
          ok(id, deps.fixLabel(fx), r.note, !r.aborted && r.code === 0);
        }
      } else if (id === 'backup') {
        const sets = await deps.backupSets();
        if (!sets.length) { ok(id, L('No backups set up (optional)', 'Ingen sikkerhetskopier satt opp (valgfritt)')); continue; }
        for (const s of sets) {
          try { await deps.runBackup(s.id); ok(id, L(`Backup “${s.name}”`, `Sikkerhetskopi «${s.name}»`)); } catch (e) { ok(id, L(`Backup “${s.name}”`, `Sikkerhetskopi «${s.name}»`), e.message, false); }
        }
      } else if (id === 'updates') {
        const u = await deps.listUpdates();
        const keys = (u.groups || []).filter((g) => !g.readOnly).flatMap((g) => g.items.map((x) => x.key));
        if (!keys.length) { ok(id, L('Everything is up to date', 'Alt er oppdatert')); continue; }
        const r = await deps.installUpdates(keys, (p) => progress(label, i + 1, steps.length, p));
        if (r.aborted) { ok(id, label, L('Stopped: no restore point could be made, so nothing was installed.', 'Stoppet: kunne ikke lage gjenopprettingspunkt, så ingenting ble installert.'), false); continue; }
        const res = r.results || [];
        const failed = res.filter((x) => !x.ok);
        ok(id, L(`${res.length - failed.length} of ${res.length} update(s) installed`, `${res.length - failed.length} av ${res.length} oppdatering(er) installert`), null, !failed.length);
        for (const f of failed) {
          if (f.autoSkipped && !f.manual) continue; // winget can never update it; it is skipped from now on
          todo.push({ title: (f.autoSkipped ? L('Update by hand: ', 'Oppdater manuelt: ') : L('Update failed: ', 'Oppdatering feilet: ')) + (f.title || f.id), detail: f.manual || f.reason || L('See Activity for details.', 'Se Aktivitet for detaljer.'), tab: 'updates' });
        }
        if (keys.some((k) => /^(wu|pacman):/.test(k)) && res.some((x) => x.ok)) restart = true;
      } else if (id === 'scan') {
        if (win) {
          const r = await deps.runFix('win.chkdsk');
          ok(id, deps.fixLabel('win.chkdsk'), r.note, !r.aborted && (r.code === 0 && !r.next));
          if (r.next) { todo.unshift({ title: deps.fixLabel(r.next), detail: r.note, fix: r.next }); restart = true; }
        }
        const h = await deps.health().catch(() => null);
        if (h) ok(id, L(`PC health: ${h.score}/100 (${h.label})`, `PC-helse: ${h.score}/100 (${h.label})`));
      }
    } catch (e) {
      ok(id, label, e.message, false);
      log(`⚠ ${label}: ${e.message}`);
    }
  }
  if (restart) todo.unshift({ title: L('Restart the PC', 'Start PC-en på nytt'), detail: L('Some updates or repairs finish during a restart.', 'Noen oppdateringer eller reparasjoner fullføres ved omstart.') });
  log(L(`✔ Do everything: finished. ${done.filter((d) => d.ok).length} of ${done.length} OK, ${todo.length} thing(s) for you.`, `✔ Gjør alt: ferdig. ${done.filter((d) => d.ok).length} av ${done.length} OK, ${todo.length} ting til deg.`));
  return { done, todo, restart, time: new Date().toISOString() };
}

module.exports = { runCheckup };
