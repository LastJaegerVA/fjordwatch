// Hardware: fans/pumps, power draw, peripherals (USB disconnects, devices
// with driver problems) and RAM test guidance.
const fs = require('fs');
const path = require('path');
const { run, exists, psJson, pkexec } = require('./run');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';
const readFile = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };

// ---------- sensors (fans, power, temps) ----------

// Gives each hwmon device a name people recognise: the disk model, "Graphics
// card" vs "Integrated graphics" (Ryzen 7000/9000 CPUs have a small GPU too),
// "RAM 1", "CPU", "Motherboard".
function deviceInfo(dir, chip, counters) {
  const dev = path.join(dir, 'device');
  if (chip === 'nvme') {
    counters.nvme = (counters.nvme || 0) + 1;
    return { label: readFile(path.join(dev, 'model')) || `NVMe ${counters.nvme}`, kind: 'disk' };
  }
  if (chip === 'amdgpu' || chip === 'radeon' || chip === 'nouveau' || chip === 'i915' || chip === 'xe') {
    const vram = Number(readFile(path.join(dev, 'mem_info_vram_total')));
    const integrated = chip === 'i915' || (vram > 0 && vram < 2 * 1073741824);
    return integrated ? { label: L('Integrated graphics', 'Integrert grafikk'), kind: 'igpu' } : { label: L('Graphics card', 'Skjermkort'), kind: 'gpu' };
  }
  if (/^(k10temp|zenpower|coretemp)$/.test(chip)) return { label: 'CPU', kind: 'cpu' };
  if (/^(spd5118|jc42|ee1004)$/.test(chip)) { counters.ram = (counters.ram || 0) + 1; return { label: `RAM ${counters.ram}`, kind: 'ram', bare: true }; }
  if (/^(nct\d+|it\d+|asus|asusec|asus_ec_sensors|asus-ec-sensors|asus_wmi_sensors|gigabyte_wmi|dell_smm|thinkpad)/.test(chip)) return { label: L('Motherboard', 'Hovedkort'), kind: 'board' };
  return { label: chip, kind: 'other' };
}

function readHwmonLinux(base = '/sys/class/hwmon') {
  const out = { fans: [], power: [], temps: [], load: [] };
  let dirs = [];
  try { dirs = fs.readdirSync(base).sort((a, b) => (parseInt(a.replace(/\D/g, ''), 10) || 0) - (parseInt(b.replace(/\D/g, ''), 10) || 0)); } catch { return out; }
  const counters = {};
  const used = {};
  for (const d of dirs) {
    const dir = path.join(base, d);
    const chip = readFile(path.join(dir, 'name'));
    const info = deviceInfo(dir, chip, counters);
    // Two identical drives get "(2)" so they stay apart.
    used[info.label] = (used[info.label] || 0) + 1;
    const dev = used[info.label] > 1 ? `${info.label} (${used[info.label]})` : info.label;
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    let powerDone = false;
    for (const f of files.sort()) {
      let m = f.match(/^fan(\d+)_input$/);
      if (m) {
        const rpm = Number(readFile(path.join(dir, f)));
        const label = readFile(path.join(dir, `fan${m[1]}_label`)) || `fan${m[1]}`;
        if (!isNaN(rpm)) out.fans.push({ name: `${dev} ${label}`, rpm, gpu: info.kind === 'gpu', pump: /pump|aio|w_pump/i.test(label), kind: info.kind });
        continue;
      }
      m = f.match(/^power(\d+)_(average|input)$/);
      if (m && !powerDone) {
        const w = Number(readFile(path.join(dir, f))) / 1e6;
        // Hide idle integrated graphics (0 W) — it is just noise.
        if (w > 0) { out.power.push({ dir: d, name: L.t("{0} power", "{0} effekt", [dev]), watts: Math.round(w), kind: info.kind === 'gpu' ? 'gpu' : info.kind === 'igpu' ? 'igpu' : info.kind === 'cpu' ? 'cpu' : 'other' }); powerDone = true; }
        continue;
      }
      m = f.match(/^temp(\d+)_input$/);
      if (m) {
        const c = Number(readFile(path.join(dir, f))) / 1000;
        const label = readFile(path.join(dir, `temp${m[1]}_label`));
        const crit = Number(readFile(path.join(dir, `temp${m[1]}_crit`))) / 1000 || null;
        if (c > 0 && c < 150) out.temps.push({ name: info.bare && !label ? dev : `${dev} ${label || 'temp' + m[1]}`, value: Math.round(c), unit: '°C', crit, kind: info.kind });
      }
    }
    if (info.kind === 'gpu' || info.kind === 'igpu') {
      const busy = readFile(path.join(dir, 'device', 'gpu_busy_percent'));
      if (busy !== '' && !(info.kind === 'igpu' && Number(busy) === 0)) out.load.push({ name: L.t("{0} load", "{0} belastning", [dev]), value: Number(busy), unit: '%', kind: info.kind });
    }
  }
  return out;
}

