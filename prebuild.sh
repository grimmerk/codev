mkdir -p ../node_modules/@prisma/engines
cp -r node_modules/@prisma/engines/dist ../node_modules/@prisma/engines/
cp node_modules/@prisma/engines/package.json  ../node_modules/@prisma/engines/

if [ -e node_modules/@prisma/engines/migration-engine-darwin-arm64 ]
then
    echo "migration arm64 exists. arm mac. copy darwin-arm64 as darin"
    cp node_modules/@prisma/engines/migration-engine-darwin-arm64 node_modules/@prisma/engines/migration-engine-darwin 

    # cp node_modules/@prisma/engines/introspection-engine-darwin-arm64 node_modules/@prisma/engines/introspection-engine-darwin
    # cp node_modules/@prisma/engines/libquery_engine-darwin-arm64.dylib.node node_modules/@prisma/engines/libquery_engine-darwin.dylib.node 
    # cp node_modules/@prisma/engines/prisma-fmt-darwin-arm64 node_modules/@prisma/engines/prisma-fmt-darwin 
else
    echo "migration arm64 does no exist, is cpu mac, not handle yet"
fi

# Full-text transcript search sidecar (native/codev-index, Rust). Built for
# the host architecture and shipped via forge's extraResource; without cargo
# the app is built without it and `text:` search reports itself unavailable.
if command -v cargo >/dev/null 2>&1
then
    echo "building native/codev-index (release)"
    cargo build --release --locked --manifest-path native/codev-index/Cargo.toml || exit 1
else
    echo "WARNING: cargo not found - building CodeV WITHOUT full-text transcript search (codev-index)"
fi
