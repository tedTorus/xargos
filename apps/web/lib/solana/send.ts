import {
  type Address,
  address,
  type GetMultipleAccountsApi,
  type GetSignatureStatusesApi,
  type GetTransactionApi,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  isSolanaError,
  type Rpc,
  type SendTransactionApi,
  type Signature,
  type SimulateTransactionApi,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND,
  signTransaction,
} from "@solana/kit";
import { parseGuardFail } from "@xargos/shared";
import { ApiClientError } from "@/lib/api/errors";
import { sleep } from "@/lib/api/poll";
import { type AccountState, checkAgentAccounts } from "./check-accounts";

/** Lo que el signer le pide a Solana, a través de /api/xargos/rpc. */
export type SendRpc = Rpc<
  GetMultipleAccountsApi &
    SimulateTransactionApi &
    SendTransactionApi &
    GetSignatureStatusesApi &
    GetTransactionApi
>;

/** Cuentas del agente que se comparan antes y después de simular (check-accounts.ts). */
export type WatchedAccounts = {
  agent: string;
  /** La cuenta de USDC demo que vigila el guard. */
  watched: string;
  /** Lo que el guard promete que gana `watched` (build.guard.minDelta). */
  minDelta: bigint;
  /** La cuenta de USDC con la que el agente paga x402. */
  payment?: string | undefined;
  addresses: readonly string[];
};

/** `err` puede traer bigint (Kit los usa): no pasa por JSON.stringify sin un replacer. */
export type SendResult = {
  signature: string;
  err: unknown | null;
  logs: readonly string[];
  /** Comisión de red cobrada (meta.fee, lamports; D16). null si la cadena no la da. */
  fee: bigint | null;
};

type SignAndSendArgs = {
  rpc: SendRpc;
  keyPair: CryptoKeyPair;
  transactionBase64: string;
  /** Índice de assert_min_delta; null si la tx no lleva guard. */
  guardAssertIndex: number | null;
  /** Sin él no se compara nada (la prueba de /dev/agent-check). */
  watch?: WatchedAccounts | undefined;
  signal: AbortSignal;
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/** Índice de `{ InstructionError: [índice, …] }`; null con cualquier otra forma (D15). */
export function failedInstructionIndex(err: unknown): number | null {
  if (typeof err !== "object" || err === null || !("InstructionError" in err)) return null;
  const [index] = (err as { InstructionError: unknown[] }).InstructionError;
  if (typeof index === "number") return index;
  if (typeof index === "bigint") return Number(index);
  return null;
}

/** `MinDeltaNotMet` del guard: el único error con el que el guard escribe GUARD_FAIL. */
const MIN_DELTA_NOT_MET = 6004;

/**
 * El assert del guard falló porque el agente recibía menos del mínimo: `Custom(6004)` en su
 * índice (D15). El log GUARD_FAIL solo da las cifras: cualquier paso anterior puede escribir uno
 * falso, así que por sí solo no basta (OC-7).
 */
export function isGuardRevert(err: unknown, guardAssertIndex: number | null): boolean {
  if (guardAssertIndex === null || failedInstructionIndex(err) !== guardAssertIndex) return false;
  const detail = (err as { InstructionError: unknown[] }).InstructionError[1];
  if (typeof detail !== "object" || detail === null || !("Custom" in detail)) return false;
  return Number((detail as { Custom: unknown }).Custom) === MIN_DELTA_NOT_MET;
}

const expired = () =>
  new ApiClientError("BUILD_EXPIRED", "The transaction expired before it landed");

/**
 * Los errores de Kit no son para personas (en producción: "Solana error #…"): se traducen a
 * los códigos del contrato. Un abort o un ApiClientError propio pasan tal cual.
 */
function toSendError(error: unknown, signal: AbortSignal): unknown {
  if (signal.aborted || error instanceof ApiClientError) return error;
  if (
    isSolanaError(error, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE) &&
    isSolanaError(error.cause, SOLANA_ERROR__TRANSACTION_ERROR__BLOCKHASH_NOT_FOUND)
  ) {
    return expired();
  }
  if (
    isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) &&
    error.context.statusCode === 429
  ) {
    return new ApiClientError("RATE_LIMITED", "Too many requests to Solana devnet; try again soon");
  }
  return new ApiClientError("INTERNAL", "Could not reach Solana devnet; try again in a moment", {
    cause: error,
  });
}

/**
 * Firma con la clave del agente, simula y envía. Si la simulación falla por el guard (su
 * índice con MinDeltaNotMet y su log GUARD_FAIL), se envía igual para que revierta en la cadena (contrato: "La
 * tx revierte on-chain"; D16). Si falla por otra cosa, no se envía: no se paga la comisión
 * de una tx que no aporta nada.
 */
