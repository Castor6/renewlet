import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import call, patch
import zipfile


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


image = load('publish-image')
summary = load('publication-summary')
VERSION = '0.9.0'
COMMIT = 'a' * 40
DIGEST = 'sha256:' + 'b' * 64
IDENTITY = {'version': VERSION, 'commit': COMMIT, 'digest': DIGEST}
TAG = 'castor-v' + VERSION
RELEASE = {'version': VERSION, 'commit': COMMIT, 'tag': TAG}


def info(version=VERSION, digest=DIGEST):
    return {'Digest': digest, 'Architecture': 'amd64', 'Os': 'linux', 'Labels': {
        'org.opencontainers.image.source': image.SOURCE, 'org.opencontainers.image.version': version,
        'org.opencontainers.image.revision': COMMIT,
    }}


class PublicationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        image.DIRECTORY.mkdir(parents=True)
        (image.DIRECTORY / 'image.json').write_text(json.dumps(IDENTITY))
        Path('package.json').write_text(json.dumps({'version': VERSION}))

    def test_first_baseline_defaults_and_override(self):
        for override in ('', 'registry.example/upstream:1.0.0'):
            with patch.dict(os.environ, INITIAL_UPSTREAM_BASELINE=override), patch.object(image, 'run') as run:
                image.load_baseline('0.0.0')
                run.assert_called_once_with('skopeo', 'copy', '--override-os', 'linux', '--override-arch', 'amd64',
                                            'docker://' + (override or 'ghcr.io/zhiyingzzhou/renewlet:0.3.40'),
                                            'docker-daemon:renewlet-baseline:tested', timeout=300)

    def test_new_candidate_uses_previous_formal_release_and_one_release_build_time(self):
        timestamp = '2026-12-05T01:02:03Z'
        releases = [[
            {'tag_name': 'castor-v0.8.0', 'draft': True, 'prerelease': False},
            {'tag_name': 'castor-v0.7.0', 'draft': False, 'prerelease': False},
            {'tag_name': 'castor-v0.10.0', 'draft': False, 'prerelease': False},
        ]]
        responses = [COMMIT, json.dumps(releases), json.dumps(info())]
        missing = subprocess.CompletedProcess([], 1, '', 'gh: Not Found (HTTP 404)')
        with patch.dict(os.environ, RELEASE_COMMIT=COMMIT, BUILD_TIME=timestamp), \
             patch.object(image, 'output', side_effect=responses), patch.object(image, 'run') as run, \
             patch.object(image, 'candidate_receipt', return_value=None), patch.object(subprocess, 'run', return_value=missing), \
             patch.object(image, 'load_baseline') as baseline:
            self.assertFalse(image.prepare())
            baseline.assert_called_once_with('0.7.0')
            build, smoke, archive = [c.args for c in run.call_args_list]
            self.assertIn('BUILD_TIME=' + timestamp, build)
            self.assertEqual(smoke[-2:], ('--previous-image', 'renewlet-baseline:tested'))
            self.assertTrue(archive[-1].startswith('oci-archive:'))
            self.assertEqual(json.loads((image.DIRECTORY / 'image.json').read_text()), IDENTITY)

    def test_existing_tag_conflict_blocks_prepare_before_receipt_restore(self):
        conflict = subprocess.CompletedProcess([], 0, json.dumps({'object': {'type': 'commit', 'sha': 'f' * 40}}), '')
        with patch.dict(os.environ, RELEASE_COMMIT=COMMIT), \
             patch.object(image, 'output', return_value=COMMIT), \
             patch.object(subprocess, 'run', return_value=conflict), \
             patch.object(image, 'candidate_receipt') as receipt:
            with self.assertRaisesRegex(RuntimeError, 'different commit'):
                image.prepare()
            receipt.assert_not_called()

    def test_formal_baseline_fallback_includes_copy_errors(self):
        with patch.dict(os.environ, ACR_REGISTRY='acr.example', ACR_IMAGE='ns/renewlet'), \
             patch.object(image, 'login'), patch.object(image, 'remote', return_value=info()), \
             patch.object(image, 'copy', side_effect=[subprocess.TimeoutExpired('copy', 300), None]) as copying:
            archive = image.find_source(IDENTITY)
            self.assertEqual(archive.name, 'baseline.oci.tar')
            self.assertEqual([c.args[0] for c in copying.call_args_list], [
                'docker://ghcr.io/castor6/renewlet@' + DIGEST, 'docker://acr.example/ns/renewlet@' + DIGEST])

    def test_copy_retries_preserve_manifest(self):
        with patch.object(image, 'run', side_effect=[OSError(), OSError(), None]) as run, \
             patch.object(image.time, 'sleep') as sleep:
            image.copy('oci-archive:a', 'docker://b')
            self.assertEqual(run.call_args_list, [call('skopeo', 'copy', '--preserve-digests',
                                                       'oci-archive:a', 'docker://b', timeout=300)] * 3)
            self.assertEqual(sleep.call_args_list, [call(5), call(5)])

    def test_registry_error_is_not_an_absent_tag(self):
        for error, missing in [('manifest unknown', True), ('unauthorized', False), ('network timeout', False)]:
            with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, '', error)):
                if missing:
                    self.assertIsNone(image.remote('registry.example/ns/image:tag'))
                else:
                    with self.assertRaisesRegex(RuntimeError, 'Cannot establish'):
                        image.remote('registry.example/ns/image:tag')

    def test_conflicting_immutable_tag_prevents_any_write(self):
        with patch.object(image, 'login'), patch.object(image, 'output', return_value=json.dumps(info())), \
             patch.object(image, 'remote', side_effect=[None, info(digest='sha256:' + 'c' * 64)]), \
             patch.object(image, 'copy') as copy:
            with self.assertRaisesRegex(RuntimeError, 'digest mismatch'):
                image.publish('ghcr', IDENTITY, Path('archive'))
            copy.assert_not_called()

    def test_ghcr_works_without_acr_and_newer_stable_is_preserved(self):
        with patch.dict(os.environ, ACR_REGISTRY='', ACR_IMAGE=''), patch.object(image, 'login'), \
             patch.object(image, 'output', return_value=json.dumps(info())), patch.object(image, 'copy') as copy, \
             patch.object(image, 'remote', side_effect=[info(), None, info('0.10.0'), info()]):
            image.publish('ghcr', IDENTITY, Path('archive'))
            self.assertEqual(copy.call_count, 1)
            self.assertTrue(copy.call_args.args[1].endswith(':sha-' + COMMIT))
            self.assertFalse(json.loads(Path('build/result/image.json').read_text())['stableAdvanced'])

    def test_single_channel_success_suffices_for_flat_and_nested_download_layouts(self):
        with self.assertRaisesRegex(RuntimeError, 'Both registry'):
            summary.main()
        # download-artifact@v6 writes flat image.json when only one artifact matches pattern.
        flat = Path('build/published/image.json')
        flat.parent.mkdir(parents=True)
        flat.write_text(json.dumps({**IDENTITY, 'channel': 'ghcr'}))
        summary.main()
        self.assertEqual(json.loads((image.DIRECTORY / 'channels.json').read_text()), ['ghcr'])
        flat.unlink()

        path = Path('build/published/published-ghcr/image.json')
        path.parent.mkdir(parents=True)
        for channel in ('acr', 'ghcr'):
            path.write_text(json.dumps({**IDENTITY, 'channel': channel}))
            summary.main()
            self.assertEqual(json.loads((image.DIRECTORY / 'channels.json').read_text()), [channel])
        path.write_text(json.dumps({**IDENTITY, 'channel': 'acr', 'commit': 'f' * 40}))
        with self.assertRaisesRegex(RuntimeError, 'identity mismatch'):
            summary.main()

    def test_transfer_checks_latest_before_copy_only_when_advancing(self):
        releases = [[{'tag_name': 'castor-v' + v, 'draft': draft, 'prerelease': pre} for v, draft, pre in
                     [(VERSION, False, False), ('0.10.0', False, False), ('1.0.0', True, False), ('2.0.0', False, True)]]]
        args = ['publish-image.py', 'transfer', '--channel', 'acr', '--version', VERSION]
        with patch.object(image, 'release_identity', return_value=IDENTITY), \
             patch.object(image, 'output', return_value=json.dumps(releases)), \
             patch.object(image, 'find_source', return_value=Path('archive')) as source, patch.object(image, 'publish') as publish:
            with patch.object(sys, 'argv', args + ['--advance-stable']):
                with self.assertRaisesRegex(RuntimeError, 'latest formal'):
                    image.main()
                source.assert_not_called()
            with patch.object(sys, 'argv', args):
                image.main()
            publish.assert_called_once_with('acr', IDENTITY, Path('archive'), advance=False)
            image.require_latest('0.10.0')

    def test_release_metadata_checks_formal_status_checksums_and_tag_commit(self):
        def download(*args, **kwargs):
            dest = Path(args[-1])
            (dest / 'release.json').write_text(json.dumps(RELEASE))
            (dest / 'image-digest.txt').write_text(DIGEST)
            hashes = [hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.name for p in dest.iterdir()]
            (dest / 'SHA256SUMS').write_text('\n'.join(hashes))
            if corrupt:
                (dest / 'image-digest.txt').write_text('changed')

        formal = {'draft': False, 'prerelease': False, 'tag_name': TAG}
        for corrupt, sha, expected in [(False, COMMIT, None), (True, COMMIT, 'checksum'), (False, 'c' * 40, 'disagree')]:
            responses = [formal, {'object': {'type': 'tag', 'sha': 'e' * 40}}, {'object': {'type': 'commit', 'sha': sha}}]
            with patch.object(image, 'output', side_effect=map(json.dumps, responses)), patch.object(image, 'run', download):
                if expected:
                    with self.assertRaisesRegex(RuntimeError, expected):
                        image.release_identity(VERSION)
                else:
                    self.assertEqual(image.release_identity(VERSION), IDENTITY)
        for flag in ('draft', 'prerelease'):
            with patch.object(image, 'output', return_value=json.dumps({**formal, flag: True})):
                with self.assertRaisesRegex(RuntimeError, 'published formal'):
                    image.release_identity(VERSION)

    def test_receipt_expiry_or_read_error_never_triggers_rebuild(self):
        receipt = {'target_url': 'https://github.com/Castor6/renewlet/actions/runs/12/artifacts/34',
                   'description': VERSION + ' ' + DIGEST}
        missing = subprocess.CompletedProcess([], 1, '', 'gh: Not Found (HTTP 404)')
        with patch.dict(os.environ, RELEASE_COMMIT=COMMIT), patch.object(image, 'run') as build, \
             patch.object(subprocess, 'run', return_value=missing):
            for responses, message in [([COMMIT, OSError('network')], 'network'),
                                       ([COMMIT, json.dumps([[{**receipt, 'context': image.RECEIPT_CONTEXT,
                                                              'creator': {'login': 'github-actions[bot]'}, 'state': 'success'}]]),
                                         '{"expired":true}'], 'refusing to rebuild')]:
                with patch.object(image, 'output', side_effect=responses):
                    with self.assertRaisesRegex((OSError, RuntimeError), message):
                        image.prepare()
            build.assert_not_called()

    def test_receipt_records_only_matching_identity(self):
        with patch.dict(os.environ, RELEASE_COMMIT=COMMIT, CANDIDATE_ARTIFACT_ID='34', GITHUB_RUN_ID='12'), \
             patch.object(image, 'candidate_receipt', side_effect=[None, {'description': 'conflict'}]), \
             patch.object(image, 'run') as write:
            image.record_receipt()
            status = json.loads(write.call_args.kwargs['input'])
            self.assertEqual(status['context'], 'renewlet/registry-candidate')
            self.assertEqual(status['description'], VERSION + ' ' + DIGEST)
            with self.assertRaisesRegex(RuntimeError, 'conflicting'):
                image.record_receipt()
            self.assertEqual(write.call_count, 1)

    def test_restore_reuses_original_binaries_and_verifies_oci_digest(self):
        receipt = {'target_url': 'https://github.com/Castor6/renewlet/actions/runs/12/artifacts/34',
                   'description': VERSION + ' ' + DIGEST}
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr('image.json', json.dumps(IDENTITY))
            for name in ('renewlet-linux-amd64', 'renewlet-linux-arm64', 'image.oci.tar', 'SHA256SUMS',
                         'release.json', 'LICENSE', 'CHANGELOG.md'):
                z.writestr(name, b'original ' + name.encode())
        data = archive.getvalue()
        artifact = {'name': f'renewlet-{VERSION}-{COMMIT}-attempt-2', 'expired': False,
                    'workflow_run': {'id': 12}, 'digest': 'sha256:' + hashlib.sha256(data).hexdigest()}
        workflow = {'repository': {'full_name': image.GH_REPO}, 'event': 'workflow_dispatch',
                    'path': '.github/workflows/release-candidate.yml'}
        jobs = [{'jobs': [{'name': 'source', 'conclusion': 'success'}]}]
        def fake_run(cmd, *args, stdout=None, **kwargs):
            if any('git/ref/tags/' in part for part in cmd):
                return subprocess.CompletedProcess(cmd, 1, '', 'gh: Not Found (HTTP 404)')
            return stdout.write(data)

        for digest in (DIGEST, 'sha256:' + 'c' * 64):
            responses = [COMMIT, *map(json.dumps, (artifact, workflow, jobs, info(digest=digest)))]
            with patch.dict(os.environ, RELEASE_COMMIT=COMMIT), patch.object(image, 'candidate_receipt', return_value=receipt), \
                 patch.object(image, 'output', side_effect=responses), patch.object(image, 'load_baseline') as build, \
                 patch.object(subprocess, 'run', side_effect=fake_run):
                if digest == DIGEST:
                    self.assertTrue(image.prepare())
                    self.assertEqual((image.DIRECTORY / 'renewlet-linux-arm64').read_bytes(), b'original renewlet-linux-arm64')
                else:
                    with self.assertRaisesRegex(RuntimeError, 'digest mismatch'):
                        image.prepare()
                build.assert_not_called()
