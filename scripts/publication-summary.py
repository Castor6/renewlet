#!/usr/bin/env python3
"""Report partial publication without hiding either matrix job failure."""
import json
import os
from pathlib import Path


def summarize(candidate, results):
    channels = set()
    for item in results:
        if any(item[key] != candidate[key] for key in ('version', 'commit', 'digest')):
            raise RuntimeError('Published channel identity mismatch')
        channel = item.get('channel')
        if channel not in ('acr', 'ghcr') or channel in channels:
            raise RuntimeError('Invalid publication result channel')
        channels.add(channel)
    return channels


def main():
    directory = Path('build/candidate')
    candidate = json.loads((directory / 'image.json').read_text())
    published_root = Path('build/published')
    # actions/download-artifact@v6 writes directly to path when only one artifact matches pattern.
    result_paths = sorted(
        p for p in (published_root / 'image.json', *published_root.glob('*/image.json'))
        if p.is_file() and not p.is_symlink()
    )
    channels = summarize(candidate, [json.loads(p.read_text()) for p in result_paths])
    with open(os.environ.get('GITHUB_STEP_SUMMARY', os.devnull), 'a') as stream:
        stream.write('## Registry publication\n\n')
        for channel in ('acr', 'ghcr'):
            stream.write(f'- {channel}: {"success" if channel in channels else "failed or incomplete"}\n')
        stream.write('\nAny failed channel keeps the overall workflow red; successful images remain usable.\n')
    if not channels:
        raise RuntimeError('Both registry publications failed; no GitHub Release will be published')
    (directory / 'channels.json').write_text(json.dumps(sorted(channels)) + '\n')


if __name__ == '__main__':
    main()