export async function signAndSend({
  rpc,
  keyPair,
  transactionBase64,
  guardAssertIndex,
  watch,
  signal,
  pollIntervalMs = 1_000,
  timeoutMs = 60_000,
}: SignAndSendArgs): Promise<SendResult> {
  let signature: Signature;
  try {
    signature = await signSimulateAndSend({
      rpc,
      keyPair,
      transactionBase64,
      guardAssertIndex,
      watch,
      signal,
    });
  } catch (error) {
    throw toSendError(error, signal);
  }
  return confirm({ rpc, signature, signal, pollIntervalMs, timeoutMs });
}

async function signSimulateAndSend({
  rpc,
  keyPair,
  transactionBase64,
  guardAssertIndex,
  watch,
  signal,
}: Pick<
  SignAndSendArgs,
  "rpc" | "keyPair" | "transactionBase64" | "guardAssertIndex" | "watch" | "signal"
>): Promise<Signature> {
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(transactionBase64));
  const signed = await signTransaction([keyPair], transaction);
  const wire = getBase64EncodedWireTransaction(signed);

  const addresses = (watch?.addresses ?? []).map((a) => address(a));
  const before = watch
    ? byAddress(
        addresses,
        (
          await rpc
            .getMultipleAccounts(addresses, { encoding: "jsonParsed" })
            .send({ abortSignal: signal })
        ).value,
      )
    : null;
  const simulation = watch
    ? await rpc
        .simulateTransaction(wire, {
          encoding: "base64",
          sigVerify: true,
          accounts: { addresses, encoding: "jsonParsed" },
        })
        .send({ abortSignal: signal })
    : await rpc
        .simulateTransaction(wire, { encoding: "base64", sigVerify: true })
        .send({ abortSignal: signal });
  const simErr = simulation.value.err;
  if (simErr === "BlockhashNotFound") throw expired();
  const failedAt = failedInstructionIndex(simErr);
  const guardFailed =
    isGuardRevert(simErr, guardAssertIndex) && parseGuardFail(simulation.value.logs) !== null;
  if (simErr !== null && !guardFailed) {
    const where = failedAt === null ? "" : ` at step ${failedAt}`;
    throw new ApiClientError("INTERNAL", `The transaction would fail${where}; nothing was sent`);
  }
  // Solo con la simulación buena hay estado final: un fallo del guard revierte la tx entera.
  if (watch && before && simErr === null) {
    const problem = checkAgentAccounts({
      agent: watch.agent,
      watched: watch.watched,
      minDelta: watch.minDelta,
      payment: watch.payment,
      before,
      after: byAddress(addresses, simulation.value.accounts),
    });
    if (problem) {
      throw new ApiClientError("INTERNAL", `The transaction would ${problem}; nothing was sent`);
    }
  }

  await rpc
    .sendTransaction(wire, { encoding: "base64", skipPreflight: guardFailed })
    .send({ abortSignal: signal });
  return getSignatureFromTransaction(signed);
}

/** Empareja cada dirección con su cuenta; si la respuesta no trae una, la dirección no aparece. */
function byAddress(
  addresses: readonly Address[],
  accounts: ReadonlyArray<AccountState | null> | null,
): Record<string, AccountState | null> {
  const out: Record<string, AccountState | null> = {};
  addresses.forEach((a, i) => {
    if (accounts && i < accounts.length) out[a] = accounts[i] ?? null;
  });
  return out;
}

/**
 * Ya enviada, la tx puede entrar aunque falle una consulta (429, 502, red) o tarde más que
 * el plazo: se sigue preguntando hasta el plazo y, si no se vio el resultado, el error lleva
 * la firma para buscarla. Nunca BUILD_EXPIRED: invitaría a reconstruir y pagar otra vez una
 * tx que aún puede entrar. Ese código solo sale de BlockhashNotFound, antes de enviar.
 */
async function confirm({
  rpc,
  signature,
  signal,
  pollIntervalMs,
  timeoutMs,
}: {
  rpc: SendRpc;
  signature: Signature;
  signal: AbortSignal;
  pollIntervalMs: number;
  timeoutMs: number;
}): Promise<SendResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const { value } = await rpc.getSignatureStatuses([signature]).send({ abortSignal: signal });
      const status = value[0];
      const landed =
        status &&
        (status.err !== null ||
          status.confirmationStatus === "confirmed" ||
          status.confirmationStatus === "finalized");
      if (landed) {
        const tx = await rpc
          .getTransaction(signature, {
            commitment: "confirmed",
            encoding: "json",
            maxSupportedTransactionVersion: 0,
          })
          .send({ abortSignal: signal });
        if (tx?.meta) {
          // Kit tipa meta.fee como Lamports (bigint); otra cosa no se inventa como cifra.
          const fee: unknown = tx.meta.fee;
          return {
            signature,
            err: tx.meta.err ?? null,
            logs: tx.meta.logMessages ?? [],
            fee: typeof fee === "bigint" ? fee : null,
          };
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await sleep(pollIntervalMs, signal);
  }
  throw new ApiClientError(
    "INTERNAL",
    `The transaction was sent but its result was not seen in time. Look up ${signature} in the explorer before trying again.`,
    { details: { signature } },
  );
}
