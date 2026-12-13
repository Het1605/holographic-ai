import type { BackendHealthStatus } from '@/types/events';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

export async function fetchBackendHealth(): Promise<BackendHealthStatus> {
  const response = await fetch(`${API_BASE}/api/v1/health`);
  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }
  return (await response.json()) as BackendHealthStatus;
}
