import { canExportChat as offersChatExport } from "@t3tools/client-runtime/state/chat-export";
import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { environmentSession, sessionHasScope } from "~/state/session";
import { createThreadDialog } from "./threadOverlayRetention";

export const chatExportDialog = createThreadDialog("chat-export:dialog-thread");
export const openChatExportDialog = chatExportDialog.open;

export const canExportChatAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      offersChatExport(
        sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthOrchestrationReadScope,
        ),
        get(environmentPresentations.serverConfigsAtom).get(environmentId),
      ),
  ).pipe(Atom.withLabel(`chat-export:available:${environmentId}`)),
);

export const canExportChat = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(canExportChatAtom(environmentId));
