// Turns raw log events into grouped, plain-language problems with suggested
// fixes. Windows rules use event provider + ID + event properties (not the
// message text) so they work on any Windows display language.
const { L } = require('./i18n');

const BUGCHECKS = () => ({
  0x116: ['VIDEO_TDR_FAILURE', L('The graphics driver stopped responding and could not recover.', 'Grafikkdriveren sluttet å svare og klarte ikke å komme seg.'), 'gpu'],
  0x117: ['VIDEO_TDR_TIMEOUT_DETECTED', L('The graphics driver stopped responding.', 'Grafikkdriveren sluttet å svare.'), 'gpu'],
  0x124: ['WHEA_UNCORRECTABLE_ERROR', L('The CPU or another hardware part reported a fatal error. Often caused by overclocking, undervolting (Curve Optimizer/PBO), EXPO memory profiles or an outdated BIOS.', 'Prosessoren eller annen maskinvare meldte en kritisk feil. Skyldes ofte overklokking, undervolting (Curve Optimizer/PBO), EXPO-minneprofiler eller utdatert BIOS.'), 'hw'],
  0x1a: ['MEMORY_MANAGEMENT', L('Memory problem. Can be faulty or unstable RAM (EXPO/XMP), or a bad driver.', 'Minneproblem. Kan være defekt eller ustabilt RAM (EXPO/XMP), eller en dårlig driver.'), 'ram'],
  0x50: ['PAGE_FAULT_IN_NONPAGED_AREA', L('A driver or faulty RAM accessed invalid memory.', 'En driver eller defekt RAM brukte ugyldig minne.'), 'ram'],
  0x0a: ['IRQL_NOT_LESS_OR_EQUAL', L('A driver accessed memory it should not. Usually a buggy driver, sometimes RAM.', 'En driver brukte minne den ikke skulle. Oftest en feil i en driver, noen ganger RAM.'), 'driver'],
  0xd1: ['DRIVER_IRQL_NOT_LESS_OR_EQUAL', L('A driver accessed memory it should not.', 'En driver brukte minne den ikke skulle.'), 'driver'],
  0x3b: ['SYSTEM_SERVICE_EXCEPTION', L('A driver or system component crashed.', 'En driver eller systemkomponent krasjet.'), 'driver'],
  0x7e: ['SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', L('A driver crashed.', 'En driver krasjet.'), 'driver'],
  0xef: ['CRITICAL_PROCESS_DIED', L('A core Windows process stopped. Often damaged system files.', 'En viktig Windows-prosess stoppet. Ofte skadde systemfiler.'), 'sys'],
  0x133: ['DPC_WATCHDOG_VIOLATION', L('A driver (often storage or chipset) took too long to respond.', 'En driver (ofte lagring eller brikkesett) brukte for lang tid på å svare.'), 'driver'],
  0x9f: ['DRIVER_POWER_STATE_FAILURE', L('A driver failed during sleep or wake.', 'En driver feilet under dvale eller oppvåkning.'), 'driver'],
  0x139: ['KERNEL_SECURITY_CHECK_FAILURE', L('Windows found corrupted data in the kernel. Drivers or RAM.', 'Windows fant ødelagte data i kjernen. Drivere eller RAM.'), 'driver'],
  0x1e: ['KMODE_EXCEPTION_NOT_HANDLED', L('A kernel driver crashed.', 'En kjernedriver krasjet.'), 'driver'],
});

const GPU_MODULES = /^(amd|ati|aticfx|atio|atidxx|amdxc|amdxx|amdvlk|amdihk|nvwgf|nvoglv|nvd3dum|nvlddmkm|igd|igxelpicd)/i;

