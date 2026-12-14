import type {
  AiProvidersSnapshot,
  BackendHealthStatus,
  PersonaProfile,
} from '@/types/events';

const API_BASE = import.meta.env?.VITE_API_BASE_URL ?? '';

export async function fetchBackendHealth(): Promise<BackendHealthStatus> {
  const response = await fetch(`${API_BASE}/api/v1/health`);
  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }
  return (await response.json()) as BackendHealthStatus;
}

export async function fetchProvidersConfig(): Promise<AiProvidersSnapshot> {
  const response = await fetch(`${API_BASE}/api/v1/config/providers`);
  if (!response.ok) {
    throw new Error(`Failed to fetch AI provider config (${response.status})`);
  }
  return (await response.json()) as AiProvidersSnapshot;
}

export async function patchProvidersConfig(
  provider: string,
  model?: string,
): Promise<AiProvidersSnapshot> {
  const response = await fetch(`${API_BASE}/api/v1/config/providers`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, model }),
  });
  if (!response.ok) {
    throw new Error(`Failed to update AI provider (${response.status})`);
  }
  return (await response.json()) as AiProvidersSnapshot;
}

export async function fetchPersonas(): Promise<PersonaProfile[]> {
  const response = await fetch(`${API_BASE}/api/v1/personas`);
  if (!response.ok) {
    throw new Error(`Failed to fetch personas (${response.status})`);
  }
  return (await response.json()) as PersonaProfile[];
}