// LibreHardwareMonitor's data.json tree (Windows).
function parseLhm(data) {
  const out = { fans: [], power: [], temps: [] };
  const num = (v) => parseFloat(String(v).replace(',', '.'));
  const walk = (node, trail) => {
    const kids = node.Children || [];
    const name = `${trail.slice(-2).join(' ')} ${node.Text || ''}`.trim();
    if (!kids.length && node.Value != null) {
      const v = num(node.Value);
      if (/RPM/.test(node.Value) || node.Type === 'Fan') out.fans.push({ name, rpm: Math.round(v), chip: trail[trail.length - 2] || '', gpu: /gpu|radeon|geforce/i.test(name), pump: /pump|aio/i.test(name) });
      else if (/\bW\b/.test(node.Value) || node.Type === 'Power') { if (/package|total|gpu power|board power|ppt/i.test(name)) out.power.push({ name, watts: Math.round(v), kind: /gpu|radeon|geforce/i.test(name) ? 'gpu' : /cpu|package|ryzen|core/i.test(name) ? 'cpu' : 'other' }); }
      else if (/°C/.test(node.Value) || node.Type === 'Temperature') out.temps.push({ name, value: Math.round(v), unit: '°C' });
    }
    for (const c of kids) walk(c, node.Text ? [...trail, node.Text] : trail);
  };
  walk(data, []);
  return dropUnreadableFans(out);
}

// A motherboard sensor chip that reports 0 RPM for every fan at once is not being
// read correctly (all fans really stopping together does not happen). Leave those
// readings out instead of warning about stopped fans.
function dropUnreadableFans(out) {
  const byChip = {};
  for (const f of out.fans) if (!f.gpu && f.chip) (byChip[f.chip] = byChip[f.chip] || []).push(f);
  const bad = Object.entries(byChip).filter(([, fs]) => fs.length >= 2 && fs.every((f) => f.rpm === 0)).map(([c]) => c);
  if (!bad.length) return out;
  return { ...out, fans: out.fans.filter((f) => !bad.includes(f.chip)), unreadable: bad };
}

// The graphics card's fans read 0 RPM while it is working hard: they are blocked or broken.
// (At idle, 0 RPM is normal: most cards stop their fans when cool.)
function gpuFanStopped(now) {
  const gpuFans = (now.fans || []).filter((f) => f.gpu);
  if (!gpuFans.length || gpuFans.some((f) => f.rpm > 0)) return null;
  const watts = Math.max(0, ...(now.power || []).filter((p) => p.kind === 'gpu').map((p) => p.watts || 0));
  const hot = Math.max(0, ...(now.temps || []).filter((t) => (t.kind ? t.kind === 'gpu' : /amdgpu|gpu|radeon|geforce|hot ?spot|junction/i.test(t.name))).map((t) => t.value || 0));
  if (watts < 150 && hot < 85) return null;
  return { watts, temp: hot, name: gpuFans[0].name };
}

async function readSensors(fetchJson) {
  if (IS_WIN) {
    try { return { ...parseLhm(await fetchJson('http://127.0.0.1:8085/data.json')), source: 'LibreHardwareMonitor' }; } catch { return { fans: [], power: [], temps: [], source: null }; }
  }
  return { ...readHwmonLinux(), source: 'hwmon' };
}

// Warn about fans that stopped. GPU fans stop on purpose at idle (zero-RPM
// mode), so a GPU fan at 0 is only a problem when the GPU is hot.
function fanWarnings(now, history = []) {
  const warn = [];
  const gpuHot = (now.temps || []).some((t) => (t.kind ? t.kind === 'gpu' : /amdgpu|gpu|radeon/i.test(t.name)) && t.value >= 75);
  for (const f of now.fans) {
    if (f.rpm > 0) continue;
    const ranBefore = history.some((h) => (h.fans || {})[f.name] > 300);
    if (f.gpu) { if (gpuHot || gpuFanStopped(now)) warn.push(L.t("{0} is not spinning while the graphics card is hot or under load. Check that nothing (a cable or a GPU support bracket) is touching the fans.", "{0} snurrer ikke mens skjermkortet er varmt eller under last. Sjekk at ingenting (en kabel eller en GPU-støtte) berører viftene.", [f.name])); continue; }
    if (f.pump) warn.push(L.t("Pump “{0}” reads 0 RPM. Check the AIO pump cable and BIOS pump settings now.", "Pumpen «{0}» viser 0 RPM. Sjekk pumpekabelen og pumpeinnstillingene i BIOS nå.", [f.name]));
    else if (ranBefore) warn.push(L.t("{0} has stopped (it was spinning earlier).", "{0} har stoppet (den snurret tidligere).", [f.name]));
  }
  return warn;
}

