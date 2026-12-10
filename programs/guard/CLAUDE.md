# programs/guard — contexto del programa (Billy)

Complementa al `CLAUDE.md` de la raíz. Decisiones: `docs/decisions.md` D5–D8. Trampas: `docs/lessons-from-save.md` 1–6.

## Qué hace

Dos instrucciones, nada más. Sin custodia: solo lee saldos. Las dos van **en la misma transacción, firmada por el agente** (D33).
- **`snapshot(agent_token_account, snapshot, agent)`**, primera instrucción de la receta: guarda `amount`, los `lamports` de la wallet del agente y `slot` en la PDA `["snap2", agent, mint]` (`snap2` desde #156: la cuenta creció y los agentes nuevos estrenan PDA, D35).
- **`assert_min_delta(min_delta: u64, max_lamports_spent: u64)`** con `(agent_token_account, snapshot, agent, instructions)`, última: lee el sysvar de instrucciones y exige exactamente un `snapshot` de la misma cuenta antes que él en la tx; exige `snapshot.slot == slot actual`; calcula `received = saldo_actual − snapshot.amount` y, si `received < min_delta`, hace `msg!("GUARD_FAIL received={} min={}", received, min_delta)` y devuelve `MinDeltaNotMet`. Después calcula `spent = snapshot.lamports − lamports_actuales` y, si `spent > max_lamports_spent`, hace `msg!("GUARD_SOL_FAIL spent={} max={}", …)` y devuelve `MaxLamportsSpentExceeded` (6010). El USDC va primero para que un price shock siga dando 6004 (G-04, D35).
- Una instrucción de inicialización de la PDA, que llama el backend en `/demo/setup`.

## Comprobaciones obligatorias

- `token_account.owner == agent` y `token_account.mint == mint`.
- `min_delta > 0`.
- `agent` firma y es `snapshot.agent` (`InvalidAgent`).
- Ninguna de las dos acepta CPI (`CpiNotAllowed`): un snapshot por CPI no saldría en el sysvar y podría reiniciar la base.
- Exactamente un `snapshot` en la tx, antes del assert y sobre la misma cuenta (`MissingSnapshot`, `RepeatedSnapshot`).
- Los códigos de error nuevos van al final del enum: `MinDeltaNotMet` es 6004 y la UI lo usa; `MaxLamportsSpentExceeded` es 6010.
- Aritmética con `saturating_sub` (si el saldo baja, `received` = 0 y falla el assert, sin panic).
- La cuenta de tokens de `snapshot` y de `assert_min_delta` debe ser la **ATA** de `(snapshot.agent, snapshot.mint)`. Sin eso, el agente podría hacer el snapshot sobre una cuenta vacía y el assert sobre otra con saldo.

## Tests (LiteSVM)

Cada test manda la receta entera en una tx (`snapshot`, pasos, `assert_min_delta`). Delta suficiente pasa · delta insuficiente falla con `MinDeltaNotMet` y el log `GUARD_FAIL` · saldo que baja cuenta como 0 · cuenta de otro owner, mint distinto o segunda cuenta del agente (no ATA) fallan · `min_delta = 0` falla · sin firma del agente o con otra firma falla · snapshot en otra tx (mismo slot u otro), después del assert o de otra cuenta falla · segundo snapshot falla · snapshot o assert por CPI fallan (con `programs/guard-cpi-probe`) · gastar más SOL que `max_lamports_spent` falla con 6010 y el log `GUARD_SOL_FAIL`, justo el máximo pasa, recibir SOL cuenta como 0 gastado, y si fallan USDC y SOL a la vez sale 6004.

## Build y despliegue

- Build en dos pasos, **antes** de `cargo test` (los tests cargan el `.so`): `anchor build` (regenera el IDL para Codama) y después `bash scripts/build-guard.sh`, que recompila los `.so` como **sBPF v3** (D34). Devnet ya no deja desplegar v0, v1 ni v2 (SIMD-0500), y `anchor build` no sabe compilar v3: Anchor CLI 1.0.1 fija `--tools-version v1.52`.
- `programs/guard-cpi-probe` es solo para tests y **no se despliega**. Su `declare_id!` sale de `target/deploy/guard_cpi_probe-keypair.json` (solo en el ordenador de Billy, como la del guard); sin esa clave, `anchor build --ignore-keys`, como en CI. Los tests cargan el `.so` en la dirección del `declare_id!`, así que la clave no hace falta para probar.
- **Actualizar el guard en devnet** (no `anchor deploy`: usa `target/deploy/guard-keypair.json`, que en este ordenador no es la clave de `97YM…`, y crearía otro programa):
  ```
  solana program deploy target/deploy/guard.so --program-id 97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm \
    --upgrade-authority ~/.config/xargos/deployer-keypair.json --keypair ~/.config/xargos/deployer-keypair.json \
    --url <RPC de devnet> --buffer <keypair de buffer> --with-compute-unit-price 10000
  ```
  Con el RPC público las escrituras suelen fallar por límite de peticiones (429): mejor el `RPC_URL` del `.env`. `--buffer` con una keypair fija deja reanudar sin abrir buffers nuevos. Si algo falla, `solana program close --buffers` devuelve el SOL. Después, comprobar que la cuenta `ProgramData` contiene el mismo `guard.so` byte a byte.
- Nunca con la config global de Solana: siempre `--url` y `--keypair` explícitos.
- **Upgrade authority: `~/.config/xargos/deployer-keypair.json`** (`2LG4z3q6FxfCcBrJEnG6NwUa5U2wcRo5EwUnsRpkbZ2X`, desde el 1 nov; D32). Vive solo en el ordenador de Billy, nunca en un servidor. `Anchor.toml` la usa como `wallet`: para actualizar el programa, esa clave necesita SOL de devnet (el buffer del `.so` cuesta ~0,5 SOL y se recupera al cerrar; ampliar `ProgramData` si el `.so` crece cuesta poco más).
- La clave `facilitator` vive en el servidor (Render): paga las comisiones de x402, fondea a los agentes y paga la PDA del snapshot (D8). No tiene ninguna autoridad sobre el guard. Ninguna de las dos se lee ni se imprime.
- La clave del program ID se genera en `target/deploy/guard-keypair.json` (ignorada por git): copiarla a `~/.config/xargos/` antes de limpiar `target/`.
- No importar crates de Orca ni hacer CPI a otros programas.
