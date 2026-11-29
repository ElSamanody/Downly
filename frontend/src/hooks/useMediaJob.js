import { useEffect, useState, useSyncExternalStore } from "react";
import { createMediaJobManager } from "../services/mediaJobManager";

export function useMediaJob(options = {}) {
  const [manager] = useState(() => createMediaJobManager({}, options));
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
    startJob: manager.startJob,
    cancelJob: manager.cancelJob,
  };
}

export default useMediaJob;
