import { address } from "@solana/kit";

/**
 * Lo que el agente sabe sin preguntar al backend (OC-1 y OC-2): el guard desplegado en devnet y el
 * mint de USDC demo que vigila. Si vinieran de la respuesta, un backend malicioso podría usar un
 * guard propio que no comprueba nada o vigilar un token sin valor. Cambiarlos exige una PR de la
 * web; `guard.test.ts` falla si dejan de coincidir con `.env.example`.
 */
export const GUARD_PROGRAM_ID = address("97YMLtF9e6tW3e2ynHASe4qCB2e8uGnyGh5AmJNkJmCm");
export const DEMO_USDC_MINT = address("D1PzuAbRJB1io3awJX2GDoiL1ihwK9Kt9yfciLrgJFss");
