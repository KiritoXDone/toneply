"""Offline, no binaries are linked, run or signed. Uses only a temporary fake .app."""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import plistlib
import unittest
import tempfile
import shutil
from unittest.mock import patch
repo = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("check_release", repo/"scripts/check-release.py")
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
SOURCE = json.loads((repo / 'nsh.json').read_text())
class ManifestRegression(unittest.TestCase):
    def setUp(self):
        self.src = copy.deepcopy(SOURCE)
        self.metadata = {k: copy.deepcopy(self.src[k]) for k in ('id', 'version', 'name', 'build', 'extensions')}
        self.caps = copy.deepcopy(SOURCE['capabilities'])
        self.caps.update(process={'execute':[], 'env':[], 'exit':False}, statusBar=False)
        for row in self.caps['network']['http']:
            row['schemes'] = [row.pop('scheme')]
            if 'pathPrefix' in row:
                row['pathPrefixes'] = [row.pop('pathPrefix')]
    def test_real_policy(self):
        r.check_grants(self.src['capabilities'], False)
        r.check_grants(self.caps, True)
        self.caps['network']['hosts'].reverse()
        self.caps['network']['http'].reverse()
        r.check_grants(self.caps, True)
    def test_source_and_repository_paths_and_methods_are_exact(self):
        for packaged, grants in [(False, self.src['capabilities']), (True, self.caps)]:
            rows = grants['network']['http']
            self.assertCountEqual((row["host"] for row in rows), (row["host"] for row in r.HTTP))
            for index, row in enumerate(rows):
                if not ('pathPrefixes' in row or 'pathPrefix' in row):
                    continue
                host = row['host']
                plural = 'pathPrefixes' in row
                prefix = row['pathPrefixes'][0] if plural else row['pathPrefix']
                wider = '/' if prefix != '/' else '/other/'
                for change in [
                    {'host': '*.' + host}, {'methods': ['GET', 'POST']}, {'port': 80},
                    {'schemes': ['http', 'https']} if packaged else {'scheme': 'http'},
                    {'pathPrefixes': [wider]} if plural else {'pathPrefix': wider},
                    {'pathPrefix': '/'} if plural else {'pathPrefixes': ['/']},
                ]:
                    with self.subTest(packaged=packaged, host=host, change=change), self.assertRaises(SystemExit):
                        bad = copy.deepcopy(grants)
                        bad['network']['http'][index].update(change)
                        r.check_grants(bad, packaged)
                with self.subTest(packaged=packaged, unrestricted=host), self.assertRaises(SystemExit):
                    bad = copy.deepcopy(grants)
                    bad['network']['http'][index].pop('pathPrefixes' if plural else 'pathPrefix')
                    r.check_grants(bad, packaged)
    def test_repository_grants_are_separate_and_versioned(self):
        repositories = {
            "api.github.com": "/repos/Kindness-Net/toneply-{}/contents/{}/",
            "raw.githubusercontent.com": "/Kindness-Net/toneply-{}/main/{}/",
        }
        for packaged, grants in [(False, self.src['capabilities']), (True, self.caps)]:
            rows = grants['network']['http']
            for host, template in repositories.items():
                indices = [i for i, row in enumerate(rows) if row['host'] == host]
                prefixes = [rows[i]['pathPrefixes'][0] if packaged else rows[i]['pathPrefix'] for i in indices]
                self.assertCountEqual(prefixes, [template.format("plugins", "sources"), template.format("themes", "v1")])
                for i, prefix in zip(indices, prefixes):
                    other = next(p for p in prefixes if p != prefix)
                    with self.subTest(packaged=packaged, missing=prefix), self.assertRaises(SystemExit):
                        bad = copy.deepcopy(grants)
                        del bad['network']['http'][i]
                        r.check_grants(bad, packaged)
                    wrong_channel = (prefix.replace('/sources/', '/v1/') if prefix.endswith('/sources/')
                                     else prefix.replace('/v1/', '/v2/'))
                    for wrong in [other, prefix[:-1], wrong_channel, prefix.lower()]:
                        with self.subTest(packaged=packaged, prefix=prefix, wrong=wrong), self.assertRaises(SystemExit):
                            bad = copy.deepcopy(grants)
                            if packaged:
                                bad['network']['http'][i]['pathPrefixes'] = [wrong]
                            else:
                                bad['network']['http'][i]['pathPrefix'] = wrong
                            r.check_grants(bad, packaged)
                    with self.subTest(packaged=packaged, merged=prefix), self.assertRaises(SystemExit):
                        bad = copy.deepcopy(grants)
                        row = bad['network']['http'][i]
                        row.pop('pathPrefix', None)
                        row['pathPrefixes'] = [prefix, other]
                        r.check_grants(bad, packaged)
    def test_reject_unsafe_grants(self):
        for where in [False,True]:
            for change in [
                lambda c:c.update(webview={}),
                lambda c:c.update(webView=None),
                lambda c:c.update(homeDir=True),
                lambda c:c.update(audio=1),
                lambda c:c.update(audio=False),
                lambda c:c['fs']['write'].append('/'),
                lambda c:c.update(process={'execute':['*'],'exit':False,'env':[]}),
                lambda c:c['openUrl']['schemes'].append('http'),
                lambda c:c['network'].update(sockets=['alias:8080']),
                lambda c:c['network']['hosts'].append('*.163.com'),
                lambda c:c['network']['hosts'].__setitem__(1,'music.163.com'),
                lambda c:c['network']['hosts'].__setitem__(1,'163cn.TV'),
                lambda c:c['network']['http'][0].update(host='*'),
                lambda c:c['network']['http'][0].update(schemes=['http']),
                lambda c:c['network']['http'][0].update(pathPrefixes=['/']),
                lambda c:c['network']['http'][0].update(paths=['/']),
                lambda c:c['network']['http'][0].update(methods=['GET', 'POST']),
                lambda c:c['network']['http'][0].update(port=443.0),
                lambda c:c['network']['http'][1].update(host='*.126.net'),
                lambda c:c['network']['http'][1].pop('port'),
                lambda c:c['network']['http'][1].update(scheme='http'),
                lambda c:c['network']['http'][1].update(methods=[]),
                lambda c:c['network']['http'].pop(1),
                lambda c:c['network']['http'].append(c['network']['http'][0]),
            ]:
                with self.subTest(packaged=where, line=change.__code__.co_firstlineno):
                    c=copy.deepcopy(self.caps if where else self.src['capabilities'])
                    change(c)
                    with self.assertRaises(SystemExit):
                        r.check_grants(c, where)
    def test_duplicate_json_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            dup = Path(tmp)/'nsh.json'
            dup.write_text('{"audio":false,"audio":true}')
            with self.assertRaises(SystemExit): r.read_json(dup)
            dup.write_text('{"extensions":{"roots":[],"roots":[]}}')
            with self.assertRaises(SystemExit): r.read_json(dup)
    def test_extension_policy(self):
        r.check_extension_metadata(self.src, self.metadata)
        # Check policy even if the packager faithfully copies a bad manifest.
        key = base64.b64encode(bytes(range(1, 33))).decode()
        for bad in [
            None, key, [], [key, key], [None], [123], [''], [key[:-1]], [key + '\n'],
            ['!' + key[1:]], [key[:-2] + 'B='], ['A' * 43 + '='],
            [base64.b64encode(b'a' * 31).decode()], [base64.b64encode(b'a' * 33).decode()],
        ]:
            with self.subTest(roots=type(bad).__name__), self.assertRaises(SystemExit):
                ext = {'api': '1.0', 'roots': bad}
                r.check_extension_metadata(dict(self.src, extensions=ext), dict(self.metadata, extensions=ext))
        for ext in [None, {}, {'api': '1.0'}, {'api': '1.2', 'roots': [key]},
                    {'api': 1.0, 'roots': [key]}, {'api': '1.0', 'roots': [key], 'url': 'https://example.invalid'}]:
            with self.assertRaises(SystemExit):
                r.check_extension_metadata(dict(self.src, extensions=ext), dict(self.metadata, extensions=ext))
        for build in [True, 0, -1, '1', 1.0]:
            with self.assertRaises(SystemExit):
                r.check_extension_metadata(dict(self.src, build=build), dict(self.metadata, build=build))
        with self.assertRaises(SystemExit):
            r.check_extension_metadata(dict(self.src, updater={}), self.metadata)
    def test_extension_metadata_must_match_every_field(self):
        other = base64.b64encode(bytes(range(1, 33))).decode()
        for change in [
            {'id': 'example.invalid'}, {'name': 'Other'}, {'version': 'wrong'}, {'build': self.src['build'] + 1},
            {'build': float(self.src['build'])}, {'build': True}, {'updater': {}}, {'url': 'https://example.invalid'},
            {'extensions': {'api': '1.0', 'roots': [other]}}, {'plugins': ['bundled.nshpkg']},
        ]:
            with self.subTest(field=next(iter(change))), self.assertRaises(SystemExit):
                r.check_extension_metadata(self.src, {**self.metadata, **change})
        for field in self.metadata:
            with self.subTest(missing=field), self.assertRaises(SystemExit):
                r.check_extension_metadata(self.src, {k: v for k, v in self.metadata.items() if k != field})
    def test_host_code_separates_extension_installation_from_provider_endpoints(self):
        prefix = b'\x1dQuickJS bundle.js'
        r.check_host_bytecode(prefix + b' extensions *.nshpkg netease-open: RSA_SHA256')
        for bad in ['openapi.music.163.com', '/openapi/music/basic/', 'WebView', 'WebKit']:
            for encoding in ('ascii', 'utf-16le', 'utf-16be'):
                with self.subTest(marker=bad, encoding=encoding), self.assertRaises(SystemExit):
                    r.check_host_bytecode(prefix + bad.upper().encode(encoding))
    def test_runner(self):
        sample = 'binary:\n\t/usr/lib/libSystem.B.dylib (compatibility version 2.0.0)\n'
        def run(libs=sample, symbols=' _malloc', loads='cmd LC_LOAD_DYLIB'):
            outs={'lipo':'arm64','-L':libs,'-u':symbols,'-l':'mock:\ncmd LC_LOAD_DYLIB\n'+loads}
            with patch.object(r.subprocess,'check_output',side_effect=lambda args,**kw:outs[args[1] if args[1]=='lipo' else args[2]]):
                r.check_macho(Path('mock'))
        run()
        for name in ['WebKit','WebKitLegacy','WebCore','JavaScriptCore']:
            with self.subTest(name=name), self.assertRaises(SystemExit): run(libs=sample+'\t/System/Library/Frameworks/'+name+'.framework/Versions/A/'+name+' (compatibility version 1.0.0)')
        with self.assertRaises(SystemExit): run(symbols='_OBJC_CLASS_$_WKWebView')
        for kind in ('LC_LOAD_WEAK_DYLIB','LC_REEXPORT_DYLIB','LC_LAZY_LOAD_DYLIB'):
            with self.subTest(kind=kind), self.assertRaises(SystemExit):
                run(loads='cmd '+kind+'\nname /System/Library/Frameworks/WebKit.framework/WebKit (offset 24)')
        with self.assertRaises(SystemExit): run(libs=sample+'\t@rpath/private.dylib (compatibility version 1.0)')
        with self.assertRaises(SystemExit): run(loads='segname __DWARF')
        with self.assertRaises(SystemExit): run(libs='empty:')
    def test_fake_unpacked_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/'nsh.json').write_text(json.dumps(self.src))
            app = root/'Toneply.app'
            for path in r.REQUIRED:
                file=app/path
                file.parent.mkdir(parents=True,exist_ok=True)
                file.write_bytes(b'fixture')
            for name in r.ASSETS:
                (root/name).parent.mkdir(parents=True,exist_ok=True)
                (root/name).write_bytes(b'fixture')
            nsh=app/'Contents/Resources/nsh'
            (nsh/'capabilities.json').write_text(json.dumps(self.caps))
            updater=nsh/'assets/nsh-updater.json'
            updater.write_text(json.dumps(self.metadata))
            (nsh/'app.json').write_text(json.dumps({k:self.src[k] for k in ['name','id','version','application']}))
            (nsh/'bundle.nshc').write_bytes(b'\x1dQuickJS bundle.js')
            (app/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=self.src['id'],CFBundleBuildVersion='1',CFBundleVersion=str(self.src['build']),CFBundleShortVersionString=self.src['version'],CFBundleName='Toneply',CFBundleExecutable='Toneply',CFBundlePackageType='APPL')))
            with patch.object(r,'ROOT',root),patch.object(r,'check_macho'),patch.object(r.subprocess,'check_call'):
                self.assertEqual(r.check_app(app), self.src['version'])
                updater.write_text(json.dumps(dict(self.metadata, updater={})))
                with self.assertRaises(SystemExit): r.check_app(app)
                updater.write_text(json.dumps(self.metadata))
                for filename in ['Contents/Resources/nsh/assets/assets/toneply.svg','Contents/Resources/AppIcon.icns',
                                 'Contents/Resources/nsh/assets/nsh-updater.json']:
                    f=app/filename
                    data=f.read_bytes()
                    f.unlink()
                    with self.assertRaises(SystemExit): r.check_app(app)
                    f.write_bytes(b'')
                    with self.assertRaises(SystemExit): r.check_app(app)
                    if filename.endswith('.svg'):
                        f.write_bytes(data+b'drift')
                        with self.assertRaises(SystemExit): r.check_app(app)
                    f.write_bytes(data)
                for name in ['bundle.js.map','bundle.js','bundle.map','player.html','~debug','.DS_Store','debug.dSYM',
                             'WebKit.framework', 'assets/provider.nshpkg', 'assets/assets/source.NSHPKG']:
                    p=nsh/name
                    with self.subTest(name=name), self.assertRaises(SystemExit):
                        p.write_bytes(b'x')
                        r.check_app(app)
                    p.unlink()
                (nsh/'fake').mkdir()
                with self.assertRaises(SystemExit): r.check_app(app)
                (nsh/'fake').rmdir()
                (nsh/'linked').symlink_to(root/'nsh.json')
                with self.assertRaises(SystemExit): r.check_app(app)
                (nsh/'linked').unlink()
                (nsh/'bundle.nshc').write_bytes(b'const bad = 1;')
                with self.assertRaises(SystemExit): r.check_app(app)
                for bad in [b'WebView',b'webkit',b'WebView'.decode().encode('utf-16le'),b'outchain/player',b'nsh/test',b'Debug.tsx',b'//# sourceMappingURL=data:',b'sourcesContent',b'/Users/test/private', b'']:
                    with self.subTest(bad=bad), self.assertRaises(SystemExit):
                        (nsh/'bundle.nshc').write_bytes((b'\x1dQuickJS bundle.js' if bad else b'')+bad)
                        r.check_app(app)
                (nsh/'bundle.nshc').write_bytes(b'\x1dQuickJS bundle.js')
                shipped = repo/'.nsh/out'
                if (shipped/'assets/nsh-updater.json').is_file():
                    for name in ('bundle.nshc', 'capabilities.json', 'assets/nsh-updater.json'):
                        (nsh/name).write_bytes((shipped/name).read_bytes())
                    self.assertEqual(r.check_app(app), self.src['version'])
                extracted=root/'expanded/Toneply.app'
                shutil.copytree(app,extracted)
                self.assertEqual(r.check_app(extracted,app), self.src['version'])
                top=extracted.parent/'extra.map'
                top.write_bytes(b'unsupported')
                with self.assertRaises(SystemExit): r.check_app(extracted,app)
                top.unlink()
                (extracted/'Contents/MacOS/Toneply').write_bytes(b'also a valid fake')
                with self.assertRaises(SystemExit): r.check_app(extracted,app)
if __name__=='__main__': unittest.main()
