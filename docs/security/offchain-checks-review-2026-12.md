# Revisión interna de las comprobaciones off-chain (dic 2026)

Issue #148. Parte de la revisión interna de seguridad de la semana 1 del acelerador; la del programa guard va en #147.

**Alcance:** lo que hace el agente antes de firmar y antes de enviar, es decir, lo que en la presentación llamamos "the agent checks before signing":

- `packages/shared/src/verify-transaction.ts` (`verifyRecipeTransaction`), antes de firmar;
- `apps/web/lib/solana/check-accounts.ts` (`checkAgentAccounts`), después de simular y antes de enviar;
- cómo los usa la web: `apps/web/features/demo/real-signer.ts` y `apps/web/lib/solana/send.ts`.

Revisado sobre `develop` en `72cdd30`.

**Modelo de amenaza:** el backend puede estar comprometido o mentir. Lo que estas comprobaciones tienen que garantizar es que el agente no firma una transacción que le quite fondos o el control de sus cuentas, aunque la respuesta de `/build` sea maliciosa. Hoy todo corre en devnet con un agente de demo recién creado, así que el impacto real ahora es bajo. Las gravedades están pensadas para mainnet, que es el hito 3.

## Hallazgos

Formato: `ID | área | descripción | gravedad | estado`.

| ID | Área | Descripción | Gravedad | Estado |
|---|---|---|---|---|
| OC-1 | verificador | El ID del programa guard sale de la respuesta del backend (`build.guard.programId`) y no está fijado en el cliente | Alta | Issue #149 |
| OC-2 | verificador y comparación | La cuenta vigilada (`build.guard.watchedAccount`) sale de la respuesta: el cliente no comprueba que sea la ATA del agente para el mint de USDC demo | Alta | Issue #150 |
| OC-3 | verificador y comparación | `System Allocate` sobre la wallet del agente no se rechaza ni se detecta, y deja su SOL bloqueado (confirmado con LiteSVM) | Media | Issue #151 |
| OC-4 | comparación | Solo se comparan las cuentas que deriva el navegador más las que lista el backend: cualquier otra cuenta de token del agente se puede vaciar sin que se vea | Media (alta en mainnet) | Issue #152 |
| OC-5 | comparación | `MAX_SOL_DROP_LAMPORTS` es una cifra fija medida una vez en devnet | Baja | Aceptado en devnet; revisar antes de mainnet |
| OC-7 | envío | La web busca la línea `GUARD_FAIL` en todo el log de la simulación, no solo dentro de la llamada al guard | Baja | Issue #160 (G-08 en `guard-review-2026-12.md`) |
| OC-6 | garantía | Solo se protege el mínimo: el valor por encima de `minDelta` se puede desviar | Info | Aceptado: es el diseño |

### OC-1 · El ID del guard no está fijado en el cliente (alta)

`verifyRecipeTransaction` añade `build.guard.programId` a la lista de programas permitidos (`verify-transaction.ts:90`) y comprueba que el snapshot y el assert llamen a ese programa (líneas 104–135). Pero ese ID lo da el backend. Ni `packages/shared` ni `apps/web` comparan el ID con el del guard desplegado (`97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm`, que sí está en `packages/guard-client` como `GUARD_PROGRAM_ADDRESS`).

**Escenario:** un backend malicioso despliega un programa propio con los mismos discriminadores de `snapshot` y `assert_min_delta`, que no comprueba nada, y lo pone en `build.guard.programId`. El verificador acepta la transacción, porque ese programa pasa a estar "permitido". Lo único que queda es la simulación (`check-accounts.ts`), y un programa propio puede comportarse distinto en la simulación y en la ejecución real (por ejemplo, según el slot o una cuenta que el atacante cambia justo antes). La garantía on-chain desaparece sin que el agente lo vea.

**Arreglo propuesto:** fijar el ID del guard en el cliente y rechazar la respuesta si `build.guard.programId` es distinto. Por ejemplo, un parámetro `guardProgramId` obligatorio en `verifyRecipeTransaction` que la web rellena con `GUARD_PROGRAM_ADDRESS`. Toca `packages/shared`: va en su propia PR (regla 8).

### OC-2 · La cuenta vigilada no está fijada en el cliente (alta)

`watchedAccount` también sale de la respuesta. El verificador solo comprueba que el snapshot y el assert la usen (líneas 99–100, 116 y 132). La web la mete en la lista de cuentas a comparar (`real-signer.ts:31`) pero no la deriva: no comprueba que sea la ATA del agente para el mint de USDC demo. `checkAgentAccounts` solo exige que su dueño sea el agente (`check-accounts.ts:87`).