function powerSummary(now, history, psuWatts) {
  const total = (s) => (s.gpuW || 0) + (s.cpuW || 0);
  const peaks = history.map(total).filter((x) => x > 0);
  const peak = peaks.length ? Math.max(...peaks) : null;
  const gpu = now.power.filter((p) => p.kind === 'gpu').reduce((a, b) => Math.max(a, b.watts), 0) || null;
  const cpu = now.power.filter((p) => p.kind === 'cpu').reduce((a, b) => Math.max(a, b.watts), 0) || null;
  let note = '';
  if (psuWatts && peak) {
    const pct = Math.round(((peak + 100) / psuWatts) * 100);
    note = pct > 85
      ? L.t("Peak CPU+GPU draw plus ~100 W for the rest of the system is about {0} % of your {1} W PSU. That is close to its limit.", "Høyeste CPU+GPU-forbruk pluss ~100 W for resten av systemet er omtrent {0} % av strømforsyningen på {1} W. Det er nær grensen.", [pct, psuWatts])
      : L.t("Peak CPU+GPU draw plus ~100 W for the rest of the system is about {0} % of your {1} W PSU — plenty of headroom.", "Høyeste CPU+GPU-forbruk pluss ~100 W for resten av systemet er omtrent {0} % av strømforsyningen på {1} W — god margin.", [pct, psuWatts]);
  }
  return { gpuW: gpu, cpuW: cpu, peakW: peak, note, cpuNote: cpu == null ? (IS_WIN ? L('CPU power needs LibreHardwareMonitor.', 'CPU-effekt krever LibreHardwareMonitor.') : L('CPU power is not shown: the standard CPU sensor driver does not report it, and reading it another way needs root access.', 'CPU-effekt vises ikke: standarddriveren for CPU-sensoren rapporterer det ikke, og å lese det på andre måter krever root-tilgang.')) : '' };
}

// ---------- peripherals ----------

// Kernel USB messages: map "usb 1-4" to its product name, then count disconnects.
function parseUsbJournal(lines) {
  const product = {};
  const events = [];
  for (const { time, message } of lines) {
    let m = message.match(/usb (\d+-[\d.]+): Product: (.+)$/);
    if (m) { product[m[1]] = m[2].trim(); continue; }
    m = message.match(/usb (\d+-[\d.]+): USB disconnect/);
    if (m) { events.push({ time, port: m[1], kind: 'disconnect' }); continue; }
    m = message.match(/usb (\d+-[\d.]+): (device descriptor read\/\d+, error|device not accepting address|unable to enumerate|reset .*USB device)/);
    if (m) events.push({ time, port: m[1], kind: 'error', text: m[2] });
    if (/xhci_hcd .*(HC died|Host halt failed|xHCI host controller not responding)/.test(message)) events.push({ time, port: 'xhci', kind: 'controller', text: message.slice(0, 160) });
  }
  const by = {};
  for (const e of events) {
    const name = e.port === 'xhci' ? L('USB controller', 'USB-kontroller') : product[e.port] || `USB ${e.port}`;
    by[name] = by[name] || { name, port: e.port, disconnects: 0, errors: 0, last: null, samples: [] };
    if (e.kind === 'disconnect') by[name].disconnects++; else by[name].errors++;
    if (!by[name].last || e.time > by[name].last) by[name].last = e.time;
    if (e.text && by[name].samples.length < 3) by[name].samples.push(e.text);
  }
  return Object.values(by).sort((a, b) => b.errors + b.disconnects - (a.errors + a.disconnects));
}

