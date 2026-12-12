# Fjordwatch

Keeps watch over your PC: checks for app, driver and system updates, reads the
system logs for crashes and errors, explains them in plain language, shows what
changed before problems started, and offers safe, reversible repairs.
Windows and Linux (Arch-based, e.g. CachyOS). English and Norwegian (bokmål).

## Features

| | Windows | Linux |
|---|---|---|
| **Health score** | Score out of 100 from crashes, pending updates, disk health and free space | same |
| **App updates** | winget | Flatpak |
| **Driver / system updates** | Windows Update (drivers + Windows updates) | full `pacman -Syu` (kernel, Mesa, firmware); AUR listed |
| **GPU driver check** | Installed vs. newest AMD Adrenalin version | amdgpu + Mesa come with system updates |
| **Arch news check** | – | Warns before updating if archlinux.org posted news since your last full upgrade |
| **Crash monitoring** | Event Log: blue screens, Kernel-Power 41, WHEA, GPU timeouts, app crashes, disk errors | journald + coredumps |
| **Memory test** | 14 tests on every core at once: the MemTest86 set (address lines, own address, moving inversions 0/1, 8-bit, 32-bit and random, block move, modulo-20, random data, bit fade) plus five it lacks (walking bits, checkerboard, cache-busting random access, cross-core check for the CPU-to-memory link, i.e. Infinity Fabric on Ryzen); reports which of the 64 data bits failed and what that points to (settings vs. a bad module vs. fading). Respects the commit limit, so it works with a small page file. Tests the RAM Windows is not using; for 100 % coverage use MemTest86 from USB | same |
| **Crash assistant** | Live log watch; each crash becomes a case with a ranked fix plan (rollback → known fixes → one-click repairs → stress tests → Ask Claude). Notices when a crash comes back after a fix and moves to the next step; solved after 7 quiet days | same, following the journal live |
| **Performance advisor** | Checks every 6 h: RAM below its rated (EXPO/XMP) speed, monitor below its highest refresh rate, Power saver plan, Game Mode, background recording, GPU scheduling, Memory integrity (neutral), full system drive, heat, background CPU hogs, memory leaks, benchmark drops. One-click changes can be undone | power profile, KDE refresh rate, fstrim timer, Feral GameMode, zram/swap, CPU governor, RAM speed (udev), plus the shared checks |
| **Crash dump reader** | Reads `C:\Windows\Minidump`; names the guilty driver when WinDbg is installed | – |
| **Timeline** | Crashes next to updates and driver installs, with "started after these changes" hints | same, from `pacman.log` |
| **Restore points / rollback** | List System Restore points and restore to one | snapper list + `undochange`; Timeshift opens its own restore window |
| **Built-in stress tests** | CPU, RAM and GPU tests that check every result for errors, with scenarios (new driver, EXPO, undervolt, cooling, PSU, new PC) and recommended lengths; stops automatically at high temperatures | same |
| **Stress-test monitor** | Temperatures via LibreHardwareMonitor (web server on), plus errors during the test | hwmon temps, GPU power/load, errors during the test |
| **Startup manager** | Turn startup programs on/off (same method as Task Manager) | `~/.config/autostart` overrides |
| **Firmware** | BIOS version/age and disk firmware (alerts only) | BIOS info + `fwupd` updates (alerts only) |
| **Repair tools** | SFC, DISM, chkdsk scan, temp cleanup, Windows Update reset, DNS flush, memory test, install WinDbg | paccache, journal vacuum, orphan removal, restart failed service, SMART check, mirror ranking |
| **Games tab** | Game crashes grouped per game (Steam library + Epic/GOG/Ubisoft/EA folders), "verify game files" button | same, plus Proton logs and GPU hangs attributed to the game |
| **Shader cache cleanup** | AMD/NVIDIA/DirectX caches and per-game Steam caches | Mesa/RADV/DXVK caches and per-game Steam caches |
| **Game mode** | Pauses checks and notifications while a game runs; records sessions | same |
| **Known-issue database** | Matches problems against documented issues (updatable from GitHub without a new release) | same |
| **Pattern detection** | "Crashes only in games / after waking / above 90 °C / same DLL in different apps / same time of day" | same |
| **Ask Claude** | Optional AI diagnosis with your own Anthropic API key; you can see exactly what is sent | same |
| **Disk wear tracking** | Wear %, errors and a lifetime projection from monthly readings | same, via smartctl |
| **Driver blocklist** | Block a bad driver version from Windows Update | – |
| **Auto-rollback suggestion** | Notifies you when crashes start after an update and offers the restore point made just before it | same |
| **Setup checklist** | First-run check for winget, System Restore, WinDbg, LibreHardwareMonitor | snapshots, pacman-contrib, smartmontools, fwupd |
| **Nightdock / Runfjord** | Launch buttons when they are installed | same |
| **Backups** | Versioned folder backups to an external drive or cloud-synced folder (unchanged files are hard-linked, so versions are cheap); restore to a new folder | same |
| **Game save backup** | Finds save folders for Steam games and backs them up (automatically before updates) | same, including inside Proton prefixes |
| **What changed** | Daily text snapshots of installed programs, drivers, services and settings files, with a diff between any two days | same (packages, services, /etc, KDE settings) |
| **Boot repair guide** | Step-by-step recovery guide, exportable as one HTML file for your phone | same, incl. live-USB chroot steps |
| **Security** | Defender, firewall, Secure Boot, UAC, BitLocker; listening ports; startup items checked for signatures and odd locations | firewall, Secure Boot, LUKS, SSH; listening ports; startup items not owned by any package |
| **Performance** | Boot time history, background CPU/RAM hogs, memory-leak detection, CPU/disk/GPU benchmarks with trend warnings, PresentMon frame-time logs | same with systemd-analyze and MangoHud logs |
| **Storage** | Space analyzer, duplicate finder (content hash, never counts hard links; deletes go to the trash) | same, plus Btrfs device errors and scrub |
| **Network** | Connection monitor (outages, latency spikes), Cloudflare speed test vs your plan, network-driver crash rules | same |
| **Hardware** | Fans/pumps (zero-RPM aware), power draw vs PSU, devices with driver problems, RAM test guide | same, plus USB disconnect tracking per device |
| **Phone notifications** | ntfy or Discord webhook for important alerts | same |
| **Remote status page / other PCs** | Read-only, token-protected LAN page (QR code for your phone); see other Fjordwatch PCs in one tab | same |
| **Command palette, shortcuts, themes** | Ctrl+K, Ctrl+1–9, F5; dark, light, midnight and high-contrast themes | same |
| **Rule packs (plugins)** | JSON rule packs add known issues and log rules; they can never run code | same |
| **Weekly report** | Notification + report tab: updates, crashes, repairs | same |
| **Problem report export** | Markdown file to paste into forums/Reddit | same |
| **Self-update** | From GitHub releases (installer) | AppImage updates itself; pacman package gets a download link |

