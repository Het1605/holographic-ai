import { useEffect } from 'react';
import { HoloCanvas } from '@/engines/hologram/HoloCanvas';
import { HoloHudShell } from '@/modules/dashboard/HoloHudShell';
import { fetchBackendHealth } from '@/services/apiClient';
import { useHoloStore } from '@/store/holoStore';

export function App() {
  const setBackendStatus = useHoloStore((s) => s.setBackendStatus);

  useEffect(() => {
    let active = true;
    fetchBackendHealth()
      .then((health) => {
        if (active) {
          setBackendStatus(health.status === 'ok', health.ai_provider);
        }
      })
      .catch(() => {
        if (active) {
          setBackendStatus(false, 'mock');
        }
      });

    return () => {
      active = false;
    };
  }, [setBackendStatus]);

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-[#040811]">
      <HoloCanvas />
      <HoloHudShell />
    </main>
  );
}

export default App;
