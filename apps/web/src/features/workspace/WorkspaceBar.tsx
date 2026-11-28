import type { SessionDetail } from "@fledge/core";
import { FlaskConical } from "lucide-react";

import { Button } from "../../components/ui/Button.tsx";
import { Pill } from "../../components/ui/Pill.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { TopBar } from "../../components/ui/TopBar.tsx";
import type { SocketStatus } from "../../hooks/useReconnectingSocket.ts";
import { baseName, plural } from "../../lib/format.ts";
import { Countdown } from "./Countdown.tsx";
import { TestResultPanel, type TestState } from "./TestResultPanel.tsx";

export function WorkspaceBar({
  session,
  eventCount,
  streamStatus,
  tests,
  onRunTests,
  onCloseTests,
  onFinish,
}: {
  session: SessionDetail;
  eventCount: number;
  streamStatus: SocketStatus;
  tests: TestState;
  onRunTests: () => void;
  onCloseTests: () => void;
  onFinish: () => void;
}) {
  const task = session.task;
  const noTests = task === null ? "This session has no task file, so there is no test command." : task.testCommand === null ? "The task does not define a test command." : null;
  const running = tests.kind === "running";

  return (
    <TopBar title={task?.title ?? session.title} subtitle={<span className="font-mono">{baseName(session.workspaceRoot)}</span>}>
      <title>{`${task?.title ?? session.title} · Fledge`}</title>
      {streamStatus === "reconnecting" ? (
        <Pill tone="warn" dot role="status">
          Reconnecting…
        </Pill>
      ) : (
        <Pill tone="accent" dot title="Everything in this workspace is being recorded">
          Recording · {plural(eventCount, "event")}
        </Pill>
      )}
      {task?.timeLimitMinutes != null && <Countdown startedAt={session.createdAt} limitMinutes={task.timeLimitMinutes} />}
      <div className="relative">
        {noTests === null ? (
          <Button icon={<FlaskConical size={14} aria-hidden="true" />} onClick={onRunTests} disabled={running}>
            {running ? "Running tests…" : "Run tests"}
          </Button>
        ) : (
          <Tooltip content={noTests} align="end">
            {(describedBy) => (
              <Button icon={<FlaskConical size={14} aria-hidden="true" />} aria-disabled="true" className="opacity-55" {...describedBy}>
                Run tests
              </Button>
            )}
          </Tooltip>
        )}
        <TestResultPanel state={tests} onClose={onCloseTests} />
      </div>
      <Button variant="primary" onClick={onFinish}>
        Finish session
      </Button>
    </TopBar>
  );
}