## Safety rules

- A restore point/snapshot is created **before every system change**. If that
  fails, Fjordwatch stops and changes nothing.
- Drivers, system updates and firmware are **never** installed automatically.
  Only app updates can be automatic (off by default).
- On Arch-based systems, system packages are only upgraded all at once
  (`pacman -Syu`), never partially.
- The window can only call a fixed list of actions; it cannot run arbitrary commands.
- Everything Fjordwatch does is written to the Activity log.

## Run from source

```bash
npm install
npm start          # real system
npm run demo       # sample data, for screenshots and UI work
npm test
```

## Install

- **Windows:** run `Fjordwatch-Setup-<version>.exe`. It installs for your user
  only (no administrator rights) and adds Start menu and desktop shortcuts.
  The installer is not code-signed, so SmartScreen asks first: *More info → Run anyway*.
  Uninstall from Settings → Apps → Installed apps.
- **Arch / CachyOS:** `sudo pacman -U fjordwatch-<version>-1-x86_64.pkg.tar.zst`
  (or `.xz`). Remove with `sudo pacman -R fjordwatch`.
- **Other Linux:** the AppImage still works without installing.

## Build installers

```bash
npm run dist:win     # Windows Setup.exe (NSIS) + latest.yml; builds on Windows or Linux (no Wine needed)
npm run dist:linux   # pacman package + AppImage, build on Linux
```

Or push a tag like `v0.2.0` and the GitHub workflow builds both and attaches
them (plus the self-update files) to a release.

On Windows, Fjordwatch includes LibreHardwareMonitor 0.9.6 (MPL-2.0, unmodified,
see `vendor/lhm/NOTICE.txt`) for temperatures, fans and power. “Turn on” copies it
to `Program Files\Fjordwatch\LibreHardwareMonitor`, turns on its web server for
this PC only (127.0.0.1:8085) and starts it at logon with a scheduled task
(“Fjordwatch - LibreHardwareMonitor”). App updates do not touch it.

Optional on Linux: `pacman-contrib` (update checks without root),
`smartmontools` (disk health), `snapper` or `timeshift` (snapshots), `fwupd`
(firmware). Optional on Windows: WinDbg (crash dump analysis),
LibreHardwareMonitor (temperatures).

## Licence

MIT © 2026 Jonas Olsen-Sund (LastJaegerVA)
