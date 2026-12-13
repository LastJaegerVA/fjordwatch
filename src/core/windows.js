// Windows backend: winget, Windows Update, Event Log, System Restore,
// startup programs, firmware info, minidumps, AMD driver check and sensors.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, exists, ps, psJson, psElevated } = require('./run');
const { L } = require('./i18n');
const { parseMinidumpHeader } = require('./minidump');

const psq = (s) => "'" + String(s).replace(/'/g, "''") + "'"; // PowerShell single-quoted literal

// ---------- winget table parsing (language independent) ----------

// winget prints a table whose header words are translated on non-English
// Windows. We find the header as the line just above the "-----" rule and
// cut every row at the column start positions of that header.
function parseWingetTable(text) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.replace(/^.*\u001b\[[0-9;]*[A-Za-z]/, ''));
  const ruleIdx = lines.findIndex((l) => /^-{10,}\s*$/.test(l.trim()) && l.trim().length > 20);
  if (ruleIdx < 1) return [];
  const header = lines[ruleIdx - 1].replace(/^[\s\\|/-]+(?=\S)/, (m) => ' '.repeat(m.length));
  const starts = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(header))) starts.push(m.index);
  if (starts.length < 4) return [];
  const rows = [];
  for (let i = ruleIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    if (line.length < starts[2]) break;
    const cols = starts.map((s, k) => line.slice(s, k + 1 < starts.length ? starts[k + 1] : undefined).trim());
    const [name, id, version, available, source] = cols;
    if (!id || !available || /\s/.test(id)) continue;
    rows.push({ name, id, version, available, source: source || '' });
  }
  return rows;
}

// Skipping an app = a winget pin. "winget upgrade" leaves pinned apps out,
// and "winget pin remove" undoes it.
async function setAppSkipped(id, skip, log) {
  if (!/^[\w.+-]{1,128}$/.test(id)) throw new Error('Bad id');
  const r = await run('winget', ['pin', skip ? 'add' : 'remove', '--id', id, '--exact', '--accept-source-agreements', '--disable-interactivity'], { timeout: 120000 });
  log(r.code === 0 ? (skip ? L.t("Skipping {0} in app updates (winget pin).", "Hopper over {0} i appoppdateringer (winget pin).", [id]) : L.t("{0} is included in app updates again.", "{0} er med i appoppdateringer igjen.", [id])) : `winget pin: ${(r.stdout + r.stderr).trim().split('\n').pop()}`);
  return { code: r.code };
}

async function listSkippedApps() {
  if (!(await exists('winget'))) return [];
  const r = await run('winget', ['pin', 'list', '--accept-source-agreements', '--disable-interactivity'], { timeout: 120000 });
  return parseWingetTable(r.stdout).map((p) => ({ name: p.name, id: p.id }));
}

async function listAppUpdates() {
  if (!(await exists('winget'))) {
    return { available: false, note: L('winget (App Installer) is not installed. Get it from Microsoft Store.', 'winget (App Installer) er ikke installert. Hent det fra Microsoft Store.'), items: [] };
  }
  const r = await run('winget', ['upgrade', '--include-unknown', '--accept-source-agreements', '--disable-interactivity']);
  const items = parseWingetTable(r.stdout).map((p) => ({
    key: 'winget:' + p.id, kind: 'app', title: p.name, detail: `${p.version} → ${p.available}`, id: p.id,
  }));
  return { available: true, items };
}

// winget exit codes that need a plain explanation (see winget's returnCodes.md).
function wingetError(code) {
  const hex = '0x' + ((Number(code) >>> 0).toString(16).toUpperCase());
  const known = {
    '0x8A15002B': L('winget found no update it can install for this app. Usually the app updates itself (or through its own launcher), or winget cannot match the installed version.', 'winget fant ingen oppdatering den kan installere for denne appen. Som regel oppdaterer appen seg selv (eller via sin egen launcher), eller winget klarer ikke å matche den installerte versjonen.'),
    '0x8A150030': L('winget had to remove the old version first, and that failed. This is common for parts that another program keeps up to date, such as Epic Online Services (updated by the Epic Games Launcher).', 'winget måtte fjerne den gamle versjonen først, og det feilet. Dette er vanlig for deler som et annet program holder oppdatert, som Epic Online Services (oppdateres av Epic Games Launcher).'),
    '0x8A150114': L('This installer cannot update over an existing install. Use the app’s own updater, or uninstall the old version and install the new one.', 'Dette installasjonsprogrammet kan ikke oppdatere over en eksisterende installasjon. Bruk appens egen oppdatering, eller avinstaller den gamle versjonen og installer den nye.'),
  }[hex];
  return { hex, reason: known || null, skip: !!known, manual: hex === '0x8A150114' ? L('Update it with the app’s own updater instead (for Miniconda: run “conda update conda” in Anaconda Prompt).', 'Oppdater den med appens egen oppdatering i stedet (for Miniconda: kjør «conda update conda» i Anaconda Prompt).') : '' };
}

async function installAppUpdates(ids, log, onProgress = () => {}) {
  const results = [];
  for (const [i, id] of ids.entries()) {
    onProgress({ phase: 'install', n: i + 1, total: ids.length, item: id, label: L('Updating apps…', 'Oppdaterer apper…') });
    log(L.t("Updating {0} with winget…", "Oppdaterer {0} med winget…", [id]));
    const r = await run('winget', [
      'upgrade', '--id', id, '--exact', '--silent',
      '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity',
    ], { timeout: 30 * 60 * 1000 });
    const ok = r.code === 0;
    const err = ok ? null : wingetError(r.code);
    log(ok ? L.t("✔ {0} updated", "✔ {0} oppdatert", [id]) : L.t("✖ {0} failed ({1})", "✖ {0} feilet ({1})", [id, err.hex]) + (err.reason ? ': ' + err.reason : ''));
    // Codes that will fail every time: leave the app out of future updates (a winget pin,
    // undone under Updates → Skipped apps) instead of failing on every run.
    let autoSkipped = false;
    if (err && err.skip) {
      const pr = await setAppSkipped(id, true, log).catch(() => ({ code: -1 }));
      autoSkipped = pr.code === 0;
      if (autoSkipped) log(L.t("{0} is now skipped in app updates, because winget cannot update it. {1}", "{0} hoppes nå over i appoppdateringer, fordi winget ikke kan oppdatere den. {1}", [id, err.manual || '']).trim());
    }
    results.push({ id, title: id, ok, code: r.code, hex: err && err.hex, reason: err && err.reason, manual: err && err.manual, canSkip: !ok && !autoSkipped, autoSkipped });
  }
  // Some apps (Logitech G HUB, launchers) report success to winget but update themselves
  // afterwards in their own way, so winget keeps seeing the old version and offers the
  // same update forever. Check once more; anything still listed is skipped the same way.
  const okIds = results.filter((x) => x.ok).map((x) => x.id);
  if (okIds.length) {
    const after = await listAppUpdates().catch(() => ({ items: [] }));
    for (const id of stillListed(okIds, after.items)) {
      const pr = await setAppSkipped(id, true, log).catch(() => ({ code: -1 }));
      const res = results.find((x) => x.id === id);
      res.ok = false; res.selfUpdating = true; res.autoSkipped = pr.code === 0;
      res.reason = L('The installer finished, but winget still sees the old version. The app updates itself (open it and check its own settings for updates), so winget cannot keep track of it.', 'Installasjonen ble ferdig, men winget ser fortsatt den gamle versjonen. Appen oppdaterer seg selv (åpne den og se etter oppdateringer i dens egne innstillinger), så winget klarer ikke å holde styr på den.');
      res.manual = L('Check for updates inside the app itself.', 'Se etter oppdateringer inne i selve appen.');
      log(L.t("{0}: winget still sees the old version after updating, so it updates itself. Skipped in app updates from now on.", "{0}: winget ser fortsatt den gamle versjonen etter oppdatering, så den oppdaterer seg selv. Hoppes over i appoppdateringer fra nå av.", [id]));
    }
  }
  return results;
}

// Ids that were "updated" but are still offered for update right after.
function stillListed(ids, items) {
  const left = new Set((items || []).map((x) => x.id));
  return ids.filter((id) => left.has(id));
}

