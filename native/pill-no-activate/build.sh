#!/bin/sh
# Compile pill_no_activate.mm (universal) into build/pill-no-activate.node.
# Run by forge.config.ts when it packages the notarized build; needs only clang (Xcode command
# line tools) and the headers that come with node. Exits non-zero on failure.
set -e
cd "$(dirname "$0")"
include=$(node -p "require('path').join(process.execPath, '../../include/node')")
if [ ! -f "$include/node_api.h" ]; then
    echo "ERROR: $include/node_api.h not found: this node was installed without its headers."
    echo "       Use a node from nodejs.org, nvm or setup-node to build CodeV."
    exit 1
fi
mkdir -p build
# 12.0: LSMinimumSystemVersion in forge.config.ts.
clang++ -std=c++17 -fobjc-arc -Os -Wall -Werror -bundle -undefined dynamic_lookup \
    -arch arm64 -arch x86_64 -mmacosx-version-min=12.0 \
    -I"$include" -framework AppKit pill_no_activate.mm -o build/pill-no-activate.node
echo "built native/pill-no-activate/build/pill-no-activate.node"
