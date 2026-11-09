/**
 * "/agent <name> <task>" parsing. The code lives in server/src/agents/shared.ts so the dashboard chat,
 * voice and the Telegram bot all parse exactly the same way.
 */
export { parseAgentCommand, isAgentCommand, resolveAgent, suggestAgents, agentCompletions, AGENT_LINES } from '../../server/src/agents/shared';
