import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../src/config.ts";
import * as ServerEnvironment from "../src/environment/ServerEnvironment.ts";
import * as RepositoryIdentityResolver from "../src/project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../src/vcs/GitVcsDriver.ts";
import * as VcsProcess from "../src/vcs/VcsProcess.ts";
import * as MachineHandoffService from "../src/orchestration-v2/MachineHandoffService.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

export const git = Effect.fn("MachineHandoffRuntime.git")(
  function* (cwd: string, args: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return (yield* spawner.string(ChildProcess.make("git", args, { cwd }))).trim();
  },
  Effect.provide(NodeServices.layer),
  Effect.orDie,
);

/** A repository with a shared bare remote, the way two machines meet. */
export const workspaceWithRemote = Effect.gen(function* () {
  const cwd = yield* checkpointWorkspace("machine-handoff-export");
  const remote = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* git(remote, ["init", "--bare"]);
  yield* git(cwd, ["remote", "add", "origin", remote]);
  yield* git(cwd, ["push", "origin", "HEAD:refs/heads/main"]);
  return { cwd, remote };
}).pipe(Effect.provide(NodeServices.layer));

// Handoff fixtures use local bare remotes, which production identity discovery deliberately ignores.
const repositoryIdentityLayer = Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
  resolve: Effect.fn("MachineHandoffRuntime.resolveRepositoryIdentity")(function* (cwd: string) {
    const remotes = yield* git(cwd, ["remote", "-v"]);
    const remote = /^origin\s+(\S+)\s+\(fetch\)$/m.exec(remotes)?.[1];
    return remote === undefined
      ? null
      : {
          canonicalKey: remote,
          rootPath: cwd,
          locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: remote },
        };
  }),
});

/** The orchestration runtime with the real handoff service over real git. */
export const machineHandoffRuntime = (adapter: ProviderAdapter["Service"], name: string) => {
  const gitLayer = Layer.mergeAll(GitVcsDriver.layer, repositoryIdentityLayer).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: `t3-${name}-git-` })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.orDie,
  );
  return ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerSingle(adapter),
    {
      machineHandoffLayer: MachineHandoffService.layer.pipe(
        Layer.provide(gitLayer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getDescriptor: Effect.succeed({
              environmentId: EnvironmentId.make(`environment:${name}`),
              label: name,
              platform: { os: "darwin", arch: "arm64" },
              serverVersion: "0.0.0-test",
              capabilities: { repositoryIdentity: true },
            }),
          }),
        ),
      ),
    },
  );
};

/** Resolves once an event matching `predicate` is committed. Start before dispatching. */
export const awaitEvent = Effect.fn("MachineHandoffRuntime.awaitEvent")(function* (
  predicate: (event: OrchestrationV2DomainEvent) => boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter(predicate),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped,
  );
});
