import {
  T3_PROJECT_FILE_NAMES,
  type EnvironmentId,
  type ProjectReadFileResult,
  type T3ProjectFile,
} from "@t3tools/contracts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function usableProjectFile(data: ProjectReadFileResult | null): data is ProjectReadFileResult {
  return data !== null && data.exists !== false && !data.truncated;
}

// Matches the destination read bound used when a draft changes project or machine.
const REFRESH_WAIT_MS = 5_000;

async function readProjectFileData(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  fileName: string,
  signal: AbortSignal | undefined,
): Promise<ProjectReadFileResult | null> {
  const query = getProjectFileQueryAtom(environmentId, workspaceRoot, fileName);
  const current = appAtomRegistry.get(query);
  // A refresh that fails, or stalls on a reconnecting host, keeps the last file read.
  const lastRead: ProjectReadFileResult | null = Option.getOrNull(AsyncResult.value(current));
  const refreshWait = AbortSignal.timeout(REFRESH_WAIT_MS);
  const result = await executeAtomQuery(appAtomRegistry, query, {
    // This read settles on a cached failure and unmounts before revalidate-on-mount can retry it.
    refresh: AsyncResult.isFailure(current) && !current.waiting,
    reportDefect: false,
    reportFailure: false,
    signal:
      lastRead === null ? signal : AbortSignal.any(signal ? [signal, refreshWait] : [refreshWait]),
  });
  return resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    fileName,
    result._tag === "Success" ? result.value : lastRead,
  );
}

export async function readT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<T3ProjectFile | null> {
  for (const fileName of T3_PROJECT_FILE_NAMES) {
    const data = await readProjectFileData(environmentId, workspaceRoot, fileName, signal);
    if (!usableProjectFile(data)) continue;
    // Matches the server loader: the first existing file wins outright, even
    // when its contents fail to parse.
    return parseT3ProjectFile(data.contents);
  }
  return null;
}

/** The project's settled t3.json, or `undefined` while none has loaded or a refresh is in flight. */
export function peekT3ProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): T3ProjectFile | null | undefined {
  for (const fileName of T3_PROJECT_FILE_NAMES) {
    const result = appAtomRegistry.get(
      getProjectFileQueryAtom(environmentId, workspaceRoot, fileName),
    );
    if (!AsyncResult.isSuccess(result) || result.waiting) return undefined;
    const data = resolveProjectFileQueryData(environmentId, workspaceRoot, fileName, result.value);
    if (usableProjectFile(data)) return parseT3ProjectFile(data.contents);
  }
  return null;
}
