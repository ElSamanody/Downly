import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelMediaJob,
  createMediaJob,
  getMediaJob,
  resolveDownloadUrl,
} from "../services/mediaApi";

const DEFAULT_POLL_INTERVAL_MS = 1500;
const MAX_CONSECUTIVE_POLL_RETRIES = 5;

function isTerminalStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function normalizeJob(job) {
  if (!job) {
    return job;
  }

  const outputs = Object.fromEntries(
    Object.entries(job.outputs || {}).map(([format, output]) => [
      format,
      {
        ...output,
        downloadUrl: output.downloadUrl
          ? resolveDownloadUrl(output.downloadUrl)
          : output.downloadUrl,
      },
    ])
  );

  return { ...job, outputs };
}

export function useMediaJob(options = {}) {
  const pollInterval =
    options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [isPollingStopped, setIsPollingStopped] = useState(false);

  const generationRef = useRef(0);
  const pollTimerRef = useRef(null);
  const pollGenerationRef = useRef(null);
  const consecutivePollRetriesRef = useRef(0);
  const pollRef = useRef(null);
  const createAbortRef = useRef(null);
  const pollAbortRef = useRef(null);
  const statusTargetRef = useRef(null);
  const activeJobIdRef = useRef(null);

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    const jobId = activeJobIdRef.current;
    activeJobIdRef.current = null;
    clearPoll();
    createAbortRef.current?.abort();
    pollAbortRef.current?.abort();
    createAbortRef.current = null;
    pollAbortRef.current = null;
    pollGenerationRef.current = null;
    consecutivePollRetriesRef.current = 0;
    statusTargetRef.current = null;
    setIsSubmitting(false);
    setIsPolling(false);
    setIsPollingStopped(false);
    if (jobId) {
      void cancelMediaJob(jobId).catch((cancelError) => {
        if (generationRef.current === generation && cancelError?.name !== "AbortError") {
          setError(cancelError);
        }
      });
    }
  }, [clearPoll]);

  const reset = useCallback(() => {
    cancel();
    setJob(null);
    setError(null);
  }, [cancel]);

  const schedulePoll = useCallback(
    (generation) => {
      clearPoll();
      pollTimerRef.current = setTimeout(() => {
        pollTimerRef.current = null;
        if (generationRef.current !== generation) {
          return;
        }

        void pollRef.current?.(generation);
      }, pollInterval);
    },
    [clearPoll, pollInterval]
  );

  const poll = useCallback(
    async (generation) => {
      if (
        pollGenerationRef.current === generation ||
        generationRef.current !== generation ||
        !statusTargetRef.current
      ) {
        return;
      }

      pollGenerationRef.current = generation;
      setIsPolling(true);
      pollAbortRef.current = new AbortController();

      try {
        const nextJob = normalizeJob(
          await getMediaJob(statusTargetRef.current, pollAbortRef.current.signal)
        );

        if (generationRef.current !== generation) {
          return;
        }

        setJob(nextJob);
        setError(null);
        consecutivePollRetriesRef.current = 0;

        if (isTerminalStatus(nextJob.status)) {
          activeJobIdRef.current = null;
          clearPoll();
          setIsPolling(false);
          return;
        }

        schedulePoll(generation);
      } catch (pollError) {
        if (
          pollError?.name === "AbortError" ||
          generationRef.current !== generation
        ) {
          return;
        }

        setError(pollError);
        const status = pollError?.status;
        const isNetworkError = pollError?.code === "NETWORK_ERROR";
        const isRetryableHttpError =
          status === 429 ||
          (typeof status === "number" && status >= 500);

        if (isNetworkError || isRetryableHttpError) {
          if (
            consecutivePollRetriesRef.current >=
            MAX_CONSECUTIVE_POLL_RETRIES
          ) {
            clearPoll();
            setIsPolling(false);
            setIsPollingStopped(true);
            return;
          }
          consecutivePollRetriesRef.current += 1;
          setIsPolling(false);
          schedulePoll(generation);
        } else {
          clearPoll();
          setIsPolling(false);
          setIsPollingStopped(true);
        }
      } finally {
        if (pollGenerationRef.current === generation) {
          pollGenerationRef.current = null;
        }
        if (generationRef.current === generation) {
          pollAbortRef.current = null;
        }
      }
    },
    [clearPoll, schedulePoll]
  );

  const startJob = useCallback(
    async (analysisId, mode, formatKey) => {
      cancel();
      const generation = generationRef.current + 1;
      generationRef.current = generation;
      setJob(null);
      setError(null);
      setIsSubmitting(true);
      setIsPolling(false);
      setIsPollingStopped(false);
      consecutivePollRetriesRef.current = 0;

      createAbortRef.current = new AbortController();

      try {
        const createdJob = await createMediaJob(
          analysisId,
          mode,
          formatKey,
          createAbortRef.current.signal
        );

        if (generationRef.current !== generation) {
          return null;
        }

        const normalizedJob = normalizeJob(createdJob);
        activeJobIdRef.current = createdJob.jobId;
        setJob(normalizedJob);
        setIsSubmitting(false);
        statusTargetRef.current =
          createdJob.statusUrl ||
          createdJob.jobId;

        schedulePoll(generation);
        return normalizedJob;
      } catch (startError) {
        if (
          startError?.name === "AbortError" ||
          generationRef.current !== generation
        ) {
          return null;
        }

        setError(startError);
        setIsSubmitting(false);
        setIsPolling(false);
        return null;
      } finally {
        if (generationRef.current === generation) {
          createAbortRef.current = null;
        }
      }
    },
    [cancel, schedulePoll]
  );

  useEffect(() => {
    pollRef.current = poll;
    return () => {
      pollRef.current = null;
      generationRef.current += 1;
      clearPoll();
      createAbortRef.current?.abort();
      pollAbortRef.current?.abort();
      const jobId = activeJobIdRef.current;
      activeJobIdRef.current = null;
      if (jobId) {
        void cancelMediaJob(jobId).catch(() => {
          console.error("Could not cancel the media job during cleanup.");
        });
      }
      activeJobIdRef.current = null;
    };
  }, [clearPoll, poll]);

  return {
    job,
    status: job?.status ?? null,
    stage: job?.stage ?? null,
    progress: job?.progress ?? null,
    error,
    isSubmitting,
    isPolling,
    isPollingStopped,
    loading: isSubmitting || isPolling,
    isLoading: isSubmitting || isPolling,
    startJob,
    createJob: startJob,
    start: startJob,
    cancel,
    reset,
  };
}

export default useMediaJob;
