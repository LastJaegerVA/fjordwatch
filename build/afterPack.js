// electron-builder hook: on Windows builds, write the app icon and version
// information into Fjordwatch.exe with resedit (pure JavaScript, so this
// also works when building on Linux without Wine).
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const PE = await import('pe-library');
  const R = ResEdit.default || ResEdit;
  const P = PE.default || PE;
  const { productFilename } = context.packager.appInfo;
  const version = context.packager.appInfo.version;
  const exePath = path.join(context.appOutDir, `${productFilename}.exe`);
  const exe = P.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = P.NtExecutableResource.from(exe);

  const iconFile = R.Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'icon.ico')));
  const existing = R.Resource.IconGroupEntry.fromEntries(res.entries);
  const groupId = existing.length ? existing[0].id : 1;
  const lang = existing.length ? existing[0].lang : 1033;
  R.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, iconFile.icons.map((i) => i.data));

  const vi = R.Resource.VersionInfo.fromEntries(res.entries)[0] || R.Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split('.').map(Number);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    ProductName: 'Fjordwatch',
    FileDescription: 'Fjordwatch',
    CompanyName: 'LastJaegerVA',
    LegalCopyright: 'Copyright © 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.',
    OriginalFilename: `${productFilename}.exe`,
    InternalName: 'Fjordwatch',
    ProductVersion: version,
    FileVersion: version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • afterPack: icon and version info written to', path.basename(exePath));
};
