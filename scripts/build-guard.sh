#!/usr/bin/env bash
# Compila los programas como sBPF v3, la única versión que devnet deja desplegar (D34).
# Uso (desde la raíz, después de `anchor build`, que regenera el IDL):
#   bash scripts/build-guard.sh
# `anchor build` no sirve para esto: Anchor CLI 1.0.1 pasa siempre `--tools-version v1.52`,
# y esas platform-tools no traen std para sbpfv3. Por eso se llama a `cargo-build-sbf`.
set -euo pipefail

cd "$(dirname "$0")/.."

# Fijada: sin ella, cargo-build-sbf reutiliza las v1.52 que deja `anchor build` (sin v3) y falla
# con E0463. v1.54 es la que compiló el guard desplegado el 10 dic (sha256 1791a6eaff9bca6b…).
TOOLS="v1.54"

for program in guard guard-cpi-probe; do
  cargo-build-sbf --manifest-path "programs/$program/Cargo.toml" --arch v3 --tools-version "$TOOLS"
done

# e_flags de la cabecera ELF (offset 48): 3 = sBPF v3.
for so in target/deploy/guard.so target/deploy/guard_cpi_probe.so; do
  version=$(od -An -tu4 -j48 -N4 "$so" | tr -d ' ')
  if [ "$version" != "3" ]; then
    echo "ERROR: $so es sBPF v$version, no v3: devnet no lo deja desplegar." >&2
    exit 1
  fi
done

echo "==> guard.so y guard_cpi_probe.so son sBPF v3"
