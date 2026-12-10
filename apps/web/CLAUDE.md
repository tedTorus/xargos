# apps/web — contexto del frontend (Leandro)

Complementa al `CLAUDE.md` de la raíz. Arquitectura completa: `docs/xargos-execution-brief.md` §6. Contrato: `docs/api-contract.md`.

## Qué tiene que conseguir

Que un juez pruebe xARGOS **sin wallet ni faucet** y entienda en segundos la garantía "todo o nada":
- **Demo A:** el agente paga con x402, firma y recibe lo prometido.
- **Demo B:** tras un price shock, la tx revierte por el guard. La UI enseña qué paso falló y que la posición sigue intacta.
- Una explicación clara de los pagos fallidos (es un criterio del jurado).

## Estructura

```
app/                        # rutas: /, /demo, /recipes
app/api/xargos/[...path]/   # proxy al backend (añade DEMO_ACCESS_CODE, reenvía cabeceras x402)
features/demo/              # máquina de estados, componentes, hooks
lib/api/                    # ÚNICO cliente HTTP; parsea con los esquemas de packages/shared
lib/solana/                 # Kit: keypair del agente, firmar, enviar, explorer
mocks/                      # MSW con las fixtures de packages/shared
components/ui/              # shadcn
```

## Reglas propias

- **El navegador solo llama a `/api/xargos/*`.** Ninguna clave ni URL privada en código de cliente ni en variables `NEXT_PUBLIC_*`.
- **Ningún `fetch` directo en componentes**: todo pasa por `lib/api`.
- **Máquina de estados de la demo** como unión discriminada con `useReducer`: `idle → setup → paying → built → signing → confirmed | reverted | expired → rebuilding`, con tests en Vitest.
- **Agente generado en el navegador:** `CryptoKey` Ed25519 no extraíble en IndexedDB (`AgentKeyStore`, `lib/solana`), 24 h y botón _New agent_. Si no se puede guardar, solo en memoria, nunca la semilla. Al backend solo va la pública (D13, D30).
- **Ninguna cifra escrita a mano:** todo sale de `quote` y `guard`.
- **Solo decir "guard" si falló el guard:** leer `meta.err` y el log `GUARD_FAIL` (D15).
- **Antes de enviar, comparar las cuentas del agente** (`lib/solana/check-accounts.ts`): estado antes (`getMultipleAccounts`) y tras simular, de las que deriva el navegador (también la de USDC con la que paga x402, por `recipe.price.mint`) más las `watchAccounts` del backend. Si la tx diera el control de una cuenta (Assign, Approve, SetAuthority), dejara la wallet con datos (Allocate, que bloquea su SOL), tocara la cuenta de pago, diera menos USDC demo que `minDelta` o sacara SOL más allá del margen, no se envía.
- **El agente paga x402 desde el navegador** (`lib/x402/payer.ts`, F8): `@x402/fetch` con su clave y el esquema `exact` leyendo el mint por `/api/xargos/rpc`. Solo paga `exact` en devnet, en `recipe.price.mint` y como mucho `recipe.price.amount`. Solo un build nuevo pasa el `payer`; el rebuild gratis (D19) nunca. Si el agente no paga, el error va `rejected` (no se cobró) con el motivo.
- `/demo/setup` y `/demo/price-shock` son asíncronos: progreso por fases con polling, y mensajes claros para `RATE_LIMITED` y `ACCESS_DENIED`.
- `NEXT_PUBLIC_API_MODE=mock | local | staging`; por defecto `mock`, que funciona sin backend ni secretos.
- **`/fund` en modo mock** (`mocks/fund-handlers.ts`): el escenario sale de la parte entera del importe. Fuera de 5–25 $, contados en céntimos, el backend lo rechaza (`VALIDATION_ERROR`, como #101 con `AURORA_MIN_USD=5` y #136); 6, depósito incompleto y reembolso; 7, caduca sin enviar (20 s para enviar); 8, reembolsado; 9, Aurora no termina; 10, una consulta da 503 y luego sigue bien; cualquier otro (5, 12.5…), éxito. El escenario va en la dirección de depósito, así que se sigue igual tras recargar; una dirección sin escenario (p. ej. de antes de este cambio) da `NOT_FOUND`.

## Netlify

Producción = solo `main` (cada deploy gasta créditos). `netlify.toml` salta el build si no cambia el front. Las funciones se cortan a ~10 s: no hacer esperas largas en el proxy. `NEXT_PUBLIC_API_MODE` se pone en el panel de Netlify **antes** del build: se sustituye al construir y, fuera de `mock`, el build sale sin MSW (#42).

Proxy `/api/xargos/*` (F5, `app/api/xargos/[...path]/proxy.ts`), con `BACKEND_URL` y `DEMO_ACCESS_CODE` solo en el servidor. Reenvía por lista blanca (las cabeceras x402 intactas; ni cookies ni `authorization`). Mete `DEMO_ACCESS_CODE` en el cuerpo de `POST /demo/setup` y en `x-xargos-access-code` de `POST /demo/price-shock`, y pasa `x-nf-client-connection-ip` como `x-xargos-client-ip` (el backend solo se fía de ella con el código válido). Nunca reenvía esas dos cabeceras si las manda el navegador. En `/fund/*` (Aurora, D31) no hay código de acceso: manda `x-xargos-proxy-secret` con `PROXY_SHARED_SECRET` (solo servidor, al menos 16 caracteres, el mismo valor en Netlify y en el backend), y solo con ella se fía el backend de la IP. Ninguna otra ruta lleva el secreto, y nunca se reenvía el que mande el navegador. Si el backend no contesta, 502 (o 504 a los 9 s) **sin cuerpo del contrato**: el cliente lo marca `unreachable` y no ofrece "Try again", porque x402 pudo cobrar (D17).

`SOLANA_RPC_URL` (solo servidor, nunca `NEXT_PUBLIC_*`): RPC de devnet al que reenvía `/api/xargos/rpc`. Sin ella, el devnet público. La ruta comprueba el genesis de devnet y solo deja pasar `getLatestBlockhash`, `getMultipleAccounts`, `getAccountInfo`, `simulateTransaction`, `sendTransaction`, `getSignatureStatuses` y `getTransaction`. Límite en memoria de 120 peticiones por minuto por cliente (`x-nf-client-connection-ip`) y 600 en total por instancia; el de la plataforma es un `[[redirects]]` con `rate_limit` en `netlify.toml` (120/min por IP), por comprobar al desplegar: que el log del deploy acepte la regla y que el 429 sea el de Netlify (sin el JSON-RPC `-32005` de la ruta). Pasos en el comentario de `netlify.toml` (D30). Reenvía la petición ya comprobada, reconstruida, nunca el texto original. **No mira `Origin` a propósito**: cualquiera con `curl` puede mandar `sendTransaction` con nuestra clave de Helius, frenado solo por el límite de peticiones. En devnet lo aceptamos, porque `Origin` lo falsifica cualquiera fuera del navegador. Sin `x-nf-client-connection-ip`, todas las peticiones comparten un cubo; en F7, comprobar que Netlify sobrescribe esa cabecera si la manda el cliente.

Comprobado en el despliegue (F7, 31 oct), lo que arriba queda "por comprobar": la regla `rate_limit` de `netlify.toml` se aplica (429 de Netlify, sin el `-32005`). Siguen sin verse desde fuera si `SOLANA_RPC_URL` está puesta y si Netlify sobrescribe `x-nf-client-connection-ip`; lo segundo importa poco, porque el límite de Netlify cuenta por la IP real. En el sitio desplegado, la CSP lleva un nonce distinto en cada petición, todos los scripts lo llevan, y la demo en mock funciona sin errores en consola.

CSP estricta con nonce en `proxy.ts` (`lib/server/csp.ts`): scripts solo con el nonce de la petición, así que todas las páginas se renderizan en dinámico. Un script de terceros necesita su origen en la CSP y el nonce (`x-nonce`).
