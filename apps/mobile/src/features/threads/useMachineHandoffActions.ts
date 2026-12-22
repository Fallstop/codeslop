import { msg, useMessages, type M } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import {
  machineHandoffLabel,
  type MachineHandoffAction,
} from "@t3tools/client-runtime/machine-handoff";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useCallback, useMemo } from "react";
import { Alert } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { machineHandoff } from "../../state/machine-handoff";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

const HAND_OFF_PREFIX = "hand-off:";

function confirm(input: {
  readonly resolve: M;
  readonly title: string;
  readonly message: string;
  readonly confirmText: string;
  readonly onConfirm: () => void;
}) {
  if (process.env.EXPO_OS === "ios") {
    Alert.alert(input.title, input.message, [
      { text: input.resolve(msg("Cancel")), style: "cancel" },
      { text: input.confirmText, onPress: input.onConfirm },
    ]);
    return;
  }
  Dialog.confirm(input);
}

/**
 * Hand off, cancel, hand back and take back for one thread, as menu items and
 * the handler for them. Matches the web thread menu.
 */
export function useMachineHandoffActions(thread: EnvironmentThreadShell) {
  const resolve = useMessages();
  const environments = useAtomValue(machineHandoff.environmentsAtom);
  const cancel = useAtomCommand(threadEnvironment.cancelMachineHandoff, { reportFailure: false });

  const menuItems = useMemo<MenuAction[]>(() => {
    const handoff = thread.machineHandoff;
    if (handoff !== null) {
      return handoff.state === "completed"
        ? [
            {
              id: "hand-back",
              title: resolve(
                msg`Hand back from ${{ machine: machineHandoffLabel(handoff.target, resolve) }}`,
              ),
              image: "arrow.left.arrow.right",
            },
            {
              id: "take-back",
              title: resolve(msg("Take back here")),
              image: "arrow.uturn.backward",
            },
          ]
        : [{ id: "cancel-handoff", title: resolve(msg("Cancel handoff")), image: "xmark" }];
    }
    const targets = machineHandoff.targetsFor(thread, environments, resolve);
    if (targets.length === 0) return [];
    return [
      {
        id: "hand-off",
        title: resolve(msg("Hand off to")),
        image: "arrow.left.arrow.right",
        subactions: targets.map((target) => ({
          id: `${HAND_OFF_PREFIX}${target.environmentId}`,
          title: target.label,
          ...("unavailable" in target
            ? { subtitle: target.unavailable, attributes: { disabled: true } }
            : {}),
        })),
      },
    ];
  }, [environments, thread, resolve]);

  const run = useCallback(
    async (action: MachineHandoffAction, failureTitle: string) => {
      const failure = await machineHandoff.runAction(thread, action);
      if (failure !== null) Alert.alert(failureTitle, failure);
    },
    [thread],
  );

  const cancelHandoff = useCallback(async () => {
    const result = await cancel({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    });
    if (result._tag === "Failure") {
      Alert.alert(
        resolve(msg("Could not take the thread back")),
        resolve(msg("Try again when the thread's machine is reachable.")),
      );
    }
  }, [cancel, resolve, thread]);

  const takeBack = useCallback(() => {
    confirm({
      resolve,
      title: resolve(msg("Take this thread back?")),
      message: resolve(
        msg`${{ machine: machineHandoffLabel(thread.machineHandoff?.target, resolve) }} may still be running it. Anything it changed there stays there.`,
      ),
      confirmText: resolve(msg("Take back")),
      onConfirm: () => void cancelHandoff(),
    });
  }, [cancelHandoff, resolve, thread.machineHandoff]);

  /** Runs a handoff menu event. Returns false for events that are not handoff actions. */
  const handleMenuEvent = useCallback(
    (event: string): boolean => {
      if (event.startsWith(HAND_OFF_PREFIX)) {
        const environmentId = event.slice(HAND_OFF_PREFIX.length);
        const target = machineHandoff
          .targetsFor(thread, environments, resolve)
          .find((candidate) => candidate.environmentId === environmentId);
        if (target !== undefined && !("unavailable" in target)) {
          void run(
            {
              type: "start",
              target,
              continueWork: threadRuntimeIsActive(thread.runtime),
            },
            resolve(msg`Could not hand off to ${{ machine: target.label }}`),
          );
        }
        return true;
      }
      switch (event) {
        case "cancel-handoff":
          void cancelHandoff();
          return true;
        case "take-back":
          takeBack();
          return true;
        case "hand-back":
          void run({ type: "hand-back" }, resolve(msg("Could not hand the thread back")));
          return true;
        default:
          return false;
      }
    },
    [cancelHandoff, environments, resolve, run, takeBack, thread],
  );

  return { menuItems, handleMenuEvent, run, cancelHandoff, takeBack };
}