// ---------- Windows Update ----------

const WU_SEARCH = `
$s = New-Object -ComObject Microsoft.Update.Session
$res = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$res.Updates | ForEach-Object {
  [pscustomobject]@{
    Id = $_.Identity.UpdateID
    Title = $_.Title
    Type = $_.Type
    Manufacturer = $_.DriverManufacturer
    DriverDate = if ($_.Type -eq 2 -and $_.DriverVerDate) { ([datetime]$_.DriverVerDate).ToString('yyyy-MM-dd') } else { '' }
    RebootLikely = ($_.InstallationBehavior.RebootBehavior -ne 0)
    SizeMB = [math]::Round($_.MaxDownloadSize / 1MB, 1)
  }
} | ConvertTo-Json -Depth 3`;

async function listWindowsUpdates() {
  const rows = await psJson(WU_SEARCH, { timeout: 5 * 60 * 1000 });
  return rows.map((u) => ({
    key: 'wu:' + u.Id,
    kind: u.Type === 2 ? 'driver' : 'system',
    title: u.Title,
    detail: [u.Manufacturer, u.DriverDate, u.SizeMB ? `${u.SizeMB} MB` : '', u.RebootLikely ? L('may need restart', 'kan kreve omstart') : '']
      .filter(Boolean).join(' · '),
    id: u.Id,
  }));
}

async function installWindowsUpdates(ids, log) {
  if (!ids.length) return [];
  const list = ids.map((i) => `'${String(i).replace(/[^0-9a-fA-F-]/g, '')}'`).join(',');
  log(L.t("Installing {0} Windows Update item(s) — approve the administrator prompt…", "Installerer {0} Windows Update-element(er) — godkjenn administratorspørsmålet…", [ids.length]));
  const r = await psElevated(`
$want = @(${list})
$s = New-Object -ComObject Microsoft.Update.Session
$res = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=0")
$coll = New-Object -ComObject Microsoft.Update.UpdateColl
foreach ($u in $res.Updates) { if ($want -contains $u.Identity.UpdateID) { if (-not $u.EulaAccepted) { $u.AcceptEula() }; [void]$coll.Add($u) } }
if ($coll.Count -gt 0) {
  $dl = $s.CreateUpdateDownloader(); $dl.Updates = $coll; [void]$dl.Download()
  $inst = $s.CreateUpdateInstaller(); $inst.Updates = $coll
  $r = $inst.Install()
  for ($i = 0; $i -lt $coll.Count; $i++) { "RESULT|$($coll.Item($i).Identity.UpdateID)|$($r.GetUpdateResult($i).ResultCode)|$($coll.Item($i).Title)" }
  "REBOOT|$($r.RebootRequired)"
}`, { timeout: 90 * 60 * 1000 });
  const results = [];
  let reboot = false;
  for (const line of r.stdout.split(/\r?\n/)) {
    const p = line.trim().split('|');
    if (p[0] === 'RESULT') results.push({ id: p[1], title: p.slice(3).join('|'), ok: p[2] === '2' || p[2] === '3', code: Number(p[2]) });
    if (p[0] === 'REBOOT') reboot = p[1] === 'True';
  }
  if (r.code === 1223) log(L('✖ Administrator permission was not granted.', '✖ Administratortillatelse ble ikke gitt.'));
  for (const x of results) log(x.ok ? `✔ ${x.title}` : L.t("✖ Failed: {0} (result {1})", "✖ Feilet: {0} (resultat {1})", [x.title, x.code]));
  if (reboot) log(L('ℹ Restart Windows to finish installing.', 'ℹ Start Windows på nytt for å fullføre installasjonen.'));
  return results.length ? results : ids.map((id) => ({ id, title: id, ok: false, code: r.code }));
}

// ---------- update history (for the timeline and weekly report) ----------

async function getUpdateHistory(days) {
  const d = Math.max(1, Math.min(180, Number(days) || 30));
  const rows = await psJson(`
$since = (Get-Date).AddDays(-${d})
$out = @()
try {
  $se = (New-Object -ComObject Microsoft.Update.Session).CreateUpdateSearcher()
  $n = $se.GetTotalHistoryCount()
  if ($n -gt 0) {
    foreach ($h in $se.QueryHistory(0, [math]::Min($n, 300))) {
      if ($h.Date -lt $since.ToUniversalTime() -or -not $h.Title) { continue }
      $out += [pscustomobject]@{ time = [datetime]::SpecifyKind($h.Date, 'Utc').ToString('o'); title = $h.Title; ok = ($h.ResultCode -eq 2 -or $h.ResultCode -eq 3); source = 'Windows Update' }
    }
  }
} catch {}
Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-UserPnp'; Id=20001; StartTime=$since } -MaxEvents 100 -ErrorAction SilentlyContinue | ForEach-Object {
  $first = ([string]$_.Message).Split([char]10)[0].Trim()
  $out += [pscustomobject]@{ time = $_.TimeCreated.ToUniversalTime().ToString('o'); title = $first; ok = $true; source = 'Driver install' }
}
$out | ConvertTo-Json`, { timeout: 3 * 60 * 1000 }).catch(() => []);
  return rows.map((r) => ({
    time: r.time,
    kind: /driver/i.test(r.source + ' ' + r.title) ? 'driver' : 'update',
    title: r.title,
    ok: r.ok,
  }));
}

// ---------- system overview ----------

async function getOverview() {
  const info = (await psJson(`
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpus = Get-CimInstance Win32_VideoController | ForEach-Object { [pscustomobject]@{ Name=$_.Name; Driver=$_.DriverVersion; Date= if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { '' } } }
$disks = Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Name=$_.FriendlyName; Health=[string]$_.HealthStatus; Type=[string]$_.MediaType; SizeGB=[math]::Round($_.Size/1GB) } }
$sys = Get-PSDrive -Name ($env:SystemDrive.TrimEnd(':'))
[pscustomobject]@{
  OS = "$($os.Caption) $($os.DisplayVersion) (build $($os.BuildNumber))"
  CPU = $cpu.Name.Trim()
  RAMGB = [math]::Round($os.TotalVisibleMemorySize/1MB)
  FreeRAMGB = [math]::Round($os.FreePhysicalMemory/1MB,1)
  UptimeH = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours,1)
  GPUs = @($gpus)
  Disks = @($disks)
  SysFreeGB = [math]::Round($sys.Free/1GB,1)
  SysUsedGB = [math]::Round($sys.Used/1GB,1)
}| ConvertTo-Json -Depth 4`).catch(() => []))[0] || {};
  const gpus = (info.GPUs || []).map((g) => ({
    name: g.Name,
    driver: g.Driver + (g.Date ? ` (${g.Date})` : ''),
    note: /AMD|Radeon/i.test(g.Name)
      ? L('AMD Adrenalin drivers are not on Windows Update. See the driver check on the Updates tab.', 'AMD Adrenalin-drivere finnes ikke i Windows Update. Se driversjekken under Oppdateringer.')
      : '',
  }));
  const total = info.SysFreeGB + info.SysUsedGB;
  const freePct = total ? info.SysFreeGB / total : 1;
  const unhealthy = (info.Disks || []).filter((d) => d.Health !== 'Healthy');
  return {
    platform: 'windows',
    rows: [
      [L('System', 'System'), info.OS],
      [L('Processor', 'Prosessor'), info.CPU],
      [L('Memory', 'Minne'), L.t("{0} GB ({1} GB free)", "{0} GB ({1} GB ledig)", [info.RAMGB, info.FreeRAMGB])],
      [L('Uptime', 'Oppetid'), L.t("{0} hours", "{0} timer", [info.UptimeH])],
      [L('System drive', 'Systemdisk'), L.t("{0} GB free of {1} GB", "{0} GB ledig av {1} GB", [info.SysFreeGB, Math.round(total)])],
    ],
    gpus,
    disks: (info.Disks || []).map((d) => ({ name: d.Name, detail: `${d.Type}, ${d.SizeGB} GB`, health: d.Health, ok: d.Health === 'Healthy' })),
    sensors: [],
    freePct,
    diskProblem: unhealthy.length > 0,
    warnings: [
      ...(freePct < 0.1 ? [L('System drive is almost full (under 10 % free). Try “Clean temporary files”.', 'Systemdisken er nesten full (under 10 % ledig). Prøv «Rydd midlertidige filer».')] : []),
      ...(info.UptimeH > 24 * 14 ? [L('Windows has not restarted in over two weeks; some updates only finish after a restart.', 'Windows har ikke startet på nytt på over to uker; noen oppdateringer fullføres først etter omstart.')] : []),
      ...unhealthy.map((d) => L.t("Disk “{0}” reports health: {1}. Back up your files.", "Disken «{0}» rapporterer helse: {1}. Ta sikkerhetskopi av filene dine.", [d.Name, d.Health])),
    ],
  };
}