const ADVICE = () => ({
  gpu: [L('Update or clean-reinstall the graphics driver (for AMD, use the AMD Cleanup Utility, then install the latest Adrenalin).', 'Oppdater eller reinstaller grafikkdriveren rent (for AMD: bruk AMD Cleanup Utility, og installer så nyeste Adrenalin).'), L('Remove any GPU overclock or undervolt.', 'Fjern eventuell overklokking eller undervolting av skjermkortet.')],
  hw: [L('Turn off overclocks, PBO/Curve Optimizer and EXPO in BIOS to test stability.', 'Slå av overklokking, PBO/Curve Optimizer og EXPO i BIOS for å teste stabiliteten.'), L('Update the motherboard BIOS from the manufacturer site.', 'Oppdater hovedkortets BIOS fra produsentens nettside.'), L('Check temperatures under load (Stress test tab).', 'Sjekk temperaturer under belastning (fanen Stresstest).')],
  ram: [L('Run a memory test.', 'Kjør en minnetest.'), L('If EXPO/XMP is on, try turning it off to see if crashes stop.', 'Hvis EXPO/XMP er på, prøv å slå det av for å se om krasjene stopper.')],
  driver: [L('Install pending driver updates.', 'Installer ventende driveroppdateringer.'), L('Open Crash dumps on the Problems tab to see which driver caused it.', 'Åpne Krasjdumper under Problemer for å se hvilken driver som var årsaken.')],
  sys: [L('Repair the Windows image (DISM), then system files (SFC).', 'Reparer Windows-avbildningen (DISM), og deretter systemfilene (SFC).')],
});

const ADVICE_FIXES = {
  gpu: [], hw: [], ram: [{ id: 'win.memtest' }], driver: [{ id: 'updates' }, { id: 'dumps' }], sys: [{ id: 'win.dism' }, { id: 'win.sfc' }],
};

function hex(n) { return '0x' + Number(n).toString(16).padStart(8, '0').toUpperCase(); }

