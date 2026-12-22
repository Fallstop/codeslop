import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MachineHandoffService from "../src/orchestration-v2/MachineHandoffService.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as RepositoryIdentityResolver from "../src/project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";

/** What machine handoff export needs beyond the orchestration runtime, inert for tests that never hand off. */
export const machineHandoffDependenciesTestLayer = Layer.mergeAll(
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
    resolve: () => Effect.succeed(null),
  }),
  Layer.mock(ServerEnvironment.ServerEnvironment)({}),
);

export const machineHandoffInertTestLayer = Layer.mock(MachineHandoffService.MachineHandoffService)(
  {
    exportBundle: () => Effect.void,
    cleanup: () => Effect.void,
  },
);