// ---------- startup programs ----------

const STARTUP_DEFS = `
$defs = @(
  @{Scope='HKCU'; Run='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; Appr='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; Kind='reg'},
  @{Scope='HKLM'; Run='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; Appr='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'; Kind='reg'},
  @{Scope='HKLM32'; Run='HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; Appr='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'; Kind='reg'},
  @{Scope='UserFolder'; Run=[Environment]::GetFolderPath('Startup'); Appr='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'; Kind='dir'},
  @{Scope='CommonFolder'; Run=[Environment]::GetFolderPath('CommonStartup'); Appr='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder'; Kind='dir'}
)`;

async function listStartup() {
  const rows = await psJson(`${STARTUP_DEFS}
$items = @()
foreach ($d in $defs) {
  $names = @{}
  if ($d.Kind -eq 'reg') {
    $k = Get-Item $d.Run -ErrorAction SilentlyContinue
    if ($k) { foreach ($n in $k.GetValueNames()) { if ($n) { $names[$n] = [string]$k.GetValue($n) } } }
  } else {
    Get-ChildItem $d.Run -File -ErrorAction SilentlyContinue | Where-Object Name -ne 'desktop.ini' | ForEach-Object { $names[$_.Name] = $_.FullName }
  }
  $a = Get-Item $d.Appr -ErrorAction SilentlyContinue
  foreach ($n in $names.Keys) {
    $v = $null; if ($a) { $v = $a.GetValue($n) }
    $items += [pscustomobject]@{ scope=$d.Scope; name=$n; command=$names[$n]; enabled=(-not ($v -and ($v[0] % 2 -eq 1))) }
  }
}
$items | ConvertTo-Json`).catch(() => []);
  return rows.map((r) => ({
    id: `${r.scope}|${r.name}`,
    name: String(r.name).replace(/\.lnk$/i, ''),
    detail: r.command,
    enabled: !!r.enabled,
    admin: !/^(HKCU|UserFolder)$/.test(r.scope),
  }));
}

async function setStartup(id, enabled) {
  const [scope, ...rest] = String(id).split('|');
  const name = rest.join('|');
  if (!/^(HKCU|HKLM|HKLM32|UserFolder|CommonFolder)$/.test(scope) || !name) throw new Error('Invalid startup item');
  const script = `${STARTUP_DEFS}
$d = $defs | Where-Object Scope -eq ${psq(scope)}
if (-not (Test-Path $d.Appr)) { New-Item -Path $d.Appr -Force | Out-Null }
$bytes = [byte[]](${enabled ? 2 : 3},0,0,0,0,0,0,0,0,0,0,0)
New-ItemProperty -Path $d.Appr -Name ${psq(name)} -PropertyType Binary -Value $bytes -Force | Out-Null
'OK'`;
  const admin = !/^(HKCU|UserFolder)$/.test(scope);
  const r = admin ? await psElevated(script) : await ps(script);
  if (!/OK/.test(r.stdout)) throw new Error((r.stderr || r.stdout || 'Failed').trim().slice(0, 300));
  return true;
}

// ---------- firmware ----------

async function getFirmware() {
  const f = (await psJson(`
$b = Get-CimInstance Win32_BIOS
$m = Get-CimInstance Win32_BaseBoard
$d = Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ Name=$_.FriendlyName; Fw=$_.FirmwareVersion } }
[pscustomobject]@{ Board = "$($m.Manufacturer) $($m.Product)"; Bios = $b.SMBIOSBIOSVersion; BiosDate = if ($b.ReleaseDate) { $b.ReleaseDate.ToString('yyyy-MM-dd') } else { '' }; Disks = @($d) } | ConvertTo-Json -Depth 3`).catch(() => []))[0] || {};
  const ageDays = f.BiosDate ? (Date.now() - new Date(f.BiosDate).getTime()) / 864e5 : 0;
  const items = [{
    name: L('Motherboard BIOS', 'Hovedkort-BIOS'),
    current: `${f.Bios}${f.BiosDate ? ' (' + f.BiosDate + ')' : ''}`,
    device: (f.Board || '').trim(),
    latest: null,
    note: ageDays > 365
      ? L('This BIOS is over a year old. Check the manufacturer’s support page; BIOS updates often fix stability and memory issues on new CPUs.', 'Denne BIOS-en er over ett år gammel. Sjekk produsentens supportside; BIOS-oppdateringer fikser ofte stabilitets- og minneproblemer på nye prosessorer.')
      : L('Check the manufacturer’s support page now and then for new versions.', 'Sjekk produsentens supportside av og til for nye versjoner.'),
    url: 'https://www.google.com/search?q=' + encodeURIComponent((f.Board || '').trim() + ' BIOS download'),
    outdated: ageDays > 365,
  }];
  for (const d of f.Disks || []) {
    items.push({
      name: L('Disk firmware', 'Diskfastvare'), device: d.Name, current: d.Fw, latest: null,
      note: L('Use the drive maker’s tool (e.g. Samsung Magician, WD Dashboard) to check for firmware updates.', 'Bruk diskprodusentens verktøy (f.eks. Samsung Magician, WD Dashboard) for å se etter fastvareoppdateringer.'),
      url: 'https://www.google.com/search?q=' + encodeURIComponent(d.Name + ' firmware update'),
    });
  }
  return { items, note: L('Firmware is never flashed automatically. Fjordwatch only tells you what you have.', 'Fastvare flashes aldri automatisk. Fjordwatch viser bare hva du har.') };
}

// ---------- AMD driver check ----------

const AMD_PAGE = 'https://www.amd.com/en/support/download/drivers.html';

async function getAmdDriverStatus(fetchText) {
  const g = (await psJson(`
$v = $null
foreach ($p in 'HKLM:\\SOFTWARE\\AMD\\CN', 'HKLM:\\SOFTWARE\\ATI Technologies\\Install') {
  $k = Get-ItemProperty $p -ErrorAction SilentlyContinue
  if ($k.RadeonSoftwareVersion) { $v = $k.RadeonSoftwareVersion; break }
}
$gpu = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'AMD|Radeon' } | Select-Object -First 1
[pscustomobject]@{ Adrenalin = $v; Gpu = $gpu.Name; Driver = $gpu.DriverVersion } | ConvertTo-Json`).catch(() => []))[0] || {};
  if (!g || !g.Gpu) return null;
  let latest = null;
  try {
    // AMD's release-notes index lists the newest Adrenalin versions.
    const html = await fetchText('https://www.amd.com/en/resources/support-articles/release-notes.html');
    const vers = [...html.matchAll(/RN-RAD-WIN-(\d{2})-(\d{1,2})-(\d{1,2})/g)].map((m) => [m[1], m[2], m[3]].map(Number));
    vers.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
    if (vers.length) latest = vers[0].join('.');
  } catch {}
  const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  const installed = g.Adrenalin || null;
  return {
    gpu: g.Gpu,
    installed: installed || L('unknown', 'ukjent'),
    driver: g.Driver,
    latest,
    outdated: !!(installed && latest && cmp(installed, latest) < 0),
    url: AMD_PAGE,
    note: latest ? '' : L('Could not read the newest version from amd.com. Open the AMD page to check.', 'Klarte ikke å lese nyeste versjon fra amd.com. Åpne AMD-siden for å sjekke.'),
  };
}

// ---------- crash and error events ----------

