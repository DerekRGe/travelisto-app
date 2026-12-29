/** The trip-database contract (test-contract.ts) against the real Durable Object, and against D1 for number parity. */
import { env } from "cloudflare:workers";
import { describeTripDbContract } from "./test-contract";

describeTripDbContract("the real Durable Object (workerd), compared with D1", env, env.REFERENCE_DB);
