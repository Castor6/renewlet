#!/usr/bin/env python3
"""Publish verified candidate artifacts as an idempotent GitHub Release."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return 'sha256:' + h.hexdigest()


def version_tuple(version):
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', version) or version == '0.0.0':
        raise ValueError('Invalid personal version')
    return tuple(map(int, version.split('.')))


def release_notes(source, version):
    sections = re.split(r'^## ', (source / 'CHANGELOG.md').read_text(), flags=re.M)
    notes = [s.split('\n', 1)[1].strip() for s in sections[1:] if s.split('\n', 1)[0].strip() == version]
    if len(notes) != 1 or not notes[0]:
        raise RuntimeError('Expected exactly one nonempty changelog section for this version')
    return notes[0]


def write_checksums(directory):
    files = sorted(p for p in directory.iterdir() if p.name != 'SHA256SUMS')
    (directory / 'SHA256SUMS').write_text(''.join(digest(p)[7:] + '  ' + p.name + '\n' for p in files))


def copy_verified(source, destination, names):
    checksums = {}
    for line in (source / 'SHA256SUMS').read_text().splitlines():
        checksum, name = line.split(maxsplit=1)
        if name in checksums or not re.fullmatch(r'[0-9a-f]{64}', checksum):
            raise RuntimeError('Invalid candidate checksum manifest')
        checksums[name] = 'sha256:' + checksum
    if set(checksums) != set(names):
        raise RuntimeError('Invalid candidate checksum file set')
    for name in names:
        path = source / name
        if path.is_symlink() or not path.is_file() or digest(path) != checksums.get(name):
            raise RuntimeError('Candidate checksum mismatch: ' + name)
        shutil.copyfile(path, destination / name)


def prepare(source, destination, commit):
    channels = json.loads((source / 'channels.json').read_text())
    if not isinstance(channels, list) or not channels or not set(channels) <= {'acr', 'ghcr'}:
        raise RuntimeError('A verified registry publication is required')
    release = json.loads((source / 'release.json').read_text())
    version = release['version']
    version_tuple(version)
    tag = 'castor-v' + version
    if not re.fullmatch(r'[a-f0-9]{40}', commit) or release != {'version': version, 'tag': tag, 'commit': commit}:
        raise RuntimeError('Candidate release identity mismatch')
    image = json.loads((source / 'image.json').read_text())
    image_digest = image['digest']
    if image['version'] != version or image['commit'] != commit or not re.fullmatch(r'sha256:[a-f0-9]{64}', image_digest):
        raise RuntimeError('Published image identity mismatch')
    copy_verified(source, destination, ('renewlet-linux-amd64', 'renewlet-linux-arm64', 'CHANGELOG.md', 'LICENSE', 'release.json'))
    (destination / 'image-digest.txt').write_text(image_digest + '\n')
    write_checksums(destination)
    body = release_notes(source, version) + f'\n\n提交 `{commit}`\n\n镜像摘要 `{image_digest}`\n'
    return version, tag, body


class GitHub:
    def __init__(self, repo):
        if repo != 'Castor6/renewlet':
            raise RuntimeError('Unexpected release repository')
        self.repo = repo

    def api(self, path, method='GET', data=None, optional=False):
        command = ['gh', 'api', 'repos/' + self.repo + '/' + path, '--method', method]
        if data is not None:
            command += ['--input', '-']
        result = subprocess.run(command, input=json.dumps(data) if data is not None else None,
                                capture_output=True, text=True, check=False)
        if result.returncode:
            if optional and '(HTTP 404)' in result.stderr:
                return None
            raise RuntimeError('GitHub API request failed: ' + result.stderr.strip())
        return json.loads(result.stdout) if result.stdout.strip() else None

    def listing(self, path):
        items = []
        for page in range(1, 1001):
            batch = self.api(f'{path}?per_page=100&page={page}')
            items.extend(batch)
            if len(batch) < 100:
                return items
        raise RuntimeError('GitHub pagination limit exceeded')

    def upload(self, tag, path):
        subprocess.run(['gh', 'release', 'upload', tag, str(path), '--repo', self.repo], check=True)

    def asset_digest(self, asset):
        with tempfile.TemporaryFile() as stream:
            subprocess.run(['gh', 'api', f'repos/{self.repo}/releases/assets/{asset["id"]}',
                            '-H', 'Accept: application/octet-stream'], check=True, stdout=stream)
            stream.seek(0)
            return 'sha256:' + hashlib.file_digest(stream, 'sha256').hexdigest()


def publish(client, directory, commit, version, tag, body):
    # Never move an existing tag. Resolve annotated tags to the final commit.
    ref = client.api('git/ref/tags/' + tag, optional=True)
    if ref is None:
        ref = client.api('git/refs', 'POST', {'ref': 'refs/tags/' + tag, 'sha': commit})
    obj = ref['object']
    for _ in range(10):
        if obj['type'] != 'tag':
            break
        obj = client.api('git/tags/' + obj['sha'])['object']
    if obj['type'] != 'commit' or obj['sha'] != commit:
        raise RuntimeError('Existing release tag points to a different commit')
    releases = client.listing('releases')
    matching = [r for r in releases if r['tag_name'] == tag]
    if len(matching) > 1:
        raise RuntimeError('Duplicate release tag')
    release = matching[0] if matching else client.api('releases', 'POST', {
        'tag_name': tag, 'target_commitish': commit, 'name': tag, 'body': body,
        'draft': True, 'prerelease': False, 'make_latest': 'false'})
    if release.get('prerelease'):
        raise RuntimeError('Existing release unexpectedly marked prerelease')
    assets = {a['name']: a for a in client.listing(f'releases/{release["id"]}/assets')}
    for path in sorted(directory.iterdir()):
        asset = assets.get(path.name)
        if asset:
            # GitHub may leave a zero-byte "starter" asset after an interrupted upload (e.g. HTTP 502).
            if release['draft'] and asset.get('state') == 'starter' and asset.get('size') == 0 and asset.get('id') is not None:
                client.api(f'releases/assets/{asset["id"]}', 'DELETE')
                client.upload(tag, path)
            elif asset.get('state') != 'uploaded' or client.asset_digest(asset) != digest(path):
                raise RuntimeError('Existing release asset differs: ' + path.name)
        elif not release['draft']:
            raise RuntimeError('Published release is missing asset: ' + path.name)
        else:
            client.upload(tag, path)
    # Read back every uploaded asset before exposing the release.
    assets = {a['name']: a for a in client.listing(f'releases/{release["id"]}/assets')}
    if set(assets) != {p.name for p in directory.iterdir()}:
        raise RuntimeError('Uploaded release asset set differs')
    for path in directory.iterdir():
        asset = assets.get(path.name)
        if not asset or asset.get('state') != 'uploaded' or client.asset_digest(asset) != digest(path):
            raise RuntimeError('Uploaded release asset verification failed: ' + path.name)
    if release['draft']:
        newer = any(not r['draft'] and not r['prerelease'] and re.fullmatch(r'castor-v\d+\.\d+\.\d+', r['tag_name'])
                    and version_tuple(r['tag_name'][8:]) > version_tuple(version) for r in releases)
        release = client.api(f'releases/{release["id"]}', 'PATCH', {
            'draft': False, 'name': tag, 'body': body, 'make_latest': 'true' if not newer else 'false'})
    return release['html_url']


def main():
    commit = os.environ['RELEASE_COMMIT']
    client = GitHub(os.environ['GITHUB_REPOSITORY'])
    with tempfile.TemporaryDirectory(prefix='renewlet-github-release-') as temp:
        destination = Path(temp)
        version, tag, body = prepare(Path('build/candidate'), destination, commit)
        url = publish(client, destination, commit, version, tag, body)
    print('GitHub Release verified: ' + url)
    with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as summary:
        summary.write(f'GitHub Release: {url}\n')


if __name__ == '__main__':
    main()