function windowsRule(e) {
  const src = e.source || '';
  const id = Number(e.id);
  const p = e.props || [];

  if (src === 'Microsoft-Windows-Kernel-Power' && id === 41) {
    const code = Number(p[0]) || 0;
    return {
      rule: 'win.kp41', key: 'kp41', severity: 'high',
      title: L('Unexpected shutdown or restart', 'Uventet avslutning eller omstart'),
      explanation: code
        ? L.t("Windows restarted after a blue screen (bug check {0}).", "Windows startet på nytt etter en blåskjerm (feilkode {0}).", [hex(code)])
        : L('The PC turned off or restarted without shutting down properly and no blue screen was recorded. Typical causes are a hard freeze, power loss, an unstable overclock/undervolt or EXPO setting, or the power supply.', 'PC-en slo seg av eller startet på nytt uten å avslutte ordentlig, og ingen blåskjerm ble registrert. Vanlige årsaker er full frys, strømbrudd, ustabil overklokking/undervolting eller EXPO, eller strømforsyningen.'),
      advice: [L('Look at the Timeline for what happened just before.', 'Se på Tidslinjen for hva som skjedde rett før.'), ...ADVICE().hw],
      fixes: [],
    };
  }

  if (src === 'Microsoft-Windows-WER-SystemErrorReporting' || (src === 'BugCheck' && id === 1001)) {
    const code = parseInt(String(p[0] || '').replace(/^0x/i, ''), 16);
    const info = BUGCHECKS()[code];
    return {
      rule: 'win.bsod', key: 'bsod:' + (info ? info[0] : (isNaN(code) ? 'unknown' : hex(code))), severity: 'high',
      title: info ? L.t("Blue screen: {0}", "Blåskjerm: {0}", [info[0]]) : L('Blue screen (system crash)', 'Blåskjerm (systemkrasj)'),
      explanation: info ? info[1] : L('Windows crashed with a blue screen. A crash dump was saved in C:\\Windows\\Minidump.', 'Windows krasjet med blåskjerm. En krasjdump ble lagret i C:\\Windows\\Minidump.'),
      advice: info ? ADVICE()[info[2]] : ADVICE().driver,
      fixes: info ? ADVICE_FIXES[info[2]] : [{ id: 'updates' }, { id: 'dumps' }],
    };
  }

  if (src === 'EventLog' && id === 6008) {
    return {
      rule: 'win.unexpected', key: 'unexpected', severity: 'medium',
      title: L('Previous shutdown was unexpected', 'Forrige avslutning var uventet'),
      explanation: L('Windows noticed at startup that it had not been shut down properly.', 'Windows merket ved oppstart at den ikke var avsluttet ordentlig.'),
      advice: [L('Look at the Timeline for what happened just before.', 'Se på Tidslinjen for hva som skjedde rett før.')], fixes: [],
    };
  }

  if (src === 'Microsoft-Windows-WHEA-Logger') {
    const fatal = id === 18 || id === 1 || e.level <= 2;
    return {
      rule: 'win.whea', key: 'whea:' + (fatal ? 'fatal' : 'corrected'), severity: fatal ? 'high' : 'medium',
      title: fatal ? L('Fatal hardware error (WHEA)', 'Kritisk maskinvarefeil (WHEA)') : L('Corrected hardware errors (WHEA)', 'Korrigerte maskinvarefeil (WHEA)'),
      explanation: fatal
        ? L('The CPU, memory or PCIe bus reported an error it could not correct. On Ryzen systems this almost always points to an unstable overclock/undervolt or memory profile.', 'Prosessoren, minnet eller PCIe-bussen meldte en feil den ikke kunne rette. På Ryzen-systemer peker dette nesten alltid på ustabil overklokking/undervolting eller minneprofil.')
        : L('Hardware reported errors it was able to correct. A few are harmless; many in a short time means something is on the edge of stability (often PCIe or an undervolt).', 'Maskinvaren meldte feil den klarte å rette. Noen få er ufarlige; mange på kort tid betyr at noe er på grensen til ustabilt (ofte PCIe eller undervolting).'),
      advice: ADVICE().hw, fixes: [],
    };
  }

  if (src === 'Display' && id === 4101) {
    return {
      rule: 'win.tdr', key: 'tdr', severity: 'medium',
      title: L('Graphics driver stopped responding and recovered', 'Grafikkdriveren sluttet å svare og kom seg igjen'),
      explanation: L('The screen probably went black for a moment. The GPU driver hung and Windows reset it.', 'Skjermen ble sannsynligvis svart et øyeblikk. Grafikkdriveren hang og Windows startet den på nytt.'),
      advice: ADVICE().gpu, fixes: [],
    };
  }

  if (src === 'Application Error' && id === 1000) {
    const app = p[0] || 'Unknown app';
    const mod = p[3] || '';
    const gpu = GPU_MODULES.test(mod);
    const sys = /^(ntdll|kernelbase|ucrtbase|msvcp|vcruntime)/i.test(mod);
    return {
      rule: 'win.appcrash', key: 'app:' + app.toLowerCase(), severity: 'medium',
      title: L.t("{0} crashed", "{0} krasjet", [app]),
      explanation: mod
        ? L.t("The crash happened in {0}.", "Krasjet skjedde i {0}.", [mod]) + (gpu ? L(' That file belongs to the graphics driver, so the driver is the likely cause.', ' Den filen hører til grafikkdriveren, så driveren er den sannsynlige årsaken.') : sys ? L(' That is a shared Windows library, so the app itself is usually the cause rather than Windows.', ' Det er et felles Windows-bibliotek, så det er som regel appen selv og ikke Windows som er årsaken.') : '')
        : L('The app closed unexpectedly.', 'Appen lukket seg uventet.'),
      advice: gpu ? ADVICE().gpu : [L('Update the app.', 'Oppdater appen.'), L('If it keeps crashing, reinstall it or verify game files in its launcher.', 'Hvis den fortsetter å krasje, reinstaller den eller verifiser spillfilene i launcheren.')],
      fixes: gpu ? [] : [{ id: 'updates' }],
    };
  }

  if (src === 'Application Hang' && id === 1002) {
    const app = p[0] || 'Unknown app';
    return {
      rule: 'win.hang', key: 'hang:' + app.toLowerCase(), severity: 'low',
      title: L.t("{0} stopped responding", "{0} sluttet å svare", [app]),
      explanation: L('The app froze and was closed.', 'Appen frøs og ble lukket.'),
      advice: [L('Update the app.', 'Oppdater appen.'), L('If this happens often, check for disk or memory problems.', 'Hvis dette skjer ofte, sjekk for disk- eller minneproblemer.')], fixes: [],
    };
  }

  if (/^(disk|Ntfs|stornvme|storahci|iaStorAC|volmgr|Microsoft-Windows-Ntfs)$/i.test(src)) {
    // Name the drive when the message does ("Volume A: …" / "Volum A: …"), so the
    // scan and repair run on that drive and not only on the system drive.
    const dm = /\bVolume?\s+([A-Z]):/i.exec(e.message || '');
    const drive = dm ? dm[1].toUpperCase() + ':' : null;
    const spot = /spotfix|punktreparasjon|spot ?fix|Repair-Volume/i.test(e.message || '');
    if (drive && spot) {
      return {
        rule: 'win.disk', key: 'disk:spot:' + drive, severity: 'medium',
        title: L.t('Drive {0} has file system errors to repair', 'Disk {0} har filsystemfeil som må repareres', [drive]),
        explanation: L.t('Windows found small errors in the file system on drive {0} and needs to repair them while nothing is using the drive. The drive itself is not reported as failing. The usual scan only checks the system drive (C:), which is why it says “no errors”.', 'Windows fant små feil i filsystemet på disk {0} og må reparere dem mens ingenting bruker disken. Selve disken er ikke meldt som defekt. Den vanlige skanningen sjekker bare systemdisken (C:), derfor sier den «ingen feil».', [drive]),
        advice: [L.t('Close programs that use files on {0} (games, launchers), then run “Repair drive {0}”.', 'Lukk programmer som bruker filer på {0} (spill, launchere), og kjør «Reparer disk {0}».', [drive]), L('If the drive cannot be taken offline now, the repair runs at the next restart instead.', 'Kan ikke disken kobles fra nå, kjøres reparasjonen ved neste omstart i stedet.')],
        fixes: [{ id: 'win.spotfix', arg: drive, label: L.t('Repair drive {0}', 'Reparer disk {0}', [drive]) }, { id: 'win.chkdsk', arg: drive, label: L.t('Scan drive {0}', 'Skann disk {0}', [drive]) }],
      };
    }
    return {
      rule: 'win.disk', key: 'disk:' + src.toLowerCase() + (drive ? ':' + drive : ''), severity: 'high',
      title: drive ? L.t('Disk or file system errors on {0}', 'Disk- eller filsystemfeil på {0}', [drive]) : L('Disk or file system errors', 'Disk- eller filsystemfeil'),
      explanation: L.t("The storage system ({0}) logged errors. This can mean a failing drive, a loose cable or file system damage.", "Lagringssystemet ({0}) logget feil. Det kan bety en disk som holder på å svikte, en løs kabel eller skade i filsystemet.", [src]),
      advice: [L('Back up important files.', 'Ta sikkerhetskopi av viktige filer.'), L('Check disk health on the Overview tab.', 'Sjekk diskhelsen på Oversikt-fanen.'), L('Scan the drive for errors.', 'Skann disken for feil.')],
      fixes: drive ? [{ id: 'win.chkdsk', arg: drive, label: L.t('Scan drive {0}', 'Skann disk {0}', [drive]) }, { id: 'win.spotfix', arg: drive, label: L.t('Repair drive {0}', 'Reparer disk {0}', [drive]) }] : [{ id: 'win.chkdsk' }, { id: 'win.spotfix' }],
    };
  }

  if (src === 'Microsoft-Windows-WindowsUpdateClient' && id === 20) {
    return {
      rule: 'win.wufail', key: 'wufail', severity: 'medium',
      title: L('Windows Update failed to install something', 'Windows Update klarte ikke å installere noe'),
      explanation: L.t("Failed update: {0}.", "Mislykket oppdatering: {1}.", [p[1] || p[0] || 'unknown', p[1] || p[0] || 'ukjent']),
      advice: [L('Reset the Windows Update cache, then try again.', 'Tilbakestill Windows Update-hurtigbufferen og prøv igjen.'), L('If it still fails, repair the Windows image (DISM).', 'Hvis den fortsatt feiler, reparer Windows-avbildningen (DISM).')],
      fixes: [{ id: 'win.wureset' }, { id: 'win.dism' }],
    };
  }

  if (src === 'Service Control Manager' && [7000, 7001, 7009, 7011, 7023, 7024, 7031, 7034].includes(id)) {
    const svc = p[0] || 'A service';
    return {
      rule: 'win.service', key: 'svc:' + svc.toLowerCase(), severity: 'low',
      title: L.t("Service problem: {0}", "Tjenesteproblem: {0}", [svc]),
      explanation: L('A background service failed to start or stopped unexpectedly. Often harmless if nothing seems broken.', 'En bakgrunnstjeneste klarte ikke å starte eller stoppet uventet. Ofte ufarlig hvis ingenting virker ødelagt.'),
      advice: [L('If it belongs to an app you uninstalled, it can be ignored.', 'Hvis den hører til en app du har avinstallert, kan den ignoreres.'), L('If a feature is broken, reinstall the app that owns this service.', 'Hvis noe ikke virker, reinstaller appen som eier tjenesten.')],
      fixes: [],
    };
  }

  if (/^(e1[a-z]express|e1i\w*|e2f\w*|rt640x64|rtcx21x64|Netwtw\d+|Netwbw\d+|mt79\w*|Microsoft-Windows-NDIS|Tcpip)$/i.test(src) && !(src === 'Tcpip' && id !== 4199)) {
    return {
      rule: 'win.net', key: 'net:' + src.toLowerCase(), severity: 'medium',
      title: L('Network adapter problems', 'Problemer med nettverkskortet'),
      explanation: L.t("The network driver ({0}) reported errors or a reset. Connections may have dropped.", "Nettverksdriveren ({0}) meldte feil eller en tilbakestilling. Tilkoblinger kan ha falt ut.", [src]),
      advice: [L('Update the network driver from the motherboard or chip maker (Intel, Realtek, MediaTek).', 'Oppdater nettverksdriveren fra hovedkort- eller brikkeprodusenten (Intel, Realtek, MediaTek).'), L('In Device Manager → adapter → Power Management, untick “Allow the computer to turn off this device to save power”.', 'I Enhetsbehandling → kortet → Strømstyring, fjern haken for «Tillat at datamaskinen slår av denne enheten for å spare strøm».'), L('Compare with drops on the Network tab.', 'Sammenlign med utfall på Nettverk-fanen.')],
      fixes: [{ id: 'win.dns' }],
    };
  }

  if ((src === 'Microsoft-Windows-DistributedCOM' && id === 10016) ||
      src === 'Microsoft-Windows-Time-Service' ||
      (src === 'Microsoft-Windows-DNS-Client' && id === 1014) ||
      src === 'ESENT' || (src === 'Schannel' && id === 36874) ||
      (src === 'Microsoft-Windows-Kernel-General' && id === 1)) {
    return { rule: 'noise', key: 'noise:' + src + ':' + id, severity: 'info', title: `${src} ${id}`, explanation: L('Known harmless message.', 'Kjent ufarlig melding.'), noise: true, advice: [], fixes: [] };
  }

  return {
    rule: 'other', key: `other:${src}:${id}`, severity: 'info',
    title: L.t("{0} (event {1})", "{0} (hendelse {1})", [src, id]),
    explanation: (e.message || '').split('\n')[0].slice(0, 200),
    advice: [], fixes: [],
  };
}

