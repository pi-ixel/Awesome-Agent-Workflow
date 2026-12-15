import type { HistoryCheck } from "../../agentRuntime/types.ts";
import type { AcpRuntimeService } from "../service.ts";
import type { AcpConnectionInternals } from "../../acpConnection/service.ts";
import type { AgentsService } from "../../agents/service.ts";
import type { AgentProbeSessionFactory } from "../../agents/types.ts";
import { RuntimeConnections } from "./connections.ts";
import { createAcpSession } from "./channelSession.ts";
import type { Logger } from "../../../shared/logging/logger.ts";

export class DesktopAcpRuntime {
  private stopping?: Promise<void>;
  private readonly connections: RuntimeConnections;
  readonly service: AcpRuntimeService;

  constructor(
    /** 全仓唯一的建池点（架构守卫 acpPoolBoundary 只放行本目录装配）。 */
    private readonly base: AcpConnectionInternals,
    agents: AgentsService,
    private readonly logger: Logger,
  ) {
    this.connections = new RuntimeConnections(base, agents, logger, (agentId) =>
      agents.configuration.getState().agents.some(
        (agent) => agent.id === agentId && agent.supportsCustomAnswers === true,
      ),
    );
    const connections = this.connections;
    this.service = {
      openIsolated: connections.openIsolated.bind(connections),
      protocol: {
        get selection() { return connections.selection; },
        prepare: connections.prepare.bind(connections),
        prepareSwitch: connections.prepareSwitch.bind(connections),
        openCandidate: connections.openCandidate.bind(connections),
        commitSwitch: connections.commitSwitch.bind(connections),
        abortSwitch: connections.abortSwitch.bind(connections),
        setSelection: connections.setSelection.bind(connections),
        open: connections.open.bind(connections),
        openBackground: connections.openBackground.bind(connections),
        openModelProbe: connections.openModelProbe.bind(connections),
        readProjectHistory: connections.readProjectHistory.bind(connections),
        has: connections.has.bind(connections),
        promote: connections.promote.bind(connections),
        release: connections.release.bind(connections),
        recover: connections.recover.bind(connections),
        restore: connections.restore.bind(connections),
        close: connections.close.bind(connections),
      },
      shutdown: this.shutdown.bind(this),
    };
  }

  checkHistory = (revision: number, sample: HistoryCheck) =>
    this.connections.checkHistory(revision, sample);

  retireAgent = (id: string) => this.connections.retireAgent(id);

  createProbeLease: AgentProbeSessionFactory = (transport, capacity, options, diagnosticPrivacy) => {
    if (this.stopping) throw new Error("ACP runtime is stopping");
    const connection = this.base.createConnection(transport, capacity, diagnosticPrivacy);
    return {
      openSession: () => createAcpSession(connection, options, this.logger),
      release: (force) => this.base.releaseConnection(connection, force),
    };
  };

  shutdown(options?: { force?: boolean }): Promise<void> {
    return (this.stopping ??= this.connections.dispose(options));
  }
}
