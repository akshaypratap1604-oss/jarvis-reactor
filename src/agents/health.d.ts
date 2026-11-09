import type { AgentHealthMap } from './store';
export function applyHealth(health: AgentHealthMap | null | undefined): Promise<void>;
export function recheckHealth(): Promise<void>;
export function startHealthLoop(): () => void;
