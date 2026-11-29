import { useEffect, useState, useSyncExternalStore } from "react";
import { createMediaAnalysisManager } from "../services/mediaAnalysisManager";

export function useMediaAnalysis() {
  const [manager] = useState(() => createMediaAnalysisManager());
  const state = useSyncExternalStore(
    manager.subscribe,
    manager.getSnapshot,
    manager.getSnapshot
  );

  useEffect(() => {
    manager.resume();
    return () => manager.pause();
  }, [manager]);

  return {
    ...state,
    analyze: manager.analyze,
    reset: manager.reset,
  };
}

export default useMediaAnalysis;
