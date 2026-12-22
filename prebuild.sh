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
    # Too old a toolchain fails deep in a dependency; say what is needed first.
    need=$(sed -n 's/^rust-version *= *"\(.*\)"/\1/p' native/codev-index/Cargo.toml)
    have=$(cargo --version | awk '{print $2}')
    if ! awk -v have="$have" -v need="$need" 'BEGIN {
        split(have, h, "[.-]"); split(need, n, ".")
        for (i = 1; i <= 3; i++) { if (h[i] + 0 > n[i] + 0) exit 0; if (h[i] + 0 < n[i] + 0) exit 1 }
        exit 0 }'
    then
        echo "ERROR: native/codev-index needs Rust $need or newer; cargo here is $have."
        echo "       Run 'rustup update stable' (or take cargo off PATH to build CodeV without full-text search)."
        exit 1
    fi
    echo "building native/codev-index (release, Rust $have)"
    cargo build --release --locked --manifest-path native/codev-index/Cargo.toml || exit 1
else
    echo "WARNING: cargo not found - building CodeV WITHOUT full-text transcript search (codev-index)"
fi

# The notch pill's native addon: a click on the pill must not activate CodeV
# (native/pill-no-activate). forge.config.ts ships it in the notarized build
# only and refuses to package without it.
if [ "$(uname)" = Darwin ]
then
    sh native/pill-no-activate/build.sh || exit 1
fi