function linuxRule(e) {
  const msg = e.message || '';
  const src = e.source || '';

  if (e.log === 'coredump') {
    const exe = e.exe || e.props[0] || 'unknown';
    const name = exe.split('/').pop();
    return {
      rule: 'lx.coredump', key: 'core:' + exe, severity: 'medium',
      title: L.t("{0} crashed", "{0} krasjet", [name]),
      explanation: L.t("{0}. Full details: coredumpctl info {1}", "{0}. Alle detaljer: coredumpctl info {1}", [msg, exe]),
      advice: [L('Update the system; crashes are often fixed in newer versions.', 'Oppdater systemet; krasj blir ofte fikset i nyere versjoner.'), L('If it keeps crashing after updating, report it to the app’s bug tracker with the coredumpctl output.', 'Hvis den fortsatt krasjer etter oppdatering, rapporter det til appens feilsporing med utdataene fra coredumpctl.')],
      fixes: [{ id: 'updates' }],
    };
  }

  if (/amdgpu.*(ring \S+ timeout|GPU reset|gpu hang|page fault)/i.test(msg)) {
    return {
      rule: 'lx.gpuhang', key: 'gpuhang', severity: 'high',
      title: L('Graphics card hung or was reset', 'Skjermkortet hang eller ble tilbakestilt'),
      explanation: L('The amdgpu driver reported a GPU timeout or reset. The screen may have frozen or a game crashed.', 'amdgpu-driveren meldte tidsavbrudd eller tilbakestilling av skjermkortet. Skjermen kan ha frosset eller et spill krasjet.'),
      advice: [L('Update the system (newer kernel and Mesa often fix GPU hangs).', 'Oppdater systemet (nyere kjerne og Mesa fikser ofte heng).'), L('Remove any GPU overclock/undervolt (e.g. from LACT or CoreCtrl).', 'Fjern eventuell overklokking/undervolting av skjermkortet (f.eks. fra LACT eller CoreCtrl).'), L('If it started after a kernel update, try the LTS kernel (linux-cachyos-lts).', 'Hvis det startet etter en kjerneoppdatering, prøv LTS-kjernen (linux-cachyos-lts).')],
      fixes: [{ id: 'updates' }],
    };
  }

  if (/Machine check|mce: |Hardware Error/i.test(msg)) {
    return {
      rule: 'lx.mce', key: 'mce', severity: 'high',
      title: L('Hardware error (machine check)', 'Maskinvarefeil (machine check)'),
      explanation: L('The CPU reported a hardware error. On Ryzen this usually means an unstable overclock, undervolt or memory profile.', 'Prosessoren meldte en maskinvarefeil. På Ryzen betyr dette som regel ustabil overklokking, undervolting eller minneprofil.'),
      advice: ADVICE().hw, fixes: [],
    };
  }

  if (/(I\/O error|Buffer I\/O|nvme.*(timeout|reset|I\/O)|ata\d.*(error|failed)|BTRFS (error|critical)|EXT4-fs error)/i.test(msg)) {
    return {
      rule: 'lx.disk', key: 'disk', severity: 'high',
      title: L('Disk or file system errors', 'Disk- eller filsystemfeil'),
      explanation: L('The kernel logged storage errors. This can mean a failing drive, a loose cable or file system damage.', 'Kjernen logget lagringsfeil. Det kan bety en disk som holder på å svikte, en løs kabel eller skade i filsystemet.'),
      advice: [L('Back up important files.', 'Ta sikkerhetskopi av viktige filer.'), L('Check disk health.', 'Sjekk diskhelsen.')],
      fixes: [{ id: 'linux.smart' }],
    };
  }

  if (/Out of memory|oom-kill|invoked oom-killer|systemd-oomd.*Killed/i.test(msg)) {
    return {
      rule: 'lx.oom', key: 'oom', severity: 'medium',
      title: L('Programs were closed because memory ran out', 'Programmer ble lukket fordi minnet tok slutt'),
      explanation: L('The system ran out of RAM and stopped a program to stay responsive.', 'Systemet gikk tom for RAM og stoppet et program for å holde seg responsivt.'),
      advice: [L('Close heavy programs, or check which app uses a lot of memory.', 'Lukk tunge programmer, eller sjekk hvilken app som bruker mye minne.'), L('Make sure zram or a swap file is enabled.', 'Sørg for at zram eller en swapfil er slått på.')],
      fixes: [],
    };
  }

  if (/NETDEV WATCHDOG|r8169 .*(rtl_\w+_cond == 1|link down|PCIe link lost)|igc .*(PCIe link lost|Reset adapter|Detected Tx Unit Hang)|e1000e .*(Detected Hardware Unit Hang|Reset adapter)|iwlwifi .*(Microcode SW error|FW error|firmware crashed)|mt79\w+ .*(timeout|reset|Message \d+ \(seq \d+\) timeout)|ath1[01]k.*(firmware crashed|failed to)|rtw89.*(timeout|failed)/i.test(msg)) {
    const drv = (msg.match(/\b(r8169|igc|e1000e|iwlwifi|mt79\w+|ath1[01]k\w*|rtw89\w*)\b/) || [])[1] || 'network';
    return {
      rule: 'lx.net', key: 'net:' + drv, severity: 'medium',
      title: L('Network adapter problems', 'Problemer med nettverkskortet'),
      explanation: L.t("The {0} network driver reported a hang, reset or firmware crash. Connections may have dropped.", "Nettverksdriveren {0} meldte heng, tilbakestilling eller fastvarekrasj. Tilkoblinger kan ha falt ut.", [drv]),
      advice: [L('Update the system (kernel and linux-firmware).', 'Oppdater systemet (kjerne og linux-firmware).'), L('For Realtek r8169 cards, try the r8168 driver package; for Intel igc, turning off PCIe ASPM in BIOS often helps.', 'For Realtek r8169-kort, prøv driverpakken r8168; for Intel igc hjelper det ofte å slå av PCIe ASPM i BIOS.'), L('Compare with drops on the Network tab.', 'Sammenlign med utfall på Nettverk-fanen.')],
      fixes: [{ id: 'updates' }],
    };
  }

  if (src === 'systemd' && /Failed with result|Failed to start/.test(msg)) {
    const unit = e.unit || (msg.match(/(\S+\.(service|socket|timer|mount))/) || [])[1] || '';
    return {
      rule: 'lx.unit', key: 'unit:' + (unit || msg.slice(0, 40)), severity: 'low',
      title: unit ? L.t("Service failed: {0}", "Tjeneste feilet: {0}", [unit]) : L('A service failed', 'En tjeneste feilet'),
      explanation: msg.slice(0, 200),
      advice: [L('Restart the service. If it fails again, check its log with: journalctl -u ', 'Start tjenesten på nytt. Hvis den feiler igjen, sjekk loggen med: journalctl -u ') + (unit || '<unit>')],
      fixes: unit ? [{ id: 'linux.restartunit', arg: unit }] : [],
    };
  }

  if (/ACPI (BIOS )?Error|ACPI Error|AE_NOT_FOUND|ucsi_acpi|Bluetooth: hci0|kauditd|platform regulatory\.0|sp5100[_-]tco|tpm_crb|gkr-pam|pam_systemd_home/i.test(msg)) {
    return { rule: 'noise', key: 'noise:' + src, severity: 'info', title: `${src}`, explanation: L('Known harmless firmware or driver message.', 'Kjent ufarlig melding fra fastvare eller driver.'), noise: true, advice: [], fixes: [] };
  }

  return {
    rule: 'other', key: 'other:' + src, severity: 'info',
    title: L.t("Errors from {0}", "Feil fra {0}", [src]),
    explanation: msg.split('\n')[0].slice(0, 200),
    advice: [], fixes: [],
  };
}