async function peripherals(days = 7) {
  if (IS_WIN) {
    const devs = await psJson(`Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -ne 0 } | ForEach-Object { [pscustomobject]@{ name = $_.Name; code = [int]$_.ConfigManagerErrorCode; cls = $_.PNPClass } } | ConvertTo-Json`).catch(() => []);
    const ev = await psJson(`Get-WinEvent -FilterHashtable @{ LogName='System'; ProviderName='Microsoft-Windows-Kernel-PnP'; Id=219; StartTime=(Get-Date).AddDays(-${Number(days) || 7}) } -MaxEvents 100 -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ time = $_.TimeCreated.ToUniversalTime().ToString('o'); text = ([string]$_.Message).Split([char]10)[0] } } | ConvertTo-Json`).catch(() => []);
    const CODES = { 10: L('cannot start', 'kan ikke starte'), 22: L('disabled', 'deaktivert'), 28: L('no driver installed', 'ingen driver installert'), 43: L('stopped after reporting problems', 'stoppet etter å ha meldt feil'), 45: L('not connected', 'ikke tilkoblet') };
    return {
      devices: devs.filter((d) => d.code !== 45 && d.code !== 22).map((d) => ({ name: d.name || '?', problem: CODES[d.code] || L.t("error code {0}", "feilkode {0}", [d.code]), class: d.cls })),
      usb: [],
      driverFailures: ev.map((e) => ({ time: e.time, text: e.text })),
    };
  }
  const r = await run('journalctl', ['-k', '-o', 'json', '--no-pager', '--since', `-${Number(days) || 7}d`, '--grep', 'usb [0-9]+-[0-9.]+: (Product|USB disconnect|device descriptor|device not accepting|unable to enumerate|reset)|xhci_hcd'], { timeout: 60000 });
  const lines = [];
  for (const l of r.stdout.split('\n')) {
    try { const j = JSON.parse(l); lines.push({ time: new Date(Number(j.__REALTIME_TIMESTAMP) / 1000).toISOString(), message: String(j.MESSAGE || '') }); } catch {}
  }
  // One error at boot is normal; only repeated trouble is worth showing.
  const usb = parseUsbJournal(lines).filter((d) => d.errors >= 3 || d.disconnects >= 3 || (d.errors >= 1 && d.disconnects >= 2));
  return { devices: [], usb, driverFailures: [] };
}

// ---------- RAM test ----------

async function ramTestInfo() {
  if (IS_WIN) {
    return {
      steps: [
        L('Quick test: Repair tools → “Schedule a memory test” (Windows Memory Diagnostic) and restart.', 'Rask test: Reparasjon → «Planlegg en minnetest» (Windows Minnediagnostikk) og start på nytt.'),
        L('Thorough test (recommended for EXPO stability): put MemTest86 on a USB stick and boot from it. Let it run all 4 passes (several hours with 64 GB).', 'Grundig test (anbefalt for EXPO-stabilitet): legg MemTest86 på en minnepinne og start fra den. La den kjøre alle 4 rundene (flere timer med 64 GB).'),
        L('Any error at all means the memory or its settings are unstable. Test again with EXPO off.', 'Én eneste feil betyr at minnet eller innstillingene er ustabile. Test igjen med EXPO av.'),
      ],
      url: 'https://www.memtest86.com/download.htm',
      installable: false,
    };
  }
  const has = fs.existsSync('/boot/memtest86+') || fs.existsSync('/boot/memtest86+/memtest.efi') || (await run('pacman', ['-Q', 'memtest86+-efi'])).code === 0;
  return {
    installed: has,
    installable: !has && (await exists('pacman')),
    steps: [
      L('Install memtest86+-efi (button below), then add a boot menu entry for /boot/memtest86+/memtest.efi in your boot loader (see the Arch Wiki page).', 'Installer memtest86+-efi (knappen under), og legg til en oppføring i oppstartsmenyen for /boot/memtest86+/memtest.efi (se Arch Wiki-siden).'),
      L('Or boot MemTest86 from a USB stick — no setup needed.', 'Eller start MemTest86 fra en minnepinne — ingen oppsett nødvendig.'),
      L('Let it run all passes. Any error means the memory or its settings are unstable; test again with EXPO off.', 'La den kjøre alle rundene. Én eneste feil betyr at minnet eller innstillingene er ustabile; test igjen med EXPO av.'),
    ],
    url: 'https://wiki.archlinux.org/title/Stress_testing#MemTest86+',
  };
}

async function installRamTest() {
  return pkexec('pacman', ['-S', '--needed', '--noconfirm', 'memtest86+-efi'], { timeout: 10 * 60 * 1000 });
}

module.exports = {
  gpuFanStopped,
  dropUnreadableFans, deviceInfo, readHwmonLinux, parseLhm, readSensors, fanWarnings, powerSummary, parseUsbJournal, peripherals, ramTestInfo, installRamTest };