async function getEvents(days) {
  const d = Math.max(1, Math.min(90, Number(days) || 7));
  return psJson(`
$since = (Get-Date).AddDays(-${d})
$ev = @()
$ev += Get-WinEvent -FilterHashtable @{ LogName='System'; Level=1,2; StartTime=$since } -MaxEvents 400 -ErrorAction SilentlyContinue
$ev += Get-WinEvent -FilterHashtable @{ LogName='Application'; Level=1,2; StartTime=$since } -MaxEvents 400 -ErrorAction SilentlyContinue
$ev += Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-WHEA-Logger'; StartTime=$since } -MaxEvents 200 -ErrorAction SilentlyContinue
$ev | Sort-Object RecordId, LogName -Unique | ForEach-Object {
  $msg = [string]$_.Message
  [pscustomobject]@{
    time = $_.TimeCreated.ToUniversalTime().ToString('o')
    source = $_.ProviderName
    id = $_.Id
    level = $_.Level
    log = $_.LogName
    props = @($_.Properties | Select-Object -First 14 | ForEach-Object { [string]$_.Value })
    message = if ($msg.Length -gt 600) { $msg.Substring(0,600) } else { $msg }
  }
} | ConvertTo-Json -Depth 3`, { timeout: 2 * 60 * 1000 });
}

// ---------- restore points ----------

async function createRestorePoint(description, log) {
  log(L('Creating a System Restore point — approve the administrator prompt…', 'Lager et gjenopprettingspunkt — godkjenn administratorspørsmålet…'));
  const desc = String(description).replace(/[^\w .:-]/g, '').slice(0, 60);
  const r = await psElevated(`
New-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\SystemRestore' -Name 'SystemRestorePointCreationFrequency' -PropertyType DWord -Value 0 -Force | Out-Null
Enable-ComputerRestore -Drive "$env:SystemDrive\\" -ErrorAction SilentlyContinue
$before = (Get-ComputerRestorePoint -ErrorAction SilentlyContinue | Measure-Object).Count
Checkpoint-Computer -Description 'Fjordwatch: ${desc}' -RestorePointType 'MODIFY_SETTINGS'
$all = @(Get-ComputerRestorePoint -ErrorAction SilentlyContinue)
if ($all.Count -gt $before) { 'RP_OK|' + ($all | Sort-Object SequenceNumber | Select-Object -Last 1).SequenceNumber } else { 'RP_FAIL' }`);
  const ok = /RP_OK/.test(r.stdout);
  const id = (r.stdout.match(/RP_OK\|(\d+)/) || [])[1] || null;
  log(ok ? L('✔ Restore point created', '✔ Gjenopprettingspunkt laget') : L('✖ Could not create a restore point', '✖ Klarte ikke å lage gjenopprettingspunkt') + (r.code === 1223 ? L(' (permission declined)', ' (tillatelse avslått)') : ''));
  return { ok, method: 'System Restore', id };
}

async function listRestorePoints() {
  const r = await psElevated(`Get-ComputerRestorePoint | ForEach-Object { "RP|$($_.SequenceNumber)|$([Management.ManagementDateTimeConverter]::ToDateTime($_.CreationTime).ToUniversalTime().ToString('o'))|$($_.Description)" }`);
  if (r.code === 1223) throw new Error(L('Administrator permission was not granted.', 'Administratortillatelse ble ikke gitt.'));
  return r.stdout.split(/\r?\n/).map((l) => l.trim().split('|')).filter((p) => p[0] === 'RP').map((p) => ({
    id: p[1], time: p[2], description: p.slice(3).join('|'), mine: /^Fjordwatch/.test(p.slice(3).join('|')),
  })).reverse();
}

async function rollback(id, log) {
  const n = parseInt(id, 10);
  if (!n) throw new Error('Invalid restore point');
  log(L.t("Restoring Windows to restore point #{0}. The PC will restart…", "Gjenoppretter Windows til punkt #{0}. PC-en starter på nytt…", [n]));
  const r = await psElevated(`Restore-Computer -RestorePoint ${n} -Confirm:$false`);
  return { code: r.code };
}

// ---------- minidumps ----------

function findMinidumpsScript(outDir) {
  return `
$dst = ${psq(outDir)}
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$dumps = Get-ChildItem "$env:SystemRoot\\Minidump\\*.dmp" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 8
foreach ($f in $dumps) { Copy-Item $f.FullName -Destination $dst -Force; "DUMP|$($f.Name)|$($f.LastWriteTime.ToUniversalTime().ToString('o'))" }
$cdb = $null
$cands = @("\${env:ProgramFiles(x86)}\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe", "$env:ProgramFiles\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe")
$pkg = Get-AppxPackage -AllUsers Microsoft.WinDbg -ErrorAction SilentlyContinue | Select-Object -First 1
if ($pkg) { $cands += (Join-Path $pkg.InstallLocation 'amd64\\cdb.exe') }
foreach ($c in $cands) { if (Test-Path $c) { $cdb = $c; break } }
if ($cdb) {
  "CDB|$cdb"
  New-Item -ItemType Directory -Force -Path "$env:SystemDrive\\symbols" | Out-Null
  foreach ($f in $dumps | Select-Object -First 5) {
    "BEGIN|$($f.Name)"
    & $cdb -z $f.FullName -y "srv*$env:SystemDrive\\symbols*https://msdl.microsoft.com/download/symbols" -c "!analyze -v; q" 2>&1 | Select-String -Pattern '^(MODULE_NAME|IMAGE_NAME|PROCESS_NAME|FAILURE_BUCKET_ID|BUGCHECK_CODE|SYMBOL_NAME):' | ForEach-Object { $_.Line }
    "END|$($f.Name)"
  }
}`;
}

async function readMinidumps(log) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fjordwatch-dumps-'));
  log(L('Reading crash dumps — approve the administrator prompt. With WinDbg installed this can take a few minutes the first time.', 'Leser krasjdumper — godkjenn administratorspørsmålet. Med WinDbg installert kan dette ta noen minutter første gang.'));
  const r = await psElevated(findMinidumpsScript(dir), { timeout: 30 * 60 * 1000 });
  if (r.code === 1223) throw new Error(L('Administrator permission was not granted.', 'Administratortillatelse ble ikke gitt.'));
  const dumps = [];
  const analysis = {};
  let current = null;
  let hasDebugger = false;
  for (const raw of r.stdout.split(/\r?\n/)) {
    const line = raw.trim();
    const p = line.split('|');
    if (p[0] === 'DUMP') dumps.push({ file: p[1], time: p[2] });
    else if (p[0] === 'CDB') hasDebugger = true;
    else if (p[0] === 'BEGIN') { current = p[1]; analysis[current] = {}; }
    else if (p[0] === 'END') current = null;
    else if (current) {
      const m = line.match(/^(\w+):\s*(.+)$/);
      if (m && !analysis[current][m[1]]) analysis[current][m[1]] = m[2].trim();
    }
  }
  const out = dumps.map((d) => {
    let header = null;
    try { header = parseMinidumpHeader(fs.readFileSync(path.join(dir, d.file))); } catch {}
    const a = analysis[d.file] || {};
    return {
      file: d.file,
      time: d.time,
      bugcheck: header ? header.codeHex : (a.BUGCHECK_CODE || '?'),
      bugcheckName: header ? header.name : '',
      params: header ? header.params : [],
      driver: a.IMAGE_NAME || a.MODULE_NAME || null,
      process: a.PROCESS_NAME || null,
      bucket: a.FAILURE_BUCKET_ID || null,
    };
  });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  return {
    dumps: out,
    hasDebugger,
    note: hasDebugger ? '' : L('Install WinDbg to see which driver caused each crash. Without it, Fjordwatch only reads the crash code.', 'Installer WinDbg for å se hvilken driver som forårsaket hver krasj. Uten det leser Fjordwatch bare krasjkoden.'),
  };
}

// ---------- sensors (via LibreHardwareMonitor's web server, if running) ----------

