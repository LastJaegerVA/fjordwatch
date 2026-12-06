// Performance advisor: reads facts about the PC, turns them into findings
// with evidence, impact and risk, and applies reversible one-click changes.
// Only evidence-based checks: nothing here is a "registry booster" tweak.
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const fs = require('fs');
const os = require('os');
const { run, ps, psJson, pkexec } = require('./run');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';
const PLANS = { balanced: '381b4222-f694-41f0-9685-ff5bb260df2e', high: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', saver: 'a1841308-3541-4fab-bc81-f71556f20b4a', ultimate: 'e9a42b02-d5df-448d-aa00-03f14749eb61' };

// ---------- RAM rating from the module part number ----------
// G.Skill F5-6000J3038F16G, Corsair CMK32GX5M2B6000C36, TeamGroup …6000HC38…,
// Kingston KF560C36BBK2, Crucial BL16G36C16U4B. Returns MT/s or 0.
function ratedFromPart(part) {
  const p = String(part || '').toUpperCase().replace(/\s+/g, '');
  let m = p.match(/^KF(\d)(\d{2})C\d{2}/);
  let v = m ? Number(m[2]) * 100 : 0;
  if (!v) { m = p.match(/(?:^|\D)([2-9]\d{3})(?=[CJZH]C?\d{2})/); if (m) v = Number(m[1]); }
  if (!v) { m = p.match(/G(\d{2})C\d{2}/); if (m) v = Number(m[1]) * 100; }
  return v >= 2133 && v <= 9600 ? v : 0;
}

// modules: [{ speed, configured, part }] → { rated, running, slow }
function ramSpeed(modules) {
  const mods = (modules || []).filter((m) => m && (m.configured || m.speed));
  if (!mods.length) return null;
  const running = Math.min(...mods.map((m) => Number(m.configured) || Number(m.speed) || 0));
  const fromPart = Math.max(0, ...mods.map((m) => ratedFromPart(m.part)));
  const rated = Math.max(fromPart, ...mods.map((m) => Number(m.speed) || 0));
  if (!running || !rated) return { rated, running, slow: false, part: mods[0].part };
  const reportsMHz = Math.abs(running * 2 - rated) / rated < 0.05; // some boards report DDR4 in MHz
  return { rated, running: reportsMHz ? running * 2 : running, slow: !reportsMHz && rated >= running * 1.08, part: (mods[0].part || '').trim(), fromPart: !!fromPart };
}

// ---------- evaluation (pure, tested) ----------
const IMPACT = { high: 0, medium: 1, low: 2 };

function evaluate(f) {
  const out = [];
  const add = (x) => out.push({ risk: 'none', ...x });

  const ram = ramSpeed(f.ram);
  if (ram && ram.slow) add({
    id: 'ram.expo', impact: 'high', kind: 'info',
    title: L('Memory runs slower than it is rated for', 'Minnet kjører tregere enn det er laget for'),
    detail: L(`Your RAM runs at ${ram.running} MT/s, but ${ram.fromPart ? `its part number (${ram.part}) says it is rated for` : 'it is rated for'} ${ram.rated} MT/s. The memory profile (EXPO on AMD, XMP on Intel) is probably off. Turning it on usually gives noticeably higher FPS in CPU-heavy games.`,
      `RAM-en kjører på ${ram.running} MT/s, men ${ram.fromPart ? `delenummeret (${ram.part}) sier at den er laget for` : 'den er laget for'} ${ram.rated} MT/s. Minneprofilen (EXPO på AMD, XMP på Intel) er trolig av. Å slå den på gir som regel merkbart høyere FPS i spill som bruker mye prosessor.`),
    steps: [
      L('Restart and open the BIOS (usually Del or F2 during startup).', 'Start på nytt og åpne BIOS (vanligvis Del eller F2 under oppstart).'),
      L('Find EXPO or XMP (often under "AI Tweaker", "Extreme Tweaker" or "OC") and pick profile 1.', 'Finn EXPO eller XMP (ofte under «AI Tweaker», «Extreme Tweaker» eller «OC») og velg profil 1.'),
      L('Save and restart. The first start can take a minute while the memory trains.', 'Lagre og start på nytt. Første oppstart kan ta et minutt mens minnet trenes.'),
      L('Then run the "After turning on EXPO / XMP" stress test to make sure it is stable.', 'Kjør så stresstesten «Etter å ha slått på EXPO / XMP» for å sjekke at det er stabilt.'),
    ],
    action: { type: 'goto', tab: 'stress', label: L('Open stress test', 'Åpne stresstest') },
    evidence: `${ram.running} / ${ram.rated} MT/s`,
  });

  for (const d of f.displays || []) {
    if (!d.max || !d.current || d.max < 75 || d.current >= d.max - 1) continue;
    add({
      id: 'display.refresh:' + (d.id || d.name), impact: 'high', kind: d.modeId != null ? 'tweak' : 'open',
      title: L(`${d.name || 'Monitor'} runs at ${d.current} Hz instead of ${d.max} Hz`, `${d.name || 'Skjermen'} kjører på ${d.current} Hz i stedet for ${d.max} Hz`),
      detail: L(`The screen supports ${d.max} Hz at ${d.res}, but it is set to ${d.current} Hz. Games and the desktop will feel smoother at the higher rate. This is very common after a driver update or a new cable.`,
        `Skjermen støtter ${d.max} Hz på ${d.res}, men er satt til ${d.current} Hz. Spill og skrivebordet føles jevnere med høyere frekvens. Dette skjer ofte etter en driveroppdatering eller ny kabel.`),
      risk: 'low', evidence: `${d.res} @ ${d.current}/${d.max} Hz`,
      tweak: d.modeId != null ? { id: 'lx.refresh', output: d.id, mode: d.modeId, prevMode: d.currentModeId, confirm: true } : undefined,
      action: d.modeId == null ? { type: 'url', url: 'ms-settings:display-advanced', label: L('Open display settings', 'Åpne skjerminnstillinger') } : undefined,
      steps: d.modeId == null ? [L('In "Advanced display", choose the highest refresh rate. Windows asks you to keep it, and reverts after 15 seconds if the screen goes black.', 'Under «Avansert skjerm», velg høyeste oppdateringsfrekvens. Windows spør om du vil beholde den, og går tilbake etter 15 sekunder hvis skjermen blir svart.')] : undefined,
    });
  }

  if (f.powerPlan === PLANS.saver && !f.battery) add({
    id: 'win.powerplan', impact: 'high', kind: 'tweak', risk: 'none',
    title: L('Power saver plan is on', 'Strømsparing er på'),
    detail: L('A desktop PC on the Power saver plan holds the processor back. Balanced lets it boost fully when needed and still saves power at idle.', 'En stasjonær PC på strømsparing holder prosessoren tilbake. Balansert lar den gi full fart når det trengs og sparer fortsatt strøm i hvile.'),
    tweak: { id: 'win.powerplan', value: PLANS.balanced, prev: f.powerPlan },
  });

  if (f.powerProfile === 'power-saver' && !f.battery) add({
    id: 'lx.powerprofile', impact: 'high', kind: 'tweak',
    title: L('Power saver profile is on', 'Strømsparingsprofil er på'),
    detail: L('The system power profile is set to power-saver, which limits CPU and GPU clocks. Balanced boosts fully when needed.', 'Systemets strømprofil er satt til strømsparing, som begrenser klokkefrekvensen til CPU og GPU. Balansert gir full fart når det trengs.'),
    tweak: { id: 'lx.powerprofile', value: 'balanced', prev: f.powerProfile },
  });

  if (f.cpuDriver === 'acpi-cpufreq' && f.governor === 'powersave') add({
    id: 'lx.governor', impact: 'high', kind: 'info', risk: 'low',
    title: L('The processor is locked to its lowest speed', 'Prosessoren er låst til laveste hastighet'),
    detail: L('With the acpi-cpufreq driver, the "powersave" governor keeps the CPU at its minimum clock. Switch to "schedutil" (for example with cpupower), or enable amd-pstate in the kernel options.', 'Med driveren acpi-cpufreq holder «powersave» prosessoren på laveste klokkefrekvens. Bytt til «schedutil» (for eksempel med cpupower), eller slå på amd-pstate i kjerneparameterne.'),
    evidence: `${f.cpuDriver} / ${f.governor}`,
  });

  if (f.gameMode === 0) add({
    id: 'win.gamemode', impact: 'medium', kind: 'tweak',
    title: L('Windows Game Mode is off', 'Windows spillmodus er av'),
    detail: L('Game Mode stops Windows Update from installing drivers or restarting during games and gives the game priority. It is on by default; turning it back on is safe.', 'Spillmodus hindrer Windows Update i å installere drivere eller starte på nytt mens du spiller, og gir spillet forrang. Den er på som standard, og det er trygt å slå den på igjen.'),
    tweak: { id: 'win.gamemode', value: 1, prev: f.gameMode },
  });

  if (f.bgRecord === 1) add({
    id: 'win.bgrecord', impact: 'medium', kind: 'tweak',
    title: L('Background recording is on', 'Bakgrunnsopptak er på'),
    detail: L('Xbox Game Bar keeps recording the last minutes of every game so you can save clips. This uses the graphics card’s video encoder and some performance all the time. Turn it off if you do not use “Record what happened”.', 'Xbox Game Bar tar hele tiden opp de siste minuttene av spillet så du kan lagre klipp. Det bruker videokoderen på skjermkortet og litt ytelse hele tiden. Slå det av hvis du ikke bruker «Ta opp det som skjedde».'),
    tweak: { id: 'win.bgrecord', value: 0, prev: f.bgRecord },
  });

  const modernGpu = (f.gpus || []).some((g) => /RTX\s*[45]\d{2}|RX\s*[79]\d{3}|Arc\s*[AB]\d/i.test(g.name || ''));
  if (f.hags === 1 && modernGpu) add({
    id: 'win.hags', impact: 'low', kind: 'open',
    title: L('Hardware-accelerated GPU scheduling is off', 'Maskinvareakselerert GPU-planlegging er av'),
    detail: L('Your graphics card supports it, and frame generation (DLSS 3/4, AMD Fluid Motion Frames) needs it. It can slightly lower input lag. Turning it on needs a restart.', 'Skjermkortet støtter det, og bildegenerering (DLSS 3/4, AMD Fluid Motion Frames) krever det. Det kan senke forsinkelsen litt. Krever omstart.'),
    action: { type: 'url', url: 'ms-settings:display-advancedgraphics', label: L('Open graphics settings', 'Åpne grafikkinnstillinger') },
  });

  if (f.hvci) add({
    id: 'win.vbs', impact: 'low', kind: 'info', risk: 'medium',
    title: L('Memory integrity is on (good for security, small cost in games)', 'Minneintegritet er på (bra for sikkerhet, litt kostnad i spill)'),
    detail: L('Memory integrity (VBS/HVCI) blocks malicious drivers. In some games it costs a few percent of FPS. Fjordwatch recommends leaving it on; only turn it off if you have measured a real difference and accept the lower protection.', 'Minneintegritet (VBS/HVCI) blokkerer skadelige drivere. I noen spill koster det noen prosent FPS. Fjordwatch anbefaler å la det være på; slå det bare av hvis du har målt en reell forskjell og godtar svakere beskyttelse.'),
    action: { type: 'url', url: 'windowsdefender://coreisolation', label: L('Open Core isolation', 'Åpne Kjerneisolering') },
  });

  if (f.ssd && f.fstrim === 'disabled' && !f.rootDiscard) add({
    id: 'lx.fstrim', impact: 'medium', kind: 'tweak', risk: 'none',
    title: L('Weekly SSD trim is off', 'Ukentlig SSD-trim er av'),
    detail: L('Without trim, an SSD slowly gets slower to write and wears faster. The fstrim timer trims once a week.', 'Uten trim blir en SSD gradvis tregere å skrive til og slites raskere. fstrim-timeren trimmer én gang i uka.'),
    tweak: { id: 'lx.fstrim', value: 'enabled', prev: 'disabled' },
  });

  if (f.platform === 'linux' && f.gamemode === false && f.steam) add({
    id: 'lx.gamemode', impact: 'low', kind: 'tweak', risk: 'none',
    title: L('Feral GameMode is not installed', 'Feral GameMode er ikke installert'),
    detail: L('GameMode raises the CPU and GPU performance level while a game runs. After installing, add “gamemoderun %command%” to a game’s Steam launch options.', 'GameMode øker ytelsesnivået til CPU og GPU mens et spill kjører. Etter installasjon, legg «gamemoderun %command%» i startvalgene til spillet i Steam.'),
    tweak: { id: 'lx.gamemode', value: 'installed', prev: 'missing' },
  });

  if (f.platform === 'linux' && f.swapCount === 0 && f.ramGB && f.ramGB <= 16) add({
    id: 'lx.swap', impact: 'medium', kind: 'info',
    title: L('No swap or zram', 'Ingen swap eller zram'),
    detail: L('With 16 GB RAM or less and no swap, programs are killed when memory runs out. Compressed RAM swap (zram) prevents this at almost no cost. On CachyOS, install cachyos-settings or zram-generator.', 'Med 16 GB RAM eller mindre og ingen swap blir programmer stoppet når minnet går tomt. Komprimert RAM-swap (zram) hindrer dette nesten uten kostnad. På CachyOS: installer cachyos-settings eller zram-generator.'),
  });

  if (f.sysFree != null && f.sysSize && (f.sysFree / f.sysSize < 0.1 || f.sysFree < 15e9)) add({
    id: 'disk.full', impact: f.sysFree < 5e9 ? 'high' : 'medium', kind: 'goto',
    title: L('The system drive is almost full', 'Systemdisken er nesten full'),
    detail: L(`Only ${Math.round(f.sysFree / 1e9)} GB is free. Updates can fail, and a nearly full SSD gets slower.`, `Bare ${Math.round(f.sysFree / 1e9)} GB er ledig. Oppdateringer kan feile, og en nesten full SSD blir tregere.`),
    action: { type: 'goto', tab: 'storage', label: L('Find what takes space', 'Finn hva som tar plass') },
    evidence: `${Math.round(f.sysFree / 1e9)} / ${Math.round(f.sysSize / 1e9)} GB`,
  });

  for (const lk of (f.leaks || []).slice(0, 3)) add({
    id: 'leak:' + lk.name, impact: 'medium', kind: 'info',
    title: L(`${lk.name} keeps using more memory`, `${lk.name} bruker stadig mer minne`),
    detail: L(`It grew from ${lk.fromMB} MB to ${lk.toMB} MB in ${lk.hours} hours (about ${lk.perHourMB} MB per hour). Restarting it frees the memory; if it keeps happening, update the program.`, `Det vokste fra ${lk.fromMB} MB til ${lk.toMB} MB på ${lk.hours} timer (omtrent ${lk.perHourMB} MB i timen). Å starte det på nytt frigjør minnet; hvis det fortsetter, oppdater programmet.`),
    evidence: `+${lk.perHourMB} MB/h`,
  });

  for (const hg of (f.hogs || []).filter((x) => x.avgCpu >= 5 && x.presence >= 50).slice(0, 3)) add({
    id: 'hog:' + hg.name, impact: hg.avgCpu >= 15 ? 'medium' : 'low', kind: 'info',
    title: L(`${hg.name} uses CPU in the background`, `${hg.name} bruker prosessor i bakgrunnen`),
    detail: L(`On average ${hg.avgCpu}% of the CPU (peaks of ${hg.maxCpu}%) over the last day, outside games. If you do not need it running, close it or turn it off at startup.`, `I snitt ${hg.avgCpu} % av prosessoren (topper på ${hg.maxCpu} %) det siste døgnet, utenom spill. Hvis du ikke trenger at det kjører, lukk det eller slå det av ved oppstart.`),
    evidence: `${hg.avgCpu}% avg`,
  });

  const enabledStartup = (f.startup || []).filter((s) => s.enabled).length;
  if (enabledStartup >= 12) add({
    id: 'startup.many', impact: 'low', kind: 'goto',
    title: L(`${enabledStartup} programs start with the PC`, `${enabledStartup} programmer starter med PC-en`),
    detail: L('Each one makes startup slower and many keep running in the background. Turn off the ones you do not need right away.', 'Hvert av dem gjør oppstarten tregere, og mange fortsetter å kjøre i bakgrunnen. Slå av de du ikke trenger med en gang.'),
    action: { type: 'goto', tab: 'overview', label: L('Review startup programs', 'Se gjennom oppstartsprogrammer') },
  });

  if (f.maxTemp7d != null && f.maxTemp7d >= 100) add({
    id: 'heat', impact: 'high', kind: 'goto',
    title: L(`A part reached ${Math.round(f.maxTemp7d)} °C this week`, `En del nådde ${Math.round(f.maxTemp7d)} °C denne uka`),
    detail: L('At this temperature the CPU or GPU slows itself down to stay safe, which costs performance. Check for dust, fan curves and that the cooler is seated well, then run the cooling stress test.', 'Ved denne temperaturen senker CPU eller GPU farten for å beskytte seg, og det koster ytelse. Sjekk for støv, viftekurver og at kjøleren sitter godt, og kjør så stresstesten for kjøling.'),
    action: { type: 'goto', tab: 'stress', label: L('Open stress test', 'Åpne stresstest') },
  });

  for (const [k, name] of [['cpuMulti', L('CPU', 'Prosessor')], ['disk', L('Disk', 'Disk')], ['gpu', L('Graphics', 'Grafikk')]]) {
    const tr = f.bench && f.bench[k];
    if (tr && tr.drop) add({
      id: 'bench:' + k, impact: 'medium', kind: 'goto',
      title: L(`${name} benchmark is ${-tr.change}% lower than usual`, `${name}-testen er ${-tr.change} % lavere enn vanlig`),
      detail: L('A drop like this usually means heat, a power setting or something running in the background. Run it again with nothing else open to confirm.', 'Et slikt fall skyldes som regel varme, en strøminnstilling eller noe som kjører i bakgrunnen. Kjør testen på nytt uten noe annet åpent for å bekrefte.'),
      action: { type: 'goto', tab: 'performance', label: L('Open benchmarks', 'Åpne ytelsestester') },
    });
  }

  return out.sort((a, b) => IMPACT[a.impact] - IMPACT[b.impact]);
}

// ---------- gathering facts ----------

// Lists displays with current and highest refresh rate at the current resolution.
const WIN_DISPLAYS = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
public class FwDisp {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct DEVMODE { [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string dmDeviceName; public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput; public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency, dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct DISPLAY_DEVICE { public int cb; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string DeviceName; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string DeviceString; public int StateFlags; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string DeviceID; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string DeviceKey; }
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplayDevices(string dev, uint i, ref DISPLAY_DEVICE dd, uint flags);
 public static List<string> Get() { var r = new List<string>();
  for (uint i = 0; ; i++) { var dd = new DISPLAY_DEVICE(); dd.cb = Marshal.SizeOf(dd); if (!EnumDisplayDevices(null, i, ref dd, 0)) break; if ((dd.StateFlags & 1) == 0) continue;
   var cur = new DEVMODE(); cur.dmSize = (short)Marshal.SizeOf(cur); if (!EnumDisplaySettings(dd.DeviceName, -1, ref cur)) continue;
   int max = 0; for (int m = 0; ; m++) { var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(dm); if (!EnumDisplaySettings(dd.DeviceName, m, ref dm)) break; if (dm.dmPelsWidth == cur.dmPelsWidth && dm.dmPelsHeight == cur.dmPelsHeight && dm.dmDisplayFrequency > max) max = dm.dmDisplayFrequency; }
   var mon = new DISPLAY_DEVICE(); mon.cb = Marshal.SizeOf(mon); string name = EnumDisplayDevices(dd.DeviceName, 0, ref mon, 0) ? mon.DeviceString : "";
   r.Add(dd.DeviceName + "|" + name + "|" + cur.dmPelsWidth + "x" + cur.dmPelsHeight + "|" + cur.dmDisplayFrequency + "|" + max); }
  return r; }
}
'@ -ErrorAction SilentlyContinue
`;

const WIN_FACTS = `${WIN_DISPLAYS}
$o = [ordered]@{}
$o.ram = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue | ForEach-Object { [ordered]@{ speed = $_.Speed; configured = $_.ConfiguredClockSpeed; part = ([string]$_.PartNumber).Trim() } })
$o.gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object { [ordered]@{ name = $_.Name } })
try { $o.displays = @([FwDisp]::Get()) } catch { $o.displays = @() }
$o.powerPlan = ((powercfg /getactivescheme) -join ' ')
$gb = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -ErrorAction SilentlyContinue
$o.gameMode = if ($gb -and $null -ne $gb.AutoGameModeEnabled) { [int]$gb.AutoGameModeEnabled } else { $null }
$dvr = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -ErrorAction SilentlyContinue
$o.bgRecord = if ($dvr -and $null -ne $dvr.HistoricalCaptureEnabled) { [int]$dvr.HistoricalCaptureEnabled } else { $null }
$g = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -ErrorAction SilentlyContinue
$o.hags = if ($g -and $null -ne $g.HwSchMode) { [int]$g.HwSchMode } else { $null }
$dg = Get-CimInstance -Namespace root\\Microsoft\\Windows\\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction SilentlyContinue
$o.hvci = [bool]($dg -and ($dg.SecurityServicesRunning -contains 2))
$o.battery = [bool](Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)
$d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$env:SystemDrive'" -ErrorAction SilentlyContinue
$o.sysFree = [double]$d.FreeSpace; $o.sysSize = [double]$d.Size
$o | ConvertTo-Json -Depth 4 -Compress`;

function parseWinFacts(o) {
  const plan = String(o.powerPlan || '').match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  const displays = (o.displays || []).map((s) => {
    const [id, name, res, cur, max] = String(s).split('|');
    return { id, name: name || id, res, current: Number(cur), max: Number(max) };
  });
  return { ...o, platform: 'windows', powerPlan: plan ? plan[0].toLowerCase() : null, displays };
}

// kscreen-doctor -j (KDE Plasma): current and best refresh rate at the current size.
function parseKscreen(json) {
  let d; try { d = typeof json === 'string' ? JSON.parse(json) : json; } catch { return []; }
  return (d.outputs || []).filter((o) => o.enabled && o.connected !== false).map((o) => {
    const modes = o.modes || [];
    const cur = modes.find((m) => String(m.id) === String(o.currentModeId));
    if (!cur) return null;
    const same = modes.filter((m) => m.size && cur.size && m.size.width === cur.size.width && m.size.height === cur.size.height);
    const best = same.reduce((a, b) => (b.refreshRate > a.refreshRate ? b : a), cur);
    return { id: o.name, name: o.name, res: `${cur.size.width}x${cur.size.height}`, current: Math.round(cur.refreshRate), max: Math.round(best.refreshRate), modeId: best.id !== cur.id ? String(best.id) : null, currentModeId: String(cur.id) };
  }).filter(Boolean);
}

function parseUdevMemory(text) {
  const p = {};
  for (const l of String(text).split('\n')) { const m = l.match(/^MEMORY_DEVICE_(\d+)_(\w+)=(.*)$/); if (m) (p[m[1]] = p[m[1]] || {})[m[2]] = m[3].trim(); }
  return Object.values(p).filter((x) => x.SIZE && x.SIZE !== '0').map((x) => ({ speed: Number(x.SPEED_MTS) || 0, configured: Number(x.CONFIGURED_SPEED_MTS) || 0, part: x.PART_NUMBER || '' }));
}

const read = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };

async function linuxFacts() {
  const out = { platform: 'linux', ramGB: Math.round(os.totalmem() / 1073741824) };
  const [pp, fst, ks, udev, gm] = await Promise.all([
    run('powerprofilesctl', ['get'], { timeout: 8000 }),
    run('systemctl', ['is-enabled', 'fstrim.timer'], { timeout: 8000 }),
    run('kscreen-doctor', ['-j'], { timeout: 8000 }),
    run('udevadm', ['info', '-q', 'property', '-p', '/sys/devices/virtual/dmi/id'], { timeout: 8000 }),
    run('sh', ['-c', 'command -v gamemoderun'], { timeout: 5000 }),
  ]);
  out.powerProfile = pp.code === 0 ? pp.stdout.trim() : null;
  out.fstrim = fst.stdout.trim() || null;
  out.displays = ks.code === 0 ? parseKscreen(ks.stdout) : [];
  out.ram = udev.code === 0 ? parseUdevMemory(udev.stdout) : [];
  out.gamemode = gm.code === 0;
  out.steam = fs.existsSync(os.homedir() + '/.local/share/Steam') || fs.existsSync(os.homedir() + '/.steam');
  out.cpuDriver = read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_driver') || null;
  out.governor = read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor') || null;
  out.battery = (() => { try { return fs.readdirSync('/sys/class/power_supply').some((x) => /^BAT/.test(x)); } catch { return false; } })();
  try { out.ssd = fs.readdirSync('/sys/block').filter((b) => !/^(loop|zram|ram|sr)/.test(b)).some((b) => read(`/sys/block/${b}/queue/rotational`) === '0'); } catch { out.ssd = false; }
  const root = read('/proc/mounts').split('\n').map((l) => l.split(' ')).find((x) => x[1] === '/');
  out.rootDiscard = !!(root && /(^|,)discard/.test(root[3] || ''));
  out.swapCount = read('/proc/swaps').split('\n').slice(1).filter(Boolean).length;
  try { const s = fs.statfsSync('/'); out.sysFree = s.bavail * s.bsize; out.sysSize = s.blocks * s.bsize; } catch {}
  return out;
}

async function windowsFacts() {
  const r = await ps(WIN_FACTS, { timeout: 60000 });
  let o = {};
  try { o = JSON.parse(r.stdout.trim()); } catch { throw new Error('Could not read system settings: ' + (r.stderr || r.stdout).slice(0, 300)); }
  return parseWinFacts(o);
}

// ctx: { resourceReport(), benchmarks(), listStartup(), readTemps() }
async function gather(ctx = {}) {
  const facts = IS_WIN ? await windowsFacts() : await linuxFacts();
  try { const rr = ctx.resourceReport ? await ctx.resourceReport() : null; if (rr && rr.samples >= 30) { facts.hogs = rr.hogs; facts.leaks = rr.leaks; } } catch {}
  try { const b = ctx.benchmarks ? await ctx.benchmarks() : null; if (b) facts.bench = { cpuMulti: b.cpu && b.cpu.multi, disk: b.disk && b.disk.write, gpu: b.gpu && b.gpu.score }; } catch {}
  try { const s = ctx.listStartup ? await ctx.listStartup() : null; facts.startup = (s && s.items) || []; } catch {}
  try {
    const t = (ctx.readTemps ? ctx.readTemps() : []).filter((x) => Date.now() - x.t < 7 * 864e5 && typeof x.max === 'number' && !x.stress);
    facts.maxTemp7d = t.length ? Math.max(...t.map((x) => x.max)) : null;
  } catch {}
  return facts;
}

// ---------- reversible changes ----------
const reg = (keyPath, name, value) => `New-Item -Path '${keyPath}' -Force -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty -Path '${keyPath}' -Name '${name}' -Value ${Number(value)} -Type DWord`;
const regDel = (keyPath, name) => `Remove-ItemProperty -Path '${keyPath}' -Name '${name}' -ErrorAction SilentlyContinue`;
const KEYS = { 'win.gamemode': ['HKCU:\\Software\\Microsoft\\GameBar', 'AutoGameModeEnabled'], 'win.bgrecord': ['HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'HistoricalCaptureEnabled'] };
const safeId = (s) => /^[\w.:-]{1,64}$/.test(String(s));

// Applies (or undoes, when undo=true) a tweak. Returns { code }.
async function setTweak(tw, undo = false) {
  const v = undo ? tw.prev : tw.value;
  switch (tw.id) {
    case 'win.powerplan': {
      if (!/^[0-9a-f-]{36}$/i.test(String(v))) throw new Error('Bad plan');
      return run('powercfg', ['/setactive', String(v)], { timeout: 20000 });
    }
    case 'win.gamemode': case 'win.bgrecord': {
      const [k, n] = KEYS[tw.id];
      return ps(v == null ? regDel(k, n) : reg(k, n, v), { timeout: 20000 });
    }
    case 'lx.powerprofile': {
      if (!['balanced', 'performance', 'power-saver'].includes(v)) throw new Error('Bad profile');
      return run('powerprofilesctl', ['set', v], { timeout: 20000 });
    }
    case 'lx.fstrim':
      return pkexec('systemctl', [v === 'enabled' ? 'enable' : 'disable', '--now', 'fstrim.timer'], { timeout: 120000 });
    case 'lx.gamemode':
      return v === 'installed' ? pkexec('pacman', ['-S', '--needed', '--noconfirm', 'gamemode'], { timeout: 600000 }) : pkexec('pacman', ['-R', '--noconfirm', 'gamemode'], { timeout: 600000 });
    case 'lx.refresh': {
      const mode = undo ? tw.prevMode : tw.mode;
      if (!safeId(tw.output) || !safeId(mode)) throw new Error('Bad mode');
      return run('kscreen-doctor', [`output.${tw.output}.mode.${mode}`], { timeout: 20000 });
    }
    default: throw new Error('Unknown change ' + tw.id);
  }
}

function demoFacts() {
  return {
    platform: 'linux', ramGB: 32, ram: [{ speed: 4800, configured: 4800, part: 'F5-6000J3038F16G' }, { speed: 4800, configured: 4800, part: 'F5-6000J3038F16G' }],
    displays: [{ id: 'DP-1', name: 'DP-1', res: '2560x1440', current: 60, max: 165, modeId: '7', currentModeId: '3' }],
    powerProfile: 'balanced', fstrim: 'disabled', ssd: true, rootDiscard: false, gamemode: false, steam: true, swapCount: 1,
    sysFree: 180e9, sysSize: 1000e9,
    leaks: [{ name: 'plasmashell', pid: 1834, fromMB: 410, toMB: 1650, hours: 9.5, perHourMB: 131 }],
    hogs: [{ name: 'baloo_file_extractor', avgCpu: 6.8, maxCpu: 98, maxRssMB: 380, presence: 64 }],
    bench: { cpuMulti: { last: 29124, median: 32700, change: -11, drop: true } }, startup: [], maxTemp7d: 88,
  };
}

module.exports = { demoFacts, evaluate, gather, setTweak, ratedFromPart, ramSpeed, parseKscreen, parseUdevMemory, parseWinFacts, PLANS };
