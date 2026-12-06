// Boot repair guide, in both languages. `code` spans use backticks.
module.exports = {
  windows: {
    en: [
      { title: 'First try: let Windows repair itself', steps: [
        'If Windows fails to start twice in a row, it opens the recovery screen (blue “Choose an option”) on its own. You can also hold Shift while clicking Restart, or boot from a Windows USB stick and choose “Repair your computer”.',
        'Go to Troubleshoot → Advanced options → Startup Repair and let it run.',
      ] },
      { title: 'Undo the last change', steps: [
        'Troubleshoot → Advanced options → System Restore. Pick the newest restore point named “Fjordwatch: …” from before the problem started. Your personal files are not touched.',
        'If it started after a Windows update: Troubleshoot → Advanced options → Uninstall Updates → “Uninstall latest quality update”.',
      ] },
      { title: 'Start in Safe Mode', steps: [
        'Troubleshoot → Advanced options → Startup Settings → Restart, then press 4 for Safe Mode (5 for Safe Mode with Networking).',
        'In Safe Mode, uninstall the driver or app you installed last. For graphics drivers, run DDU or the AMD Cleanup Utility there.',
      ] },
      { title: 'Repair from the command prompt', steps: [
        'Troubleshoot → Advanced options → Command Prompt. Drive letters can differ here; run `bcdedit` or `dir C:\\` to find the Windows drive.',
        'Repair system files: `sfc /scannow /offbootdir=C:\\ /offwindir=C:\\Windows`',
        'Check the disk: `chkdsk C: /f`',
        'Rebuild the boot files (UEFI PCs): `bcdboot C:\\Windows`',
      ] },
      { title: 'If BitLocker asks for a recovery key', steps: [
        'Find it at account.microsoft.com/devices/recoverykey on another device, signed in with the same Microsoft account.',
      ] },
      { title: 'Hardware checks', steps: [
        'If the PC does not reach Windows at all, load BIOS defaults (turns off EXPO and overclocks) and try again.',
        'Unplug extra USB devices and drives; a faulty one can stop the boot.',
      ] },
    ],
    nb: [
      { title: 'Prøv først: la Windows reparere seg selv', steps: [
        'Hvis Windows ikke starter to ganger på rad, åpnes gjenopprettingsskjermen («Velg et alternativ») av seg selv. Du kan også holde Shift mens du klikker Start på nytt, eller starte fra en Windows-minnepinne og velge «Reparer datamaskinen».',
        'Gå til Feilsøking → Avanserte alternativer → Oppstartsreparasjon og la den kjøre.',
      ] },
      { title: 'Angre siste endring', steps: [
        'Feilsøking → Avanserte alternativer → Systemgjenoppretting. Velg det nyeste gjenopprettingspunktet som heter «Fjordwatch: …» fra før problemet startet. Personlige filer berøres ikke.',
        'Hvis det startet etter en Windows-oppdatering: Feilsøking → Avanserte alternativer → Avinstaller oppdateringer → «Avinstaller siste kvalitetsoppdatering».',
      ] },
      { title: 'Start i sikker modus', steps: [
        'Feilsøking → Avanserte alternativer → Oppstartsinnstillinger → Start på nytt, og trykk 4 for sikker modus (5 for sikker modus med nettverk).',
        'I sikker modus: avinstaller driveren eller appen du installerte sist. For grafikkdrivere, kjør DDU eller AMD Cleanup Utility der.',
      ] },
      { title: 'Reparer fra ledeteksten', steps: [
        'Feilsøking → Avanserte alternativer → Ledetekst. Stasjonsbokstavene kan være annerledes her; kjør `bcdedit` eller `dir C:\\` for å finne Windows-disken.',
        'Reparer systemfiler: `sfc /scannow /offbootdir=C:\\ /offwindir=C:\\Windows`',
        'Sjekk disken: `chkdsk C: /f`',
        'Bygg oppstartsfilene på nytt (UEFI-PC-er): `bcdboot C:\\Windows`',
      ] },
      { title: 'Hvis BitLocker ber om gjenopprettingsnøkkel', steps: [
        'Finn den på account.microsoft.com/devices/recoverykey fra en annen enhet, logget inn med samme Microsoft-konto.',
      ] },
      { title: 'Maskinvaresjekk', steps: [
        'Hvis PC-en ikke kommer til Windows i det hele tatt, last inn BIOS-standardinnstillinger (slår av EXPO og overklokking) og prøv igjen.',
        'Koble fra ekstra USB-enheter og disker; en defekt enhet kan stoppe oppstarten.',
      ] },
    ],
  },
  linux: {
    en: [
      { title: 'First try: an older kernel or snapshot', steps: [
        'In the boot menu, pick the fallback or LTS kernel entry if there is one.',
        'If your boot menu lists snapshots (Limine snapshot entries or a GRUB “snapshots” submenu), boot the newest one from before the problem. Then roll back for real from the Restore points tab in Fjordwatch.',
      ] },
      { title: 'Black screen after an update', steps: [
        'Press Ctrl+Alt+F3 to get a text login. Log in with your user name and password.',
        'Finish or repeat the update: `sudo pacman -Syu`',
        'Or downgrade the package that broke it from the cache, for example: `sudo pacman -U /var/cache/pacman/pkg/mesa-<old version>.pkg.tar.zst`',
        'Reboot with `sudo reboot`.',
      ] },
      { title: 'Repair from a live USB', steps: [
        'Boot the CachyOS (or any Arch) live USB and open a terminal.',
        'Find your partitions: `lsblk -f` (root is usually the large btrfs or ext4 partition, the EFI partition is the small vfat one).',
        'Btrfs root: `sudo mount -o subvol=@ /dev/nvme0n1pX /mnt` — ext4 root: `sudo mount /dev/nvme0n1pX /mnt`',
        'Mount the EFI partition where your system expects it (`/mnt/boot` or `/mnt/boot/efi`, see `/mnt/etc/fstab`), then: `sudo arch-chroot /mnt`',
      ] },
      { title: 'Inside the chroot', steps: [
        'Finish an interrupted update: `pacman -Syu`',
        'Rebuild the initramfs: `mkinitcpio -P`',
        'Reinstall the kernel: `pacman -S linux-cachyos` (use your kernel’s package name).',
        'GRUB users: `grub-install` then `grub-mkconfig -o /boot/grub/grub.cfg`. Other boot loaders: reinstall their package and run their update command.',
        'Undo all system changes since snapper snapshot N: `snapper --no-dbus -c root undochange N..0`',
        'Leave with `exit`, then `sudo umount -R /mnt` and reboot.',
      ] },
      { title: 'Hardware checks', steps: [
        'Load BIOS defaults (turns off EXPO and overclocks) and try again.',
        'Unplug extra USB devices and drives.',
      ] },
    ],
    nb: [
      { title: 'Prøv først: eldre kjerne eller øyeblikksbilde', steps: [
        'I oppstartsmenyen, velg reserve- eller LTS-kjernen hvis den finnes.',
        'Hvis oppstartsmenyen viser øyeblikksbilder (Limine-øyeblikksbilder eller en GRUB-undermeny «snapshots»), start det nyeste fra før problemet. Rull deretter tilbake for godt fra fanen Gjenopprettingspunkter i Fjordwatch.',
      ] },
      { title: 'Svart skjerm etter en oppdatering', steps: [
        'Trykk Ctrl+Alt+F3 for å få tekstpålogging. Logg inn med brukernavn og passord.',
        'Fullfør eller gjenta oppdateringen: `sudo pacman -Syu`',
        'Eller nedgrader pakken som ødela det fra hurtigbufferen, for eksempel: `sudo pacman -U /var/cache/pacman/pkg/mesa-<gammel versjon>.pkg.tar.zst`',
        'Start på nytt med `sudo reboot`.',
      ] },
      { title: 'Reparer fra en live-minnepinne', steps: [
        'Start fra CachyOS- (eller en annen Arch-) live-minnepinne og åpne en terminal.',
        'Finn partisjonene: `lsblk -f` (rot er som regel den store btrfs- eller ext4-partisjonen, EFI er den lille vfat-partisjonen).',
        'Btrfs-rot: `sudo mount -o subvol=@ /dev/nvme0n1pX /mnt` — ext4-rot: `sudo mount /dev/nvme0n1pX /mnt`',
        'Monter EFI-partisjonen der systemet forventer den (`/mnt/boot` eller `/mnt/boot/efi`, se `/mnt/etc/fstab`), og deretter: `sudo arch-chroot /mnt`',
      ] },
      { title: 'Inne i chroot', steps: [
        'Fullfør en avbrutt oppdatering: `pacman -Syu`',
        'Bygg initramfs på nytt: `mkinitcpio -P`',
        'Reinstaller kjernen: `pacman -S linux-cachyos` (bruk pakkenavnet til din kjerne).',
        'GRUB-brukere: `grub-install` og deretter `grub-mkconfig -o /boot/grub/grub.cfg`. Andre oppstartslastere: reinstaller pakken og kjør oppdateringskommandoen deres.',
        'Angre alle systemendringer siden snapper-øyeblikksbilde N: `snapper --no-dbus -c root undochange N..0`',
        'Gå ut med `exit`, så `sudo umount -R /mnt` og start på nytt.',
      ] },
      { title: 'Maskinvaresjekk', steps: [
        'Last inn BIOS-standardinnstillinger (slår av EXPO og overklokking) og prøv igjen.',
        'Koble fra ekstra USB-enheter og disker.',
      ] },
    ],
  },
};