async function sampleSensors(fetchJson) {
  try {
    const data = await fetchJson('http://127.0.0.1:8085/data.json');
    const out = [];
    const walk = (node, parents) => {
      const name = node.Text || '';
      if (node.Type === 'Temperature' || (/°C/.test(node.Value || '') && !(node.Children || []).length)) {
        const v = parseFloat(String(node.Value).replace(',', '.'));
        if (!isNaN(v)) out.push({ name: `${parents.slice(-2).join(' ')} ${name}`.trim(), value: Math.round(v), unit: '°C' });
      }
      for (const c of node.Children || []) walk(c, (node.Type || node.Children) && name ? [...parents, name] : parents);
    };
    walk(data, []);
    const keep = out.filter((s) => /CPU|Tctl|Tdie|Core|GPU|Hot Spot|Junction|Memory|Composite/i.test(s.name));
    return { sensors: keep.slice(0, 16), source: 'LibreHardwareMonitor' };
  } catch {
    return {
      sensors: [],
      source: null,
      note: L('Temperatures are off. Click “Turn on” above (or on the Hardware tab): Fjordwatch sets up its built-in sensor helper with one administrator prompt.', 'Temperaturer er av. Klikk «Slå på» over (eller under Maskinvare): Fjordwatch setter opp den innebygde sensor-hjelperen med ett administratorspørsmål.'),
    };
  }
}

// ---------- wake / boot times (pattern detection) ----------

async function getWakeBoots(days) {
  const d = Math.max(1, Math.min(90, Number(days) || 14));
  const rows = await psJson(`
$since = (Get-Date).AddDays(-${d})
$o = @()
Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Power-Troubleshooter'; Id=1; StartTime=$since } -MaxEvents 300 -ErrorAction SilentlyContinue | ForEach-Object { $o += [pscustomobject]@{ k='wake'; t=$_.TimeCreated.ToUniversalTime().ToString('o') } }
Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Kernel-General'; Id=12; StartTime=$since } -MaxEvents 300 -ErrorAction SilentlyContinue | ForEach-Object { $o += [pscustomobject]@{ k='boot'; t=$_.TimeCreated.ToUniversalTime().ToString('o') } }
$o | ConvertTo-Json`).catch(() => []);
  return { wakes: rows.filter((r) => r.k === 'wake').map((r) => r.t), boots: rows.filter((r) => r.k === 'boot').map((r) => r.t) };
}

// ---------- disk wear ----------

async function readDiskWear() {
  const r = await psElevated(`
Get-PhysicalDisk | ForEach-Object {
  $c = $_ | Get-StorageReliabilityCounter -ErrorAction SilentlyContinue
  'DISK|' + $_.SerialNumber + '|' + $_.FriendlyName + '|' + [string]$_.MediaType + '|' + [string]$_.HealthStatus + '|' + $c.Wear + '|' + $c.Temperature + '|' + $c.PowerOnHours + '|' + $c.ReadErrorsUncorrected + '|' + [math]::Round($_.Size/1GB)
}`);
  if (r.code === 1223) throw new Error(L('Administrator permission was not granted.', 'Administratortillatelse ble ikke gitt.'));
  return r.stdout.split(/\r?\n/).map((l) => l.trim().split('|')).filter((p) => p[0] === 'DISK').map((p) => ({
    id: (p[1] || p[2]).trim(), name: p[2], type: p[3], health: p[4],
    wearPct: p[5] === '' ? null : Number(p[5]),
    tempC: p[6] === '' ? null : Number(p[6]),
    powerOnHours: p[7] === '' ? null : Number(p[7]),
    mediaErrors: p[8] === '' ? null : Number(p[8]),
    writtenTB: null, sizeGB: Number(p[9]) || null,
    ok: p[4] === 'Healthy',
  }));
}

// ---------- driver blocklist (hide Windows Update items) ----------

async function setUpdateHidden(updateId, hidden, log) {
  const id = String(updateId).replace(/[^0-9a-fA-F-]/g, '');
  if (!id) throw new Error('Invalid update');
  const r = await psElevated(`
$s = New-Object -ComObject Microsoft.Update.Session
$res = $s.CreateUpdateSearcher().Search("IsInstalled=0")
$n = 0
foreach ($u in $res.Updates) { if ($u.Identity.UpdateID -eq '${id}') { $u.IsHidden = $${hidden ? 'true' : 'false'}; $n++; 'TITLE|' + $u.Title } }
if ($n -gt 0) { 'HIDE_OK' } else { 'HIDE_NOTFOUND' }`);
  if (r.code === 1223) throw new Error(L('Administrator permission was not granted.', 'Administratortillatelse ble ikke gitt.'));
  if (!/HIDE_OK/.test(r.stdout)) throw new Error(L('That update was not found any more.', 'Fant ikke den oppdateringen lenger.'));
  const title = ((r.stdout.match(/TITLE\|(.+)/) || [])[1] || id).trim();
  log(hidden ? L.t("✔ Blocked: {0}. Windows Update will not install it.", "✔ Blokkert: {0}. Windows Update vil ikke installere den.", [title]) : L.t("✔ Unblocked: {0}", "✔ Blokkering opphevet: {0}", [title]));
  return { title };
}

async function listHiddenUpdates() {
  const rows = await psJson(`
$s = New-Object -ComObject Microsoft.Update.Session
$res = $s.CreateUpdateSearcher().Search("IsInstalled=0 and IsHidden=1")
$res.Updates | ForEach-Object { [pscustomobject]@{ Id = $_.Identity.UpdateID; Title = $_.Title; Type = $_.Type } } | ConvertTo-Json`, { timeout: 5 * 60 * 1000 }).catch(() => []);
  return rows.map((u) => ({ id: u.Id, title: u.Title, kind: u.Type === 2 ? 'driver' : 'system' }));
}

// ---------- running processes (game mode) ----------

async function processPaths() {
  const r = await ps('Get-Process | Where-Object { $_.Path } | ForEach-Object { $_.Path }', { timeout: 20000 });
  return r.stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
}

// ---------- LibreHardwareMonitor setup ----------
// LHM has no command-line options; its settings live in LibreHardwareMonitor.config
// next to the exe (runWebServerMenuItem, listenerPort, …). It needs administrator
// rights to read sensors, so it is started by a logon task with highest privileges.
// The copy bundled with Fjordwatch (resources/lhm), if any.
function bundledLhm() {
  const dirs = [process.resourcesPath && path.join(process.resourcesPath, 'lhm'), path.join(__dirname, '..', '..', 'vendor', 'lhm')].filter(Boolean);
  return dirs.find((d) => fs.existsSync(path.join(d, 'LibreHardwareMonitor.exe'))) || null;
}
const readVer = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
const LHM_DEST = () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Fjordwatch', 'LibreHardwareMonitor');

// running: web server answers. needsSetup: not running, or the bundled copy is newer than the installed one.
async function lhmStatus() {
  let running = false;
  try { const r = await fetch('http://127.0.0.1:8085/data.json', { signal: AbortSignal.timeout(2500) }); running = r.ok; } catch {}
  const b = bundledLhm();
  const bundledVersion = b ? readVer(path.join(b, 'VERSION')) : null;
  const installedVersion = readVer(path.join(LHM_DEST(), 'VERSION'));
  return { running, bundled: !!b, bundledVersion, installedVersion, needsSetup: !running || (!!bundledVersion && !!installedVersion && bundledVersion !== installedVersion) };
}

const LHM_FIND = `
$p = Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Select-Object -First 1
$exe = if ($p -and $p.Path) { $p.Path } else { $null }
if (-not $exe) {
  $roots = @("$env:ProgramFiles\\Fjordwatch\\LibreHardwareMonitor", "$env:LOCALAPPDATA\\Microsoft\\WinGet\\Packages", "$env:ProgramFiles\\LibreHardwareMonitor", "\${env:ProgramFiles(x86)}\\LibreHardwareMonitor", "$env:USERPROFILE\\Downloads", "$env:USERPROFILE\\Desktop", "C:\\Tools")
  foreach ($r in $roots) { if (-not (Test-Path $r)) { continue }; $f = Get-ChildItem $r -Recurse -Depth 4 -Filter LibreHardwareMonitor.exe -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { $exe = $f.FullName; break } }
}`;

async function lhmFind() {
  const r = await ps(`${LHM_FIND}
if ($exe) { $exe }`, { timeout: 60000 });
  return r.stdout.trim().split('\n').pop().trim() || null;
}

