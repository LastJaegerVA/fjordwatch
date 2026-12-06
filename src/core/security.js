// Security overview: firewall, antivirus, Secure Boot, disk encryption,
// listening network ports and suspicious startup entries. Read-only.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, exists, psJson } = require('./run');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';

// ---------- status checks ----------

async function checks() {
  return IS_WIN ? checksWindows() : checksLinux();
}

async function checksWindows() {
  const s = (await psJson(`
$d = Get-MpComputerStatus -ErrorAction SilentlyContinue
$fw = Get-NetFirewallProfile -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name)=$($_.Enabled)" }
$sb = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecureBoot\\State' -ErrorAction SilentlyContinue).UEFISecureBootEnabled
$uac = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -ErrorAction SilentlyContinue).EnableLUA
$av = Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue | ForEach-Object { $_.displayName }
$bl = Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption -ClassName Win32_EncryptableVolume -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter -eq $env:SystemDrive } | Select-Object -First 1
[pscustomobject]@{
  DefenderOn = [bool]$d.AntivirusEnabled; RealTime = [bool]$d.RealTimeProtectionEnabled
  SigAgeDays = if ($d) { [int]$d.AntivirusSignatureAge } else { -1 }
  Firewall = @($fw); SecureBoot = $sb; Uac = $uac; Av = @($av)
  BitLocker = if ($bl) { [int]$bl.ProtectionStatus } else { -1 }
} | ConvertTo-Json -Depth 3`).catch(() => []))[0] || {};
  const fw = (s.Firewall || []).map((x) => x.split('='));
  const fwOff = fw.filter(([, v]) => v !== 'True').map(([n]) => n);
  const av = (s.Av || []).filter(Boolean);
  return [
    { id: 'av', label: L('Antivirus', 'Antivirus'), ok: s.DefenderOn ? s.RealTime : av.length > 0 ? null : false,
      detail: s.DefenderOn ? (s.RealTime ? L(`Microsoft Defender is on (definitions ${s.SigAgeDays} day(s) old).`, `Microsoft Defender er på (definisjoner ${s.SigAgeDays} dag(er) gamle).`) : L('Defender real-time protection is OFF.', 'Defender sanntidsbeskyttelse er AV.')) : av.length ? L(`Antivirus: ${av.join(', ')}`, `Antivirus: ${av.join(', ')}`) : L('No antivirus found.', 'Fant ikke noe antivirus.') },
    { id: 'fw', label: L('Firewall', 'Brannmur'), ok: fw.length ? fwOff.length === 0 : null,
      detail: !fw.length ? L('Could not read the firewall status.', 'Klarte ikke å lese brannmurstatus.') : fwOff.length ? L(`Off for: ${fwOff.join(', ')}`, `Av for: ${fwOff.join(', ')}`) : L('On for all network profiles.', 'På for alle nettverksprofiler.') },
    { id: 'sb', label: 'Secure Boot', ok: s.SecureBoot === 1 ? true : s.SecureBoot === 0 ? false : null,
      detail: s.SecureBoot === 1 ? L('On.', 'På.') : s.SecureBoot === 0 ? L('Off. Some anti-cheat systems and Windows 11 features need it.', 'Av. Noen anti-juks-systemer og Windows 11-funksjoner krever det.') : L('Unknown (legacy BIOS mode?).', 'Ukjent (eldre BIOS-modus?).') },
    { id: 'uac', label: L('User Account Control', 'Brukerkontokontroll'), ok: s.Uac !== 0, detail: s.Uac === 0 ? L('UAC is turned off — every program runs with full rights.', 'UAC er slått av — alle programmer kjører med fulle rettigheter.') : L('On.', 'På.') },
    { id: 'enc', label: L('Disk encryption (BitLocker)', 'Diskkryptering (BitLocker)'), ok: s.BitLocker === 1 ? true : s.BitLocker === 0 ? null : null,
      detail: s.BitLocker === 1 ? L('System drive is encrypted.', 'Systemdisken er kryptert.') : s.BitLocker === 0 ? L('Not encrypted. Optional on a desktop; recommended on laptops.', 'Ikke kryptert. Valgfritt på stasjonær PC; anbefalt på bærbar.') : L('Status needs administrator rights (or BitLocker is not available on this edition).', 'Status krever administratorrettigheter (eller BitLocker finnes ikke i denne utgaven).') },
  ];
}