**Escenario:** el backend crea un token sin valor y un pool de Whirlpool contra SOL. La transacción vende las posiciones del agente en ese pool, y `watchedAccount` es la ATA del agente para el token sin valor. El guard (el de verdad) ve que ese saldo sube al menos `minDelta` y no revierte; la simulación también lo ve subir. El agente recibe tokens que no valen nada. Whirlpool es un programa permitido y el agente es dueño de la ATA, así que nada lo para.

**Arreglo propuesto:** el cliente calcula la cuenta vigilada él mismo, como `associatedTokenAddress(agent, DEMO_USDC_MINT, TOKEN_PROGRAM)`, y rechaza la respuesta si no coincide. Hace falta que el cliente conozca el mint de USDC demo por una vía que no sea la misma respuesta (constante o variable de entorno de la web). Mismo cambio de contrato que OC-1.

En la cadena nada lo impide, porque `init_snapshot` no tiene restricciones: cualquiera puede crear la PDA `["snap", agent, mint]` del agente para el token sin valor (G-06 en `guard-review-2026-12.md`). El arreglo sigue siendo el del cliente (#150).

### OC-3 · `System Allocate` bloquea el SOL del agente (media)

`SYSTEM_FORBIDDEN` (`verify-transaction.ts:28–31`) rechaza `Assign` (1) y `AssignWithSeed` (10), pero no `Allocate` (8) ni `AllocateWithSeed` (9). `checkAgentAccounts` solo mira si la wallet se vacía o cambia de dueño (`check-accounts.ts:72–75`), no si gana datos.

Comprobado en el código de Agave (`programs/system/src/system_processor.rs` y `svm/src/account_loader.rs`, rama `master`):

- `allocate` funciona sobre una cuenta del System Program con lamports, si firma y no tiene datos;
- `transfer` rechaza un origen con datos ("Transfer: `from` must not carry data");
- una cuenta del System Program con datos (que no sean de nonce) no puede pagar comisiones (`InvalidAccountForFee`).

**Escenario:** la transacción incluye `Allocate { space: 1 }` sobre la wallet del agente, que firma. No cambia ni el saldo ni el dueño, así que las dos comprobaciones pasan. Después, el agente ya no puede pagar comisiones ni enviar su SOL: queda bloqueado. No es un robo, pero es una pérdida.

**Confirmado con LiteSVM** (`litesvm` 1.6.3 de npm, 10 dic 2026, fuera del repo; el faucet de devnet no dio SOL). Con una wallet nueva de 0,1 SOL:

- antes del ataque, la wallet paga comisiones y envía SOL;
- `Allocate { space: 1 }` firmado por la wallet pasa (queda con `dataLen = 1`, mismo dueño y mismo saldo);
- después, como pagadora de comisión: `InvalidAccountForFee`;
- con otra cuenta pagando, enviar SOL desde ella: `InvalidArgument` ("Transfer: `from` must not carry data"), también con todo el saldo;
- deshacerlo con `Allocate { space: 0 }`: `Custom(0)` (`AccountAlreadyInUse`).

El SOL queda bloqueado para el uso normal. Solo saldría con `Assign` a un programa hecho para sacarlo, y el verificador ya rechaza `Assign`.

**Arreglo propuesto:** añadir `Allocate` (8) y `AllocateWithSeed` (9) a `SYSTEM_FORBIDDEN`, con su test. La receta no los usa (no aparecen en `services/api/src`). Como segunda barrera, que `checkAgentAccounts` rechace que la wallet del agente tenga datos después de simular.

### OC-4 · Otras cuentas de token del agente no se vigilan (media; alta en mainnet)

La comparación de saldos cubre la wallet, la cuenta vigilada, la de wSOL, la de la posición y la de pago, más las `watchAccounts` del backend (`real-signer.ts:24–43`). El verificador permite `Transfer`, `TransferChecked`, `Burn` y `CloseAccount` de los programas de token con cualquier cuenta de origen.

**Escenario:** un agente con otras cuentas de token (en mainnet, lo normal) firma una transacción que, además de la receta, transfiere todo el saldo de una de esas cuentas a un tercero. No es una cuenta vigilada, así que la simulación no compara nada y la transacción se envía. Con el agente de la demo, recién creado y sin otros tokens, no hay nada que robar.

**Arreglo propuesto (a decidir):**
- en el verificador, que cada instrucción de token firmada por el agente use solo cuentas de origen conocidas (las derivadas por el cliente);
- o, antes de simular, pedir todas las cuentas de token del agente (`getTokenAccountsByOwner` para los dos programas de token) y compararlas todas. Esto obliga a permitir ese método en la ruta `/api/xargos/rpc`.

La primera es más estricta y no depende del RPC.

### OC-5 · `MAX_SOL_DROP_LAMPORTS` es fijo (baja)

`MAX_SOL_DROP_LAMPORTS = 2_000_000n` (0,002 SOL, `check-accounts.ts:13`) se midió en una demo real en devnet con una posición de 0,02 SOL. Cubre la comisión de red y el desvío del swap, y se suma sobre todas las cuentas del agente (el rent de una cuenta cerrada sigue siendo del agente).

Para la demo es razonable. En mainnet, con posiciones más grandes, un margen fijo puede quedarse corto (falsos rechazos) o, si se sube, dejar sacar más SOL. **Recomendación:** antes de mainnet, que el margen dependa de la cotización (por ejemplo, la comisión estimada más un porcentaje del SOL que mueve la receta).

### OC-7 · La línea `GUARD_FAIL` se busca en todo el log (baja)

`send.ts:176-180` decide que la simulación falló por el guard si se cumplen dos condiciones: la instrucción que falla es `guardAssertIndex` y alguna línea del log cumple `GUARD_FAIL_RE` (`parseGuardFail`, `packages/shared/src/contract.ts:134-145`). El índice está bien (D15). El problema es que la regex se aplica a todas las líneas del log, no solo a las `Program log:` que escribe el guard dentro de su llamada. Si la web cree que es un fallo del guard, envía la transacción con `skipPreflight` (`send.ts:201`).

**Escenario:** un paso anterior de la receta escribe un `GUARD_FAIL received=… min=…` falso y después el assert falla por otra causa (`StaleSnapshot`, por ejemplo). La UI enseña un revert del guard con números inventados y envía la transacción. La cadena la revierte igual, así que el agente solo pierde la comisión, pero la UI le cuenta algo que no pasó. Con la lista de programas permitidos es poco probable, y por eso la gravedad es baja.

**Arreglo propuesto:** exigir además que el error en ese índice sea `Custom(6004)` (`MinDeltaNotMet`, `programs/guard/src/error.rs`), o leer solo las líneas del log que están dentro de la llamada al guard.

### OC-6 · Solo se protege el mínimo (info)

El guard y la comparación exigen que la cuenta vigilada gane al menos `minDelta` (`check-accounts.ts:97–99`). Lo que la receta saque por encima del mínimo (hoy, con `GUARD_SLIPPAGE_BPS = 100`, hasta un 1 % de la cotización) no está protegido: si una instrucción de la receta lo manda a otra cuenta, ni el guard ni la comparación lo paran. Si Whirlpool deja hacerlo con una cuenta de destino que no sea del agente queda sin comprobar. Es el diseño ("delivered as promised, or not executed at all"): se promete el mínimo, no el máximo. Conviene decirlo así en la documentación para agentes.

## Respuestas a las preguntas de la issue

1. **¿Están cerrados los dos agujeros de la revisión de #79–#81?** Sí.
   - Segundo `snapshot`: el guard tiene que aparecer exactamente dos veces, en `snapshotIndex` y en `assertIndex` (`verify-transaction.ts:104–109`). Test: "rejects a second snapshot, which would reset the base after a theft". Hoy solo lo para el verificador: la cadena todavía no (G-01 #154 y G-02 #155). Cuando se arreglen, esta comprobación del cliente pasará a ser una segunda barrera.
   - Instrucciones que ceden el control sin mover saldo: se rechazan `Assign`, `AssignWithSeed` y, en Token y Token-2022, `Approve`, `SetAuthority` y `ApproveChecked` (líneas 27–46). Test: el `it.each` con las ocho combinaciones.
   - Falta `Allocate` en esa misma lista: es OC-3.
2. **¿Puede una instrucción de ComputeBudget, u otra, antes del snapshot tocar la cuenta vigilada?** No. Cualquier instrucción anterior al snapshot que incluya la cuenta vigilada se rechaza (líneas 120–124), y ComputeBudget no recibe cuentas. Test: "rejects an instruction that moves the watched account before the snapshot". Esto vale para la cuenta que dice la respuesta; si la respuesta miente sobre cuál es, ver OC-2.
3. **¿Es razonable `MAX_SOL_DROP_LAMPORTS`?** En devnet, sí; antes de mainnet, no como cifra fija. Ver OC-5. Lo que cubre y el guard no: el SOL que pone la wallet si la posición devuelve menos de lo previsto (`services/api/src/recipes/exit-orca-lp/index.ts:56-58`).
4. **¿Algo más que deje pasar una transacción que rompa la promesa?** Sí: OC-1, OC-2, OC-3 y OC-4.

## Siguientes pasos

- Una issue por cada hallazgo de gravedad media o superior: #149 (OC-1), #150 (OC-2), #151 (OC-3) y #152 (OC-4), con test primero.
- OC-1 y OC-2 cambian la firma de `verifyRecipeTransaction`: PR propia de `packages/shared` y después la de `apps/web`.
- OC-4 necesita decidir el enfoque entre los dos.
- OC-7 (#160) es baja y se arregla solo en `apps/web`, sin tocar `packages/shared`. En la revisión del guard es G-08 (#158).
