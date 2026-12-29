/** The shared-database contract (worker/test-d1-contract.ts) against a real D1, inside workerd. */
import { env } from "cloudflare:workers";
import { describeD1Contract } from "../test-d1-contract";

describeD1Contract("a real D1 (workerd)", env.REFERENCE_DB);