async function checksLinux() {
  const active = async (u) => (await run('systemctl', ['is-active', u])).stdout.trim() === 'active';
  const fws = [];
  for (const u of ['ufw', 'firewalld', 'nftables']) if (await active(u)) fws.push(u);
  let sb = null;
  try {
    const f = fs.readdirSync('/sys/firmware/efi/efivars').find((x) => x.startsWith('SecureBoot-'));
    if (f) sb = fs.readFileSync(path.join('/sys/firmware/efi/efivars', f)).at(-1) === 1;
  } catch {}
  const lsblk = await run('lsblk', ['-J', '-o', 'NAME,FSTYPE,MOUNTPOINTS']);
  let luks = false;
  try { luks = JSON.stringify(JSON.parse(lsblk.stdout)).includes('crypto_LUKS'); } catch {}
  const sshd = await active('sshd');
  let rootLogin = null;
  try { const c = fs.readFileSync('/etc/ssh/sshd_config', 'utf8'); const m = c.match(/^\s*PermitRootLogin\s+(\S+)/m); rootLogin = m ? m[1] : null; } catch {}
  const clam = await exists('clamscan');
  return [
    { id: 'fw', label: L('Firewall', 'Brannmur'), ok: fws.length > 0, detail: fws.length ? L(`Active: ${fws.join(', ')}`, `Aktiv: ${fws.join(', ')}`) : L('No firewall service is active. CachyOS ships ufw: `sudo systemctl enable --now ufw`', 'Ingen brannmurtjeneste er aktiv. CachyOS har ufw: `sudo systemctl enable --now ufw`') },
    { id: 'sb', label: 'Secure Boot', ok: sb === true ? true : sb === false ? null : null, detail: sb === true ? L('On.', 'På.') : sb === false ? L('Off (normal for most Linux setups).', 'Av (vanlig for de fleste Linux-oppsett).') : L('Unknown.', 'Ukjent.') },
    { id: 'enc', label: L('Disk encryption (LUKS)', 'Diskkryptering (LUKS)'), ok: luks ? true : null, detail: luks ? L('An encrypted volume is in use.', 'Et kryptert volum er i bruk.') : L('Not encrypted. Optional on a desktop; recommended on laptops.', 'Ikke kryptert. Valgfritt på stasjonær PC; anbefalt på bærbar.') },
    { id: 'ssh', label: L('SSH server', 'SSH-server'), ok: !sshd ? true : rootLogin === 'yes' ? false : null, detail: !sshd ? L('Not running.', 'Kjører ikke.') : rootLogin === 'yes' ? L('Running and allows root login with a password. Set PermitRootLogin no.', 'Kjører og tillater root-innlogging med passord. Sett PermitRootLogin no.') : L('Running. Make sure you use keys, not passwords.', 'Kjører. Sørg for å bruke nøkler, ikke passord.') },
    { id: 'av', label: L('Virus scanner', 'Virusskanner'), ok: null, detail: clam ? L('ClamAV is installed.', 'ClamAV er installert.') : L('None installed. Optional on Linux; ClamAV is available if you share files with Windows PCs.', 'Ingen installert. Valgfritt på Linux; ClamAV finnes hvis du deler filer med Windows-PC-er.') },
  ];
}

// ---------- listening ports ----------

