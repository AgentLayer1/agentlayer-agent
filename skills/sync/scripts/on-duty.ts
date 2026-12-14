#!/usr/bin/env bun
import { cachedRoots } from "../../../src/responsibilities/load";
import { gatherCards, jobsOnDuty } from "../../../src/responsibilities/status";
import { agentHomePath, isAgentHome } from "../../../src/shared/env";

/**
 * Prints the jobs the heartbeat has taken on, a JSON array of names (`morning-brief`, `evening-wrap`…), so sync leaves
 * their work to it. Read-only.
 *
 * Usage: bun on-duty.ts
 */

if (!isAgentHome(agentHomePath())) {
  console.error(`not an agent home: ${agentHomePath()} — set AGENT_HOME`);
  process.exit(1);
}

console.log(JSON.stringify([...jobsOnDuty(gatherCards(await cachedRoots()))].sort()));