const SEV_ORDER = { high: 0, medium: 1, low: 2, info: 3 };

// Extra rules from plugins (rule packs). Only used when no built-in rule
// recognised the event. Rules are data, never code.
let extraRules = [];
function setExtraRules(list) { extraRules = Array.isArray(list) ? list : []; }

function pluginRule(e, platform) {
  for (const r of extraRules) {
    const m = r.match || {};
    if (r.platform && r.platform !== 'any' && r.platform !== platform) continue;
    if (m.source && m.source !== e.source) continue;
    if (m.eventId != null && Number(m.eventId) !== Number(e.id)) continue;
    if (m.message) { try { if (!new RegExp(m.message, 'i').test(e.message || '')) continue; } catch { continue; } }
    if (!m.source && m.eventId == null && !m.message) continue;
    const tx = (o) => (typeof o === 'string' ? o : (o && (o[require('./i18n').getLang()] || o.en)) || '');
    return {
      rule: 'plugin:' + r.id, key: 'plugin:' + r.id, severity: ['high', 'medium', 'low', 'info'].includes(r.severity) ? r.severity : 'low',
      title: tx(r.title) || r.id, explanation: tx(r.text), advice: (r.advice || []).map(tx).filter(Boolean), fixes: [],
      plugin: r.plugin || '', noise: !!r.noise,
    };
  }
  return null;
}