const LHM_TASK = 'Fjordwatch - LibreHardwareMonitor';
async function lhmSetup(log) {
  log(L('Setting up LibreHardwareMonitor — approve the administrator prompt…', 'Setter opp LibreHardwareMonitor — godkjenn administratorspørsmålet…'));
  const src = (bundledLhm() || '').replace(/'/g, "''");
  const r = await psElevated(`
Stop-ScheduledTask -TaskName '${LHM_TASK}' -ErrorAction SilentlyContinue
Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 800
$src = '${src}'
$exe = $null
if ($src -and (Test-Path (Join-Path $src 'LibreHardwareMonitor.exe'))) {
  # Copy the bundled version to Program Files (only administrators can change it there,
  # which matters because it runs with administrator rights). Its settings file is kept.
  $dest = Join-Path $env:ProgramFiles 'Fjordwatch\\LibreHardwareMonitor'
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Copy-Item -Path (Join-Path $src '*') -Destination $dest -Recurse -Force
  $exe = Join-Path $dest 'LibreHardwareMonitor.exe'
  'Copied the bundled LibreHardwareMonitor to ' + $dest
} else {
${LHM_FIND}
}
if (-not $exe) { 'LibreHardwareMonitor.exe was not found.'; exit 2 }
$dir = Split-Path $exe
$cfg = Join-Path $dir 'LibreHardwareMonitor.config'
$x = New-Object System.Xml.XmlDocument
if (Test-Path $cfg) { try { $x.Load($cfg) } catch { $x.LoadXml('<?xml version="1.0" encoding="utf-8"?><configuration><appSettings /></configuration>') } } else { $x.LoadXml('<?xml version="1.0" encoding="utf-8"?><configuration><appSettings /></configuration>') }
$as = $x.SelectSingleNode('/configuration/appSettings')
if (-not $as) { $c = $x.SelectSingleNode('/configuration'); if (-not $c) { $c = $x.AppendChild($x.CreateElement('configuration')) }; $as = $c.AppendChild($x.CreateElement('appSettings')) }
function Set-Opt($k, $v) { $n = $as.SelectSingleNode("add[@key='$k']"); if (-not $n) { $n = $as.AppendChild($x.CreateElement('add')); [void]$n.SetAttribute('key', $k) }; [void]$n.SetAttribute('value', $v) }
Set-Opt 'runWebServerMenuItem' 'true'
Set-Opt 'listenerPort' '8085'
Set-Opt 'listenerIp' '127.0.0.1'
Set-Opt 'startMinMenuItem' 'true'
Set-Opt 'minTrayMenuItem' 'true'
Set-Opt 'minCloseMenuItem' 'true'
$x.Save($cfg)
'Settings saved: ' + $cfg
# LibreHardwareMonitor 0.9.5+ reads sensors through the PawnIO driver. If it is missing it
# shows a blocking "install PawnIO?" box on start, so its web server never starts.
# Install the copy that ships inside LibreHardwareMonitor.exe silently first.
$pv = $null
foreach ($view in 'Registry64', 'Registry32') {
  try { $k = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', $view).OpenSubKey('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO'); if ($k) { $pv = [string]$k.GetValue('DisplayVersion') } } catch {}
  if ($pv) { break }
}
$needPawn = -not $pv
if ($pv) { try { $needPawn = ([version]$pv) -lt [version]'2.0.0.0' } catch {} }
if ($needPawn) {
  try {
    $asm = [Reflection.Assembly]::LoadFile($exe)
    $res = $asm.GetManifestResourceNames() | Where-Object { $_ -like '*PawnIO_setup.exe' } | Select-Object -First 1
    if ($res) {
      $tmp = Join-Path $env:TEMP ('PawnIO_setup_' + [guid]::NewGuid().ToString('N') + '.exe')
      $in = $asm.GetManifestResourceStream($res); $out = [IO.File]::Create($tmp); $in.CopyTo($out); $out.Close(); $in.Close()
      $pp = Start-Process -FilePath $tmp -ArgumentList '-install', '-silent' -Wait -PassThru
      Remove-Item $tmp -Force -ErrorAction SilentlyContinue
      'PawnIO sensor driver installed (code ' + $pp.ExitCode + ')'
    } else { 'PawnIO installer not found inside LibreHardwareMonitor.exe' }
  } catch { 'Could not install PawnIO: ' + $_.Exception.Message }
} else { 'PawnIO driver already installed (' + $pv + ')' }
$action = New-ScheduledTaskAction -Execute $exe -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive -RunLevel Highest
$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName '${LHM_TASK}' -Action $action -Trigger $trigger -Principal $principal -Settings $set -Force | Out-Null
'Starts with Windows (task: ${LHM_TASK})'
# Some sensor groups can hang LibreHardwareMonitor while it starts on some PCs (USB/HID
# devices, memory SPD, PSUs). Try a safe set first, then smaller sets, until its web server answers.
$profiles = @(
  @{ name = 'CPU, GPU, motherboard, disks'; off = @('ramMenuItem', 'psuMenuItem', 'nicMenuItem', 'batteryMenuItem', 'fanControllerMenuItem', 'powerMonitorMenuItem'); usbOff = $true },
  @{ name = 'CPU, GPU, motherboard'; off = @('ramMenuItem', 'psuMenuItem', 'nicMenuItem', 'batteryMenuItem', 'fanControllerMenuItem', 'powerMonitorMenuItem', 'hddMenuItem'); usbOff = $true },
  @{ name = 'CPU and GPU only'; off = @('ramMenuItem', 'psuMenuItem', 'nicMenuItem', 'batteryMenuItem', 'fanControllerMenuItem', 'powerMonitorMenuItem', 'hddMenuItem', 'mainboardMenuItem'); usbOff = $true }
)
$ok = $false
foreach ($pr in $profiles) {
  Stop-ScheduledTask -TaskName '${LHM_TASK}' -ErrorAction SilentlyContinue
  Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  $x = New-Object System.Xml.XmlDocument; $x.Load($cfg); $as = $x.SelectSingleNode('/configuration/appSettings')
  foreach ($k in @('cpuMenuItem', 'gpuMenuItem', 'mainboardMenuItem', 'hddMenuItem')) { Set-Opt $k 'true' }
  foreach ($k in $pr.off) { Set-Opt $k 'false' }
  Set-Opt 'excludeUsbDevicesItem' ($(if ($pr.usbOff) { 'true' } else { 'false' }))
  Set-Opt 'gadgetMenuItem' 'false'
  $x.Save($cfg)
  Start-ScheduledTask -TaskName '${LHM_TASK}'
  for ($i = 0; $i -lt 45 -and -not $ok; $i++) { Start-Sleep -Seconds 1; try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:8085/data.json'; $ok = $true } catch {} }
  if ($ok) { 'Sensor web server is running on port 8085 (' + $pr.name + ').'; break } else { 'No answer with: ' + $pr.name }
}
if (-not $ok) {
  Stop-ScheduledTask -TaskName '${LHM_TASK}' -ErrorAction SilentlyContinue
  Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  'LibreHardwareMonitor did not start its web server.'; exit 3
}`, { timeout: 10 * 60 * 1000 });
  log(r.code === 0 ? L('✔ LibreHardwareMonitor is set up. Temperatures, fans and power now show in Fjordwatch.', '✔ LibreHardwareMonitor er satt opp. Temperaturer, vifter og effekt vises nå i Fjordwatch.') : (r.stdout || '').trim().split('\n').slice(-3).join(' '));
  return r;
}

// ---------- setup checklist ----------

async function setupChecks() {
  const info = (await psJson(`
$windbg = [bool](Get-AppxPackage Microsoft.WinDbg -ErrorAction SilentlyContinue)
$sdk = Test-Path "\${env:ProgramFiles(x86)}\\Windows Kits\\10\\Debuggers\\x64\\cdb.exe"
$lhm = $false
try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://127.0.0.1:8085/data.json'; $lhm = $true } catch {}
$lhmInstalled = [bool](Get-ChildItem "$env:LOCALAPPDATA\\Microsoft\\WinGet\\Packages" -Filter 'LibreHardwareMonitor*' -ErrorAction SilentlyContinue) -or [bool](Get-Process LibreHardwareMonitor -ErrorAction SilentlyContinue) -or (Test-Path "$env:ProgramFiles\\LibreHardwareMonitor\\LibreHardwareMonitor.exe")
$sr = Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\SystemRestore' -ErrorAction SilentlyContinue
[pscustomobject]@{ WinDbg = ($windbg -or $sdk); LhmRunning = $lhm; LhmInstalled = $lhmInstalled; SrPolicyOff = [bool]($sr.DisableSR) } | ConvertTo-Json`).catch(() => []))[0] || {};
  const winget = await exists('winget');
  return [
    { id: 'winget', label: 'winget (App Installer)', ok: winget, required: true, installable: false,
      description: L('Needed for app updates. Install “App Installer” from Microsoft Store.', 'Trengs for appoppdateringer. Installer «App Installer» fra Microsoft Store.'), url: 'https://apps.microsoft.com/detail/9NBLGGH4NNS1' },
    { id: 'restore', label: L('System Restore on the system drive', 'Systemgjenoppretting på systemdisken'), ok: info.SrPolicyOff ? false : null, required: true, installable: !info.SrPolicyOff,
      description: L('Fjordwatch makes a restore point before every change. Turning it on is safe and uses a little disk space.', 'Fjordwatch lager et gjenopprettingspunkt før hver endring. Det er trygt å slå på og bruker litt diskplass.') + (info.SrPolicyOff ? ' ' + L('A group policy has turned System Restore off on this PC.', 'En gruppepolicy har slått av systemgjenoppretting på denne PC-en.') : '') },
    { id: 'windbg', label: 'WinDbg', ok: !!info.WinDbg, required: false, installable: winget,
      description: L('Lets Fjordwatch name the driver behind each blue screen.', 'Lar Fjordwatch navngi driveren bak hver blåskjerm.') },
    { id: 'lhm', label: L('Temperature sensors (LibreHardwareMonitor)', 'Temperatursensorer (LibreHardwareMonitor)'), ok: !!info.LhmRunning, required: false, installable: !info.LhmRunning && (winget || info.LhmInstalled || !!bundledLhm()), action: info.LhmInstalled || bundledLhm() ? 'setup' : 'install',
      description: bundledLhm() && !info.LhmRunning
        ? L('Included with Fjordwatch. “Set it up” installs it once (one administrator prompt), turns on its sensor web server for this PC only, and starts it hidden with Windows. Fjordwatch updates keep it.', 'Følger med Fjordwatch. «Sett opp» installerer det én gang (ett administratorspørsmål), slår på sensor-webserveren bare for denne PC-en, og starter det skjult med Windows. Det beholdes når Fjordwatch oppdateres.')
        : info.LhmInstalled && !info.LhmRunning
        ? L('Installed, but Fjordwatch cannot read it yet. “Set it up” turns on its sensor web server (this PC only), starts it hidden in the tray, and starts it with Windows.', 'Installert, men Fjordwatch kan ikke lese den ennå. «Sett opp» slår på sensor-webserveren (bare denne PC-en), starter den skjult i systemstatusfeltet, og starter den med Windows.')
        : L('Gives Fjordwatch CPU and GPU temperatures, fan speeds and power (Windows has no built-in way). Fjordwatch installs and sets it up for you.', 'Gir Fjordwatch CPU- og GPU-temperaturer, viftehastigheter og effekt (Windows har ingen innebygd måte). Fjordwatch installerer og setter det opp for deg.') },
  ];
}

async function setupInstall(id, log) {
  const wg = (pkg) => run('winget', ['install', '--id', pkg, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], { timeout: 20 * 60 * 1000 });
  if (id === 'windbg') { log(L('Installing WinDbg…', 'Installerer WinDbg…')); return wg('Microsoft.WinDbg'); }
  if (id === 'lhm') {
    if (!bundledLhm() && !(await lhmFind())) {
      log(L('Installing LibreHardwareMonitor…', 'Installerer LibreHardwareMonitor…'));
      const r = await wg('LibreHardwareMonitor.LibreHardwareMonitor');
      if (r.code !== 0 && !(await lhmFind())) return r;
    }
    return lhmSetup(log);
  }
  if (id === 'restore') {
    log(L('Turning on System Restore — approve the administrator prompt…', 'Slår på systemgjenoppretting — godkjenn administratorspørsmålet…'));
    return psElevated('Enable-ComputerRestore -Drive "$env:SystemDrive\\"; vssadmin Resize ShadowStorage /For=$env:SystemDrive /On=$env:SystemDrive /MaxSize=5% | Out-Null; "OK"');
  }
  throw new Error('Unknown item');
}

// ---------- companion apps (Nightdock, Runfjord) ----------

async function findCompanions(names) {
  const rows = await psJson(`
$keys = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match '^(${names.join('|')})\\b' } | ForEach-Object { [pscustomobject]@{ Name = $_.DisplayName; Icon = $_.DisplayIcon; Dir = $_.InstallLocation } } | ConvertTo-Json`).catch(() => []);
  return rows.map((r) => {
    const exe = String(r.Icon || '').replace(/,\d+$/, '').replace(/^"|"$/g, '');
    return { name: String(r.Name).split(' ')[0], exe: /\.exe$/i.test(exe) ? exe : null };
  }).filter((r) => r.exe);
}

function launchCompanion(app) {
  const { spawn } = require('child_process');
  spawn(app.exe, [], { detached: true, stdio: 'ignore' }).unref();
}

// ---------- repair actions ----------

// A drive letter from a problem ("A:"), or the system drive. Anything else is refused.
function driveArg(arg) {
  if (arg == null || arg === '') return '$env:SystemDrive';
  if (!/^[A-Za-z]:$/.test(String(arg))) throw new Error('Invalid drive: ' + arg);
  return String(arg).toUpperCase();
}

const FIXES = () => ({
  'win.sfc': {
    label: L('Repair system files (SFC)', 'Reparer systemfiler (SFC)'),
    description: L('Runs “sfc /scannow”, which checks Windows system files and replaces damaged ones. Takes 5–15 minutes.', 'Kjører «sfc /scannow», som sjekker Windows-systemfiler og erstatter skadde filer. Tar 5–15 minutter.'),
    snapshot: true,
    run: () => psElevated('sfc /scannow', { timeout: 60 * 60 * 1000 }),
  },
  'win.dism': {
    label: L('Repair Windows image (DISM)', 'Reparer Windows-avbildningen (DISM)'),
    description: L('Runs “DISM /Online /Cleanup-Image /RestoreHealth” to fix the component store that SFC repairs from. Run this before SFC if SFC fails.', 'Kjører «DISM /Online /Cleanup-Image /RestoreHealth» for å fikse komponentlageret SFC reparerer fra. Kjør dette før SFC hvis SFC feiler.'),
    snapshot: true,
    run: () => psElevated('DISM /Online /Cleanup-Image /RestoreHealth', { timeout: 90 * 60 * 1000 }),
  },
  'win.chkdsk': {
    label: L('Scan system drive for errors', 'Skann systemdisken for feil'),
    description: L('Runs “chkdsk /scan” on the system drive. It only scans while Windows runs and reports problems; it does not lock the drive.', 'Kjører «chkdsk /scan» på systemdisken. Den skanner mens Windows kjører og rapporterer feil; disken låses ikke.'),
    snapshot: false,
    run: (arg) => psElevated(`chkdsk ${driveArg(arg)} /scan`),
    // chkdsk /scan: 0 = clean, 1 = fixed, 2 = cleanup only, 3 = could not check,
    // 6/7 = problems that need an offline fix (it prints "run chkdsk /spotfix").
    explain: (code, out) => {
      if (/spotfix/i.test(out) || code === 6 || code === 7) return { ok: true, next: 'win.spotfix', note: L('The scan found file system problems that can only be fixed while the drive is not in use. The disk itself looks healthy (no bad sectors). Next step: “Fix drive errors on restart”. It takes from a few seconds to a few minutes during the next startup.', 'Skanningen fant filsystemfeil som bare kan fikses når disken ikke er i bruk. Selve disken ser frisk ut (ingen dårlige sektorer). Neste steg: «Fiks diskfeil ved omstart». Det tar fra noen sekunder til noen minutter ved neste oppstart.') };
      if (code === 0) return { ok: true, clean: true, note: L('No errors found.', 'Ingen feil funnet.') };
      if (code === 1) return { ok: true, clean: true, note: L('Errors were found and fixed.', 'Feil ble funnet og fikset.') };
      if (code === 2) return { ok: true, clean: true, note: L('No errors found (only routine cleanup).', 'Ingen feil funnet (bare vanlig opprydding).') };
      if (code === 3) return { ok: false, note: L('The drive could not be checked. Try again after a restart.', 'Disken kunne ikke sjekkes. Prøv igjen etter en omstart.') };
      return null;
    },
  },
  'win.spotfix': {
    label: L('Fix drive errors on restart', 'Fiks diskfeil ved omstart'),
    description: L('Schedules “chkdsk /spotfix” on the system drive. Use it when the drive scan says problems must be fixed offline. It runs at the next restart and usually takes seconds, not hours.', 'Planlegger «chkdsk /spotfix» på systemdisken. Bruk den når diskskanningen sier at feil må fikses frakoblet. Den kjører ved neste omstart og tar som regel sekunder, ikke timer.'),
    snapshot: false,
    // On a drive that is not in use, chkdsk takes it offline and repairs it at once;
    // on the system drive (or a busy one) it answers Y to "repair at next restart".
    run: (arg) => psElevated(`'Y' | chkdsk ${driveArg(arg)} /spotfix`),
    explain: (code, out) => (code === 0 && !/next time the system restarts|neste gang systemet startes|will be checked/i.test(out) && /(fixed|corrected|reparert|rettet|no further action|ingen ytterligere|found no problems|fant ingen problemer)/i.test(out)
      ? { ok: true, clean: true, note: L('The drive was repaired right away. Run the scan again to confirm.', 'Disken ble reparert med en gang. Kjør skanningen igjen for å bekrefte.') }
      : /next time the system restarts|neste gang systemet startes|will be checked/i.test(out) || code === 0
      ? { ok: true, restart: true, note: L('Scheduled. Restart the PC to fix the errors. Windows shows a short repair screen during startup; do not turn the PC off while it runs. Afterwards, run “Scan system drive for errors” again to confirm.', 'Planlagt. Start PC-en på nytt for å fikse feilene. Windows viser et kort reparasjonsbilde under oppstart; ikke slå av PC-en mens det kjører. Kjør «Skann systemdisken for feil» igjen etterpå for å bekrefte.') }
      : null),
  },
  'win.temp': {
    label: L('Clean temporary files', 'Rydd midlertidige filer'),
    description: L('Deletes files in your temp folder and the Windows temp folder that are not in use. Files in use are skipped.', 'Sletter filer i temp-mappen din og Windows sin temp-mappe som ikke er i bruk. Filer i bruk hoppes over.'),
    snapshot: false,
    run: () => psElevated(`
$before = (Get-PSDrive ($env:SystemDrive.TrimEnd(':'))).Free
foreach ($p in @("$env:TEMP", "$env:SystemRoot\\Temp")) { Get-ChildItem -Path $p -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
$after = (Get-PSDrive ($env:SystemDrive.TrimEnd(':'))).Free
"Freed $([math]::Round(($after-$before)/1MB)) MB"`),
  },
  'win.wureset': {
    label: L('Reset Windows Update cache', 'Tilbakestill Windows Update-hurtigbuffer'),
    description: L('Stops the update services, renames the SoftwareDistribution download cache and starts the services again. Fixes updates that keep failing.', 'Stopper oppdateringstjenestene, gir nytt navn til nedlastingsbufferen SoftwareDistribution og starter tjenestene igjen. Fikser oppdateringer som feiler gang på gang.'),
    snapshot: true,
    run: () => psElevated(`
Stop-Service wuauserv, bits -Force -ErrorAction SilentlyContinue
$sd = "$env:SystemRoot\\SoftwareDistribution"
if (Test-Path $sd) { Rename-Item $sd ("SoftwareDistribution.old-" + (Get-Date -Format yyyyMMddHHmmss)) }
Start-Service bits, wuauserv
'Windows Update cache reset'`),
  },
  'win.dns': {
    label: L('Flush DNS cache', 'Tøm DNS-hurtigbuffer'),
    description: L('Clears saved DNS lookups. Helps when websites or game servers will not load after a network change.', 'Tømmer lagrede DNS-oppslag. Hjelper når nettsider eller spillservere ikke laster etter en nettverksendring.'),
    snapshot: false,
    run: () => run('ipconfig', ['/flushdns']),
  },
  'win.memtest': {
    label: L('Schedule a memory test', 'Planlegg en minnetest'),
    description: L('Opens Windows Memory Diagnostic, which tests your RAM on the next restart. Use this if you see memory-related blue screens.', 'Åpner Windows Minnediagnostikk, som tester RAM ved neste omstart. Bruk dette ved minnerelaterte blåskjermer.'),
    snapshot: false,
    run: () => run('mdsched.exe', []),
  },
  'win.windbg': {
    label: L('Install WinDbg (crash dump analysis)', 'Installer WinDbg (analyse av krasjdumper)'),
    description: L('Installs Microsoft’s debugger with winget so Fjordwatch can name the driver behind each blue screen.', 'Installerer Microsofts feilsøker med winget, slik at Fjordwatch kan navngi driveren bak hver blåskjerm.'),
    snapshot: false,
    run: () => run('winget', ['install', '--id', 'Microsoft.WinDbg', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'], { timeout: 20 * 60 * 1000 }),
  },
});

module.exports = {
  parseWingetTable,
  getOverview,
  async listUpdates() {
    const [apps, wu] = await Promise.all([
      listAppUpdates(),
      listWindowsUpdates().catch((e) => ({ error: e.message })),
    ]);
    const groups = [
      { kind: 'driver', title: L('Drivers (Windows Update)', 'Drivere (Windows Update)'), items: Array.isArray(wu) ? wu.filter((u) => u.kind === 'driver') : [] },
      { kind: 'system', title: L('Windows updates', 'Windows-oppdateringer'), items: Array.isArray(wu) ? wu.filter((u) => u.kind === 'system') : [] },
      { kind: 'app', title: L('Apps (winget)', 'Apper (winget)'), items: apps.items, note: apps.note },
    ];
    if (!Array.isArray(wu)) groups[0].note = L('Could not query Windows Update: ', 'Klarte ikke å spørre Windows Update: ') + wu.error;
    return { groups };
  },
  async installUpdates(keys, log, onProgress = () => {}) {
    const winget = keys.filter((k) => k.startsWith('winget:')).map((k) => k.slice(7));
    const wu = keys.filter((k) => k.startsWith('wu:')).map((k) => k.slice(3));
    const res = [];
    if (wu.length) { onProgress({ phase: 'install', label: L.t("Downloading and installing {0} Windows update(s)… this can take a while.", "Laster ned og installerer {0} Windows-oppdatering(er)… dette kan ta litt tid.", [wu.length]) }); res.push(...(await installWindowsUpdates(wu, log))); }
    if (winget.length) res.push(...(await installAppUpdates(winget, log, onProgress)));
    return res;
  },
  async installAllApps(log) {
    const { items } = await listAppUpdates();
    return installAppUpdates(items.map((i) => i.id), log);
  },
  getUpdateHistory,
  getEvents,
  createRestorePoint,
  listRestorePoints,
  rollback,
  rollbackNote: () => L('Restoring Windows restarts the PC right away. Save your work first. Your personal files are not changed, but apps and drivers installed after the point are removed.', 'Gjenoppretting starter PC-en på nytt med en gang. Lagre arbeidet ditt først. Personlige filer endres ikke, men apper og drivere installert etter punktet fjernes.'),
  listStartup,
  setStartup,
  startupNote: () => L('Turning an item off works like Task Manager → Startup apps and can be turned back on at any time.', 'Å slå av et element fungerer som Oppgavebehandling → Oppstartsapper og kan slås på igjen når som helst.'),
  getFirmware,
  getAmdDriverStatus,
  readMinidumps,
  sampleSensors,
  getNews: async () => null,
  getWakeBoots,
  readDiskWear,
  setUpdateHidden,
  setAppSkipped,
  listSkippedApps,
  wingetError,
  stillListed,
  listHiddenUpdates,
  processPaths,
  setupChecks,
  setupInstall,
  lhmSetup,
  lhmFind,
  lhmStatus,
  bundledLhm,
  findCompanions,
  launchCompanion,
  FIXES,
};
