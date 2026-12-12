#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
# Standalone Command Line Tools ship Swift Testing without XCTest.
frameworks="$(xcode-select -p)/Library/Developer/Frameworks"
if [[ -d "$frameworks/Testing.framework" ]]; then
    swift test --disable-xctest -Xswiftc "-F$frameworks" -Xswiftc -Xfrontend -Xswiftc -disable-cross-import-overlays -Xlinker -rpath -Xlinker "$frameworks"
else
    swift test
fi