function parseSs(text) {
  // ss -tulnpH: "tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))"
  const out = [];
  for (const l of text.split('\n')) {
    const p = l.trim().split(/\s+/);
    if (p.length < 5) continue;
    const proto = p[0];
    const local = p[4];
    const i = local.lastIndexOf(':');
    const addr = local.slice(0, i).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
    const port = Number(local.slice(i + 1));
    const proc = (l.match(/users:\(\("([^"]+)"/) || [])[1] || '';
    if (!port) continue;
    out.push({ proto, addr, port, process: proc });
  }
  return out;
}

const isLocal = (a) => /^(127\.|::1$|localhost)/.test(a);
const isAny = (a) => a === '0.0.0.0' || a === '::' || a === '*';

async function listeningPorts() {
  let rows = [];
  if (IS_WIN) {
    const r = await psJson(`
$p = @{}; Get-Process | ForEach-Object { $p[[int]$_.Id] = $_.ProcessName }
$o = @()
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $o += [pscustomobject]@{ proto='tcp'; addr=$_.LocalAddress; port=$_.LocalPort; process=$p[[int]$_.OwningProcess] } }
Get-NetUDPEndpoint -ErrorAction SilentlyContinue | ForEach-Object { $o += [pscustomobject]@{ proto='udp'; addr=$_.LocalAddress; port=$_.LocalPort; process=$p[[int]$_.OwningProcess] } }
$o | ConvertTo-Json`).catch(() => []);
    rows = r.map((x) => ({ proto: x.proto, addr: x.addr, port: Number(x.port), process: x.process || '' }));
  } else {
    rows = parseSs((await run('ss', ['-tulnpH'])).stdout);
  }
  const seen = new Set();
  return rows.filter((r) => { const k = `${r.proto}${r.addr}${r.port}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((r) => ({ ...r, exposure: isLocal(r.addr) ? 'local' : isAny(r.addr) ? 'all' : 'lan' }))
    .filter((r) => !(r.proto.startsWith('udp') && r.port > 49151 && r.exposure !== 'all'))
    .sort((a, b) => (a.exposure === 'local') - (b.exposure === 'local') || a.port - b.port);
}

// ---------- suspicious startup entries ----------

const SUSPICIOUS_PATH = /[\\/](Temp|tmp|AppData[\\/]Local[\\/]Temp|Downloads|Public)[\\/]|[\\/]\.[^\\/]+[\\/][^\\/]+$|\\Users\\[^\\]+\\AppData\\Roaming\\[a-z0-9]{8,}\\|^\/tmp\/|^\/dev\/shm\//i;

function exeFromCommand(cmd) {
  const c = String(cmd || '').trim();
  const q = c.match(/^"([^"]+)"/);
  if (q) return q[1];
  const m = c.match(/^(\S+?\.(exe|bat|cmd|vbs|ps1|js|lnk))\b/i);
  return m ? m[1] : c.split(/\s+/)[0];
}

async function startupFindings(items) {
  const out = [];
  if (IS_WIN) {
    const exes = [...new Set(items.map((i) => exeFromCommand(i.detail)).filter((e) => /\.exe$/i.test(e)))];
    let sigs = [];
    if (exes.length) {
      const list = exes.map((e) => "'" + e.replace(/'/g, "''") + "'").join(',');
      sigs = await psJson(`@(${list}) | ForEach-Object { $s = Get-AuthenticodeSignature -FilePath $_ -ErrorAction SilentlyContinue; [pscustomobject]@{ p = $_; st = [string]$s.Status; by = if ($s.SignerCertificate) { $s.SignerCertificate.Subject -replace '^CN=([^,]+).*','$1' } else { '' } } } | ConvertTo-Json`).catch(() => []);
    }
    for (const it of items) {
      const exe = exeFromCommand(it.detail);
      const sig = sigs.find((x) => x.p === exe);
      const reasons = [];
      const notes = [];
      if (SUSPICIOUS_PATH.test(exe)) reasons.push(L('runs from a temporary or hidden folder', 'kjører fra en midlertidig eller skjult mappe'));
      if (/\.(vbs|js|ps1|bat|cmd)$/i.test(exe) || /powershell.*-enc|mshta|wscript|regsvr32/i.test(it.detail)) reasons.push(L('starts a script', 'starter et skript'));
      if (sig && sig.st === 'NotSigned') notes.push(L('not digitally signed (common for small apps)', 'ikke digitalt signert (vanlig for små apper)'));
      else if (sig && sig.st && sig.st !== 'Valid') reasons.push(L(`signature is ${sig.st}`, `signaturen er ${sig.st}`));
      out.push({ ...it, signer: sig ? sig.by : '', reasons, notes, suspicious: reasons.length > 0 });
    }
  } else {
    const isPacman = await exists('pacman');
    for (const it of items) {
      const exe = exeFromCommand(it.detail);
      const reasons = [];
      if (SUSPICIOUS_PATH.test(exe)) reasons.push(L('runs from a temporary or hidden folder', 'kjører fra en midlertidig eller skjult mappe'));
      if (/curl .*\| *(ba)?sh|wget .*\| *(ba)?sh|base64 -d/.test(it.detail)) reasons.push(L('downloads and runs code', 'laster ned og kjører kode'));
      if (isPacman && exe.startsWith('/') && fs.existsSync(exe) && !exe.startsWith(os.homedir())) {
        const own = await run('pacman', ['-Qqo', exe]);
        if (own.code !== 0) reasons.push(L('not installed by any package', 'ikke installert av noen pakke'));
      }
      out.push({ ...it, signer: '', reasons, notes: [], suspicious: reasons.length > 0 });
    }
  }
  return out;
}

module.exports = { checks, listeningPorts, startupFindings, parseSs, exeFromCommand };