function ruleFor(platform) {
  const base = platform === 'windows' ? windowsRule : linuxRule;
  return (e) => {
    const r = base(e);
    if (r.rule !== 'other' || !extraRules.length) return r;
    return pluginRule(e, platform) || r;
  };
}

function analyze(events, platform) {
  const rule = ruleFor(platform);
  const groups = new Map();
  for (const e of events) {
    const r = rule(e);
    const g = groups.get(r.key);
    const slim = { time: e.time, source: e.source, id: e.id, props: (e.props || []).slice(0, 14), message: (e.message || '').slice(0, 300) };
    if (g) {
      g.count++;
      if (g.events.length < 20) g.events.push(slim);
      if (e.time > g.last) { g.last = e.time; g.sample = e.message; }
      if (e.time < g.first) g.first = e.time;
    } else {
      groups.set(r.key, { ...r, count: 1, first: e.time, last: e.time, sample: e.message, events: [slim] });
    }
  }
  return [...groups.values()].sort((a, b) =>
    SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || (b.last > a.last ? 1 : -1));
}

// One entry per event (used by the timeline).
function classifyEach(events, platform) {
  const rule = ruleFor(platform);
  return events.map((e) => {
    const r = { time: e.time, ...rule(e) };
    if (r.rule === 'win.appcrash') { r.app = (e.props || [])[0]; r.module = (e.props || [])[3]; }
    return r;
  }).filter((x) => !x.noise && x.rule !== 'other');
}

module.exports = { analyze, classifyEach, windowsRule, linuxRule, setExtraRules };
