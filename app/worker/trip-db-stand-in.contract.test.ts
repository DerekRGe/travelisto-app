/** The trip-database contract (trip-db/test-contract.ts) against the Node harness's stand-in, the same body the real object runs in workerd. */
import { describeTripDbContract } from "./trip-db/test-contract";
import { StandInNamespace } from "./trip-db/test-stand-in";

describeTripDbContract("the Node stand-in (node:sqlite)", { TRIP_DB: new StandInNamespace() as never });
