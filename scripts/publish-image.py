#!/usr/bin/env python3
"""Build one tested OCI artifact and publish independently to either registry."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile

SOURCE = 'https://github.com/Castor6/renewlet'
GH_REPO = 'Castor6/renewlet'
DIRECTORY = Path('build/candidate')


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def output(*args):
    return run(*args, capture_output=True, timeout=90).stdout.strip()


def version_tuple(value):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', value):
        raise ValueError('Invalid release version')
    return tuple(map(int, value.split('.')))


def repository(channel):
    if channel == 'ghcr':
        return 'ghcr.io/castor6/renewlet'
    registry = os.environ.get('ACR_REGISTRY', '')
    image = os.environ.get('ACR_IMAGE', '')
    if not re.fullmatch(r'[a-z0-9.-]+(?::[0-9]+)?', registry):
        raise ValueError('Invalid ACR_REGISTRY')
    path = image.removeprefix(registry + '/')
    component = r'[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*'
    if not re.fullmatch(rf'{component}(?:/{component})*', path):
        raise ValueError('Invalid ACR_IMAGE')
    return registry + '/' + path


def login(channel, repo):
    password = os.environ['ACR_PASSWORD' if channel == 'acr' else 'GH_TOKEN']
    username = os.environ['ACR_USERNAME'] if channel == 'acr' else os.environ['GITHUB_ACTOR']
    run('skopeo', 'login', '--username', username, '--password-stdin', repo.split('/')[0],
        input=password + '\n', timeout=90)


def remote(image):
    result = subprocess.run(['skopeo', 'inspect', 'docker://' + image], capture_output=True, text=True, timeout=90)
    if result.returncode == 0:
        return json.loads(result.stdout)
    if re.search(r'manifest unknown|no such manifest|name unknown', result.stderr, re.I):
        return None
    raise RuntimeError('Cannot establish registry tag state: ' + result.stderr.strip())


def verify(info, version, commit, digest=None):
    labels = info.get('Labels') or {}
    if any(labels.get('org.opencontainers.image.' + key) != value for key, value in
           (('source', SOURCE), ('version', version), ('revision', commit))):
        raise RuntimeError('Image release identity mismatch')
    if info.get('Architecture') != 'amd64' or info.get('Os') != 'linux':
        raise RuntimeError('Image platform mismatch')
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', info.get('Digest', '')) or (digest is not None and info['Digest'] != digest):
        raise RuntimeError('Image digest mismatch')


def copy(source, destination):
    for attempt in range(3):
        try:
            run('skopeo', 'copy', '--preserve-digests', source, destination, timeout=300)
            return
        except (subprocess.SubprocessError, OSError):
            if attempt == 2:
                raise
            time.sleep(5)


def release_identity(version):
    version_tuple(version)
    release = json.loads(output('gh', 'api', f'repos/{GH_REPO}/releases/tags/castor-v{version}'))
    if release.get('draft') is not False or release.get('prerelease') is not False or release.get('tag_name') != 'castor-v' + version:
        raise RuntimeError('Expected a published formal release')
    with tempfile.TemporaryDirectory() as temp:
        run('gh', 'release', 'download', 'castor-v' + version, '--repo', GH_REPO,
            '--pattern', 'release.json', '--pattern', 'image-digest.txt', '--pattern', 'SHA256SUMS', '--dir', temp, timeout=90)
        checksums = {}
        for line in (Path(temp) / 'SHA256SUMS').read_text().splitlines():
            match = re.fullmatch(r'([a-f0-9]{64})  ([^/\\]+)', line)
            if not match or match[2] in checksums:
                raise RuntimeError('Invalid release checksum manifest')
            checksums[match[2]] = match[1]
        for name in ('release.json', 'image-digest.txt'):
            if checksums.get(name) != hashlib.sha256((Path(temp) / name).read_bytes()).hexdigest():
                raise RuntimeError('Release asset checksum mismatch: ' + name)
        identity = json.loads((Path(temp) / 'release.json').read_text())
        digest = (Path(temp) / 'image-digest.txt').read_text().strip()
    if (identity.get('version') != version or identity.get('tag') != 'castor-v' + version
            or not re.fullmatch(r'[a-f0-9]{40}', identity.get('commit', ''))
            or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest)):
        raise RuntimeError('Invalid immutable release metadata')
    # Bind release metadata to its immutable Git tag, including annotated tags.
    ref = json.loads(output('gh', 'api', f'repos/{GH_REPO}/git/ref/tags/castor-v{version}'))['object']
    for _ in range(10):
        if ref['type'] != 'tag':
            break
        ref = json.loads(output('gh', 'api', f'repos/{GH_REPO}/git/tags/{ref["sha"]}'))['object']
    if ref['type'] != 'commit' or ref['sha'] != identity['commit']:
        raise RuntimeError('Release metadata and Git tag disagree')
    return {'version': version, 'commit': identity['commit'], 'digest': digest}


def formal_versions():
    pages = json.loads(output('gh', 'api', '--paginate', '--slurp', f'repos/{GH_REPO}/releases?per_page=100'))
    versions = []
    for release in (item for page in pages for item in page):
        match = re.fullmatch(r'castor-v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))', release.get('tag_name', ''))
        if match and release.get('draft') is False and release.get('prerelease') is False:
            versions.append(match[1])
    return versions


def require_latest(version):
    versions = [version_tuple(item) for item in formal_versions()]
    if not versions or version_tuple(version) != max(versions):
        raise RuntimeError('Only the latest formal release may advance stable during transfer')


def previous_formal_version(version):
    target = version_tuple(version)
    older = [item for item in formal_versions() if version_tuple(item) < target]
    return max(older, key=version_tuple) if older else '0.0.0'


def verify_tag_available(version, commit):
    result = subprocess.run(['gh', 'api', f'repos/{GH_REPO}/git/ref/tags/castor-v{version}'],
                            capture_output=True, text=True, timeout=90)
    if result.returncode != 0:
        if '(HTTP 404)' in result.stderr:
            return
        raise RuntimeError('Cannot establish existing tag state: ' + result.stderr.strip())
    ref = json.loads(result.stdout)['object']
    for _ in range(10):
        if ref['type'] != 'tag':
            break
        ref = json.loads(output('gh', 'api', f'repos/{GH_REPO}/git/tags/{ref["sha"]}'))['object']
    if ref['type'] != 'commit' or ref['sha'] != commit:
        raise RuntimeError('Existing release tag points to a different commit')


def find_source(identity):
    errors = []
    for channel in ('ghcr', 'acr'):
        try:
            repo = repository(channel)
            login(channel, repo)
            image = repo + '@' + identity['digest']
            info = remote(image)
            if info is None:
                raise RuntimeError('Immutable baseline is absent')
            verify(info, identity['version'], identity['commit'], identity['digest'])
            # Copy now so transfer failures also fall back to the other registry.
            copy('docker://' + image, 'oci-archive:' + str(DIRECTORY / 'baseline.oci.tar'))
            return DIRECTORY / 'baseline.oci.tar'
        except (ValueError, RuntimeError, subprocess.SubprocessError, OSError) as error:
            errors.append(f'{channel}: {error}')
    raise RuntimeError('No verified previous release available: ' + '; '.join(errors))


def load_baseline(previous):
    destination = 'docker-daemon:renewlet-baseline:tested'
    if previous == '0.0.0':
        upstream = os.environ.get('INITIAL_UPSTREAM_BASELINE') or 'ghcr.io/zhiyingzzhou/renewlet:0.3.40'
        run('skopeo', 'copy', '--override-os', 'linux', '--override-arch', 'amd64',
            'docker://' + upstream, destination, timeout=300)
    else:
        archive = find_source(release_identity(previous))
        run('skopeo', 'copy', 'oci-archive:' + str(archive), destination, timeout=300)
        archive.unlink()


RECEIPT_CONTEXT = 'renewlet/registry-candidate'


def candidate_receipt(commit):
    pages = json.loads(output('gh', 'api', '--paginate', '--slurp',
                              f'repos/{GH_REPO}/commits/{commit}/statuses?per_page=100'))
    latest = None
    for status in (item for page in pages for item in page):
        if status.get('context') == RECEIPT_CONTEXT:
            if status.get('state') != 'success' or status.get('creator', {}).get('login') != 'github-actions[bot]':
                raise RuntimeError('Candidate receipt has an unexpected issuer or state')
            if latest is None:
                latest = status
            elif status['description'] != latest['description']:
                raise RuntimeError('Conflicting durable candidate receipts')
    return latest


def restore_receipt(receipt, version, commit):
    match = re.fullmatch(re.escape(f'https://github.com/{GH_REPO}/actions/runs/') + r'(\d+)/artifacts/(\d+)', receipt.get('target_url', ''))
    digest_match = re.fullmatch(re.escape(version) + r' (sha256:[a-f0-9]{64})', receipt.get('description', ''))
    if not match or not digest_match:
        raise RuntimeError('Candidate receipt identity is invalid')
    run_id, artifact_id = match.groups()
    base = 'repos/' + GH_REPO
    artifact = json.loads(output('gh', 'api', f'{base}/actions/artifacts/{artifact_id}'))
    expected_name = re.escape(f'renewlet-{version}-{commit}') + r'-attempt-[1-9]\d*'
    if (artifact.get('expired') or not re.fullmatch(expected_name, artifact.get('name', ''))
            or str(artifact.get('workflow_run', {}).get('id')) != run_id):
        raise RuntimeError('Recorded candidate artifact unavailable or mismatched; refusing to rebuild')
    workflow = json.loads(output('gh', 'api', f'{base}/actions/runs/{run_id}'))
    if (workflow.get('repository', {}).get('full_name') != GH_REPO
            or workflow.get('path', '').split('@')[0] != '.github/workflows/release-candidate.yml'
            or workflow.get('event') not in ('pull_request', 'workflow_dispatch')):
        raise RuntimeError('Candidate artifact came from an untrusted workflow')
    job_pages = json.loads(output('gh', 'api', '--paginate', '--slurp',
                                 f'{base}/actions/runs/{run_id}/jobs?filter=all&per_page=100'))
    jobs = (job for page in job_pages for job in page['jobs'])
    if not any(job.get('name') == 'source' and job.get('conclusion') == 'success' for job in jobs):
        raise RuntimeError('Candidate run did not validate its version PR')
    names = ('renewlet-linux-amd64', 'renewlet-linux-arm64', 'CHANGELOG.md', 'LICENSE',
             'release.json', 'SHA256SUMS', 'image.json', 'image.oci.tar')
    with tempfile.TemporaryFile() as archive:
        subprocess.run(['gh', 'api', f'{base}/actions/artifacts/{artifact_id}/zip'],
                       check=True, stdout=archive, timeout=300)
        archive.seek(0)
        if artifact.get('digest') != 'sha256:' + hashlib.file_digest(archive, 'sha256').hexdigest():
            raise RuntimeError('Candidate artifact checksum mismatch')
        with zipfile.ZipFile(archive) as contents:
            if sorted(contents.namelist()) != sorted(names):
                raise RuntimeError('Candidate artifact file set mismatch')
            for name in names:
                with contents.open(name) as source, (DIRECTORY / name).open('wb') as target:
                    shutil.copyfileobj(source, target)
    identity = json.loads((DIRECTORY / 'image.json').read_text())
    if any(identity.get(key) != value for key, value in
           {'version': version, 'commit': commit, 'digest': digest_match[1]}.items()):
        raise RuntimeError('Candidate artifact contradicts durable receipt')
    info = json.loads(output('skopeo', 'inspect', 'oci-archive:' + str(DIRECTORY / 'image.oci.tar')))
    verify(info, version, commit, digest_match[1])
    return identity


def record_receipt():
    identity = json.loads((DIRECTORY / 'image.json').read_text())
    version, commit, digest = identity['version'], identity['commit'], identity['digest']
    version_tuple(version)
    if commit != os.environ['RELEASE_COMMIT'] or not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise RuntimeError('Invalid candidate receipt identity')
    artifact_id, run_id = os.environ['CANDIDATE_ARTIFACT_ID'], os.environ['GITHUB_RUN_ID']
    if not artifact_id.isdigit() or not run_id.isdigit():
        raise RuntimeError('Invalid artifact or workflow run ID')
    previous = candidate_receipt(commit)
    description = version + ' ' + digest
    if previous and previous.get('description') != description:
        raise RuntimeError('Refusing to replace a conflicting durable candidate receipt')
    run('gh', 'api', f'repos/{GH_REPO}/statuses/{commit}', '--method', 'POST', '--input', '-',
        input=json.dumps({'state': 'success', 'context': RECEIPT_CONTEXT, 'description': description,
                          'target_url': f'https://github.com/{GH_REPO}/actions/runs/{run_id}/artifacts/{artifact_id}'}),
        capture_output=True, timeout=90)


def prepare():
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    version = json.loads(Path('package.json').read_text())['version']
    version_tuple(version)
    commit = os.environ['RELEASE_COMMIT']
    if version == '0.0.0' or not re.fullmatch(r'[a-f0-9]{40}', commit) or output('git', 'rev-parse', 'HEAD') != commit:
        raise RuntimeError('Invalid approved release checkout')
    verify_tag_available(version, commit)
    receipt = candidate_receipt(commit)
    if receipt:
        restore_receipt(receipt, version, commit)
        return True

    # Every upload goes through the receipt. An existing release without one
    # cannot establish the identity of the original tested candidate.
    existing = subprocess.run(['gh', 'api', f'repos/{GH_REPO}/releases/tags/castor-v{version}'],
                              capture_output=True, text=True, timeout=90)
    if existing.returncode == 0 or '(HTTP 404)' not in existing.stderr:
        raise RuntimeError('Cannot build: existing release or unknown release state')

    previous = previous_formal_version(version)
    load_baseline(previous)
    candidate = 'renewlet-candidate:tested'
    run('docker', 'build', '--platform', 'linux/amd64', '-f', 'Dockerfile',
        '--build-arg', 'VERSION=' + version, '--build-arg', 'COMMIT=' + commit,
        '--build-arg', 'BUILD_TIME=' + os.environ['BUILD_TIME'], '-t', candidate, '.')
    run('bash', 'scripts/release_smoke_test.sh', '--candidate-image', candidate,
        '--previous-image', 'renewlet-baseline:tested')
    archive = 'oci-archive:' + str(DIRECTORY / 'image.oci.tar')
    run('skopeo', 'copy', 'docker-daemon:' + candidate, archive, timeout=300)
    info = json.loads(output('skopeo', 'inspect', archive))
    verify(info, version, commit)
    identity = {'version': version, 'commit': commit, 'digest': info['Digest']}
    (DIRECTORY / 'image.json').write_text(json.dumps(identity, indent=2) + '\n')
    return False


def publish(channel, identity, archive, advance=True):
    repo = repository(channel)
    login(channel, repo)
    version, commit, digest = identity['version'], identity['commit'], identity['digest']
    info = json.loads(output('skopeo', 'inspect', 'oci-archive:' + str(archive)))
    verify(info, version, commit, digest)
    # Inspect all immutable tags before writing anything.
    tags = ('castor-v' + version, 'sha-' + commit)
    missing = []
    for tag in tags:
        current = remote(repo + ':' + tag)
        if current is not None:
            verify(current, version, commit, digest)
        else:
            missing.append(tag)
    stable = remote(repo + ':stable') if advance else None
    move_stable = advance
    if stable is not None:
        labels = stable.get('Labels') or {}
        stable_version = labels.get('org.opencontainers.image.version', '')
        if labels.get('org.opencontainers.image.source') != SOURCE:
            raise RuntimeError('Unexpected stable image source')
        if version_tuple(stable_version) > version_tuple(version):
            move_stable = False
        elif stable_version == version:
            verify(stable, version, commit, digest)
    for tag in missing:
        copy('oci-archive:' + str(archive), 'docker://' + repo + ':' + tag)
        verify(remote(repo + ':' + tag) or {}, version, commit, digest)
    if move_stable:
        copy('oci-archive:' + str(archive), 'docker://' + repo + ':stable')
        verify(remote(repo + ':stable') or {}, version, commit, digest)
    result = {**identity, 'channel': channel, 'stableAdvanced': move_stable}
    Path('build/result').mkdir(parents=True, exist_ok=True)
    Path('build/result/image.json').write_text(json.dumps(result, indent=2) + '\n')
    with open(os.environ.get('GITHUB_STEP_SUMMARY', os.devnull), 'a') as stream:
        stream.write(f'{channel}: published {version} `{digest}`; stable advanced: {move_stable}\n')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=('prepare', 'publish', 'transfer', 'receipt'))
    parser.add_argument('--channel', choices=('acr', 'ghcr'))
    parser.add_argument('--version')
    parser.add_argument('--advance-stable', action='store_true')
    args = parser.parse_args()
    if args.command == 'prepare':
        restored = prepare()
        with open(os.environ['GITHUB_OUTPUT'], 'a') as stream:
            stream.write(f'restored={str(restored).lower()}\n')
    elif args.command == 'receipt':
        record_receipt()
    elif args.command == 'publish':
        if not args.channel:
            parser.error('--channel is required')
        identity = json.loads((DIRECTORY / 'image.json').read_text())
        version_tuple(identity['version'])
        if (identity['version'] == '0.0.0' or not re.fullmatch(r'[a-f0-9]{40}', identity['commit'])
                or not re.fullmatch(r'sha256:[a-f0-9]{64}', identity['digest'])):
            raise ValueError('Invalid candidate identity')
        publish(args.channel, identity, DIRECTORY / 'image.oci.tar')
    else:
        if not args.channel or not args.version:
            parser.error('--channel and --version are required')
        DIRECTORY.mkdir(parents=True, exist_ok=True)
        identity = release_identity(args.version)
        if args.advance_stable:
            require_latest(args.version)
        archive = find_source(identity)
        publish(args.channel, identity, archive, advance=args.advance_stable)


if __name__ == '__main__':
    main()
