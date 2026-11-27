import { useCallback, useEffect, useRef, useState } from "react";
import { analyzeMedia } from "../services/mediaApi";

export function useMediaAnalysis() {
  const [analysis, setAnalysis] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);
  const generationRef = useRef(0);
  const abortRef = useRef(null);

  const reset = useCallback(() => {
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setAnalysis(null);
    setStatus("idle");
    setError(null);
  }, []);

  const analyze = useCallback(async (url) => {
    generationRef.current += 1;
    const generation = generationRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setAnalysis(null);
    setError(null);
    setStatus("loading");

    try {
      const result = await analyzeMedia(url, controller.signal);
      if (generationRef.current !== generation) {
        return null;
      }
      setAnalysis(result);
      setStatus("success");
      return result;
    } catch (analysisError) {
      if (
        analysisError?.name === "AbortError" ||
        generationRef.current !== generation
      ) {
        return null;
      }
      setError(analysisError);
      setStatus("failure");
      return null;
    } finally {
      if (generationRef.current === generation) {
        abortRef.current = null;
      }
    }
  }, []);

  useEffect(
    () => () => {
      generationRef.current += 1;
      abortRef.current?.abort();
    },
    []
  );

  return { analysis, status, error, analyze, reset };
}

export default useMediaAnalysis;
