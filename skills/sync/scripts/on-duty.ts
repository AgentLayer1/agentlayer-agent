#!/usr/bin/env bun
import { cachedRoots } from "../../../src/responsibilities/load";
import { coveredOnDuty, gatherCards } from "../../../src/responsibilities/status";
import { agentHomePath, isAgentHome } from "../../../src/shared/env";

/**
 * Prints what the heartbeat's jobs on duty cover, a JSON array (`briefing-morning`, `goals-week`…), so sync leaves that
 * work to them. Read-only.
 *
 * Usage: bun on-duty.ts
 */

if (!isAgentHome(agentHomePath())) {
  console.error(`not an agent home: ${agentHomePath()} — set AGENT_HOME`);
  process.exit(1);
}

console.log(JSON.stringify([...coveredOnDuty(gatherCards(await cachedRoots()))].sort()));
